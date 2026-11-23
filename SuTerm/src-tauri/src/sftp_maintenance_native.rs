//! Production-actor loopback runner. The Python fixture owns only synthetic data.
use super::*;
use crate::tool_jobs::{ConnectionFiles, SftpTarget, ToolRequest};
use std::io::BufWriter;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    config: PathBuf,
    known_hosts: PathBuf,
    output: PathBuf,
    journal_directory: PathBuf,
    cases: Vec<Case>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    scenario: String,
    host: crate::ssh::SshHost,
    local_directory: PathBuf,
}
struct Running {
    jobs: ToolJobs,
    receiver: Receiver<ToolEvent>,
    control: Arc<Control>,
    id: String,
}
fn record(output: &mut BufWriter<File>, value: Value) {
    serde_json::to_writer(&mut *output, &value).unwrap();
    writeln!(output).unwrap();
    output.flush().unwrap();
}
fn pump(running: &Running, output: &mut BufWriter<File>) -> Option<ToolEvent> {
    let event = running
        .receiver
        .recv_timeout(Duration::from_millis(2))
        .ok()?;
    record(
        output,
        json!({"kind":"event","jobId":running.id,"event":event}),
    );
    match &event {
        ToolEvent::Sftp { sequence, .. } | ToolEvent::Output { sequence, .. } if *sequence > 0 => {
            running.jobs.ack(&running.id, *sequence).unwrap()
        }
        _ => {}
    }
    Some(event)
}
fn start(fixture: &Fixture, case: &Case, suffix: &str, output: &mut BufWriter<File>) -> Running {
    let jobs = ToolJobs::default();
    jobs.configure_journal(crate::sftp_journal::Store::open(
        fixture.journal_directory.join(&case.scenario),
    ));
    let (sender, receiver) = mpsc::channel();
    let id = format!("{}-{suffix}", case.scenario);
    jobs.start_internal(
        ToolRequest {
            job_id: id.clone(),
            host: case.host.clone(),
            common_key_path: None,
            forward: None,
            command: String::new(),
            timeout_ms: None,
            output_budget: 1024 * 1024,
            sftp: true,
            sftp_target: Some(SftpTarget {
                host_id: case.scenario.clone(),
                label: case.scenario.clone(),
            }),
            expected_config_revision: None,
            expected_security_context: None,
        },
        Arc::new(move |event| sender.send(event).is_ok()),
        Some(ConnectionFiles {
            config: fixture.config.clone(),
            known_hosts: Some(fixture.known_hosts.clone()),
            fail_after_spawn: false,
        }),
    )
    .unwrap();
    let control = jobs.sftp_control(&id).unwrap();
    let running = Running {
        jobs,
        receiver,
        control,
        id,
    };
    let began = Instant::now();
    loop {
        if crate::ssh_shared::ssh_shared_auth_state()
            .iter()
            .any(|prompt| prompt.waiting_tool_job_ids.contains(&running.id))
        {
            panic!("unexpected auth prompt");
        }
        assert!(
            began.elapsed() < Duration::from_secs(25),
            "{} readiness",
            case.scenario
        );
        match pump(&running, output) {
            Some(ToolEvent::Sftp {
                event: Event::Ready { .. },
                ..
            }) => return running,
            Some(ToolEvent::Finished { message, .. }) => panic!("{message}"),
            _ => {}
        }
    }
}
fn stop(running: Running, output: &mut BufWriter<File>) {
    let _ = running.jobs.cancel(&running.id);
    let began = Instant::now();
    loop {
        if matches!(pump(&running, output), Some(ToolEvent::Finished { .. })) {
            break;
        }
        if began.elapsed() > Duration::from_secs(15) {
            break;
        }
    }
}
fn call(
    running: &Running,
    request: Request,
    grant: Option<Grant>,
    output: &mut BufWriter<File>,
) -> Result<Value, String> {
    let request_value = serde_json::to_value(&request).unwrap();
    let (reply, received) = mpsc::sync_channel(1);
    running.control.send(Command::Maintenance(Envelope {
        request,
        grant,
        reply,
    }))?;
    let began = Instant::now();
    loop {
        if let Ok(result) = received.try_recv() {
            record(
                output,
                json!({"kind":"maintenance","jobId":running.id,"request":request_value,"result":result}),
            );
            return result;
        }
        assert!(
            began.elapsed() < Duration::from_secs(90),
            "maintenance timeout {request_value}"
        );
        pump(running, output);
    }
}
fn grant(case: &Case) -> Option<Grant> {
    Some(Grant::open(case.local_directory.clone()).unwrap())
}

#[test]
#[ignore]
#[cfg(windows)]
fn native_fixture() {
    let fixture: Fixture = serde_json::from_slice(
        &fs::read(std::env::var_os("SUTERM_MAINTENANCE_PLAN").unwrap()).unwrap(),
    )
    .unwrap();
    let mut output = BufWriter::new(File::create(&fixture.output).unwrap());
    for case in &fixture.cases {
        let running = start(&fixture, case, "first", &mut output);
        if case.scenario.starts_with("maint-edit") {
            let paths = if case.scenario == "maint-edit" {
                vec![
                    "/checkpoint/text.txt",
                    "/checkpoint/utf16le.txt",
                    "/checkpoint/utf16be.txt",
                ]
            } else {
                vec!["/checkpoint/text.txt"]
            };
            for path in paths {
                let opened = call(
                    &running,
                    Request::Open { path: path.into() },
                    None,
                    &mut output,
                )
                .unwrap();
                let text = format!("{}末尾X", opened["text"].as_str().unwrap());
                let saved = call(
                    &running,
                    Request::Save {
                        path: path.into(),
                        baseline_sha: opened["sha"].as_str().unwrap().into(),
                        text: text.clone(),
                        encoding: opened["encoding"].as_str().unwrap().into(),
                        bom: opened["bom"].as_bool().unwrap(),
                    },
                    None,
                    &mut output,
                )
                .unwrap();
                if case.scenario == "maint-edit" {
                    assert_eq!(saved["state"], "completed");
                    let reread = call(
                        &running,
                        Request::Open { path: path.into() },
                        None,
                        &mut output,
                    )
                    .unwrap();
                    assert_eq!(reread["text"], text);
                    assert_eq!(reread["encoding"], opened["encoding"]);
                    assert_eq!(reread["bom"], opened["bom"]);
                    let unchanged = call(
                        &running,
                        Request::Save {
                            path: path.into(),
                            baseline_sha: reread["sha"].as_str().unwrap().into(),
                            text: text.clone(),
                            encoding: reread["encoding"].as_str().unwrap().into(),
                            bom: reread["bom"].as_bool().unwrap(),
                        },
                        None,
                        &mut output,
                    )
                    .unwrap();
                    assert_eq!(unchanged["unchanged"], true);
                } else if case.scenario == "maint-edit-conflict" {
                    assert_eq!(saved["state"], "failed");
                    assert!(saved["message"].as_str().unwrap().contains("CONFLICT"));
                } else {
                    assert_eq!(saved["state"], "uncertain");
                    assert!(saved["temporary"]
                        .as_str()
                        .unwrap()
                        .starts_with("/checkpoint/.suterm-edit-"));
                }
            }
        } else if case.scenario.starts_with("maint-chmod") {
            let result = call(
                &running,
                Request::Chmod {
                    entries: vec![
                        Selection {
                            path: "/checkpoint/text.txt".into(),
                            kind: "file".into(),
                        },
                        Selection {
                            path: "/checkpoint/delete".into(),
                            kind: "directory".into(),
                        },
                        Selection {
                            path: "/checkpoint/link".into(),
                            kind: "symlink".into(),
                        },
                    ],
                    mode: 0o6751,
                },
                None,
                &mut output,
            )
            .unwrap();
            let expected = if case.scenario == "maint-chmod-denied" {
                "failed"
            } else {
                "completed"
            };
            assert_eq!(result["results"][0]["result"]["state"], expected);
            assert_eq!(result["results"][2]["result"]["state"], "failed");
            if case.scenario == "maint-chmod" {
                assert_eq!(result["results"][0]["result"]["permissions"], 0o6751);
            }
        } else {
            let delete = case.scenario.starts_with("maint-delete");
            let download = case.scenario.contains("download");
            let request = if delete {
                Request::PlanDelete {
                    paths: vec![
                        "/checkpoint/delete".into(),
                        "/checkpoint/delete/nested".into(),
                        "/checkpoint/delete".into(),
                    ],
                }
            } else {
                Request::PlanMirror {
                    direction: if download { "download" } else { "upload" }.into(),
                    remote: "/checkpoint/mirror".into(),
                }
            };
            let preview = call(
                &running,
                request,
                if delete { None } else { grant(case) },
                &mut output,
            )
            .unwrap();
            let id = preview["id"].as_str().unwrap().to_owned();
            if delete {
                assert_eq!(preview["roots"].as_array().unwrap().len(), 1);
                assert!(preview["total"].as_u64().unwrap() > 128);
            }
            let mut cursor = 0;
            loop {
                let page = call(
                    &running,
                    Request::Page {
                        plan_id: id.clone(),
                        cursor,
                    },
                    None,
                    &mut output,
                )
                .unwrap();
                if let Some(next) = page["next"].as_u64() {
                    cursor = next as usize;
                } else {
                    break;
                }
            }
            if !delete {
                assert!(call(
                    &running,
                    Request::Execute {
                        plan_id: id.clone(),
                        accept_cleanup: false
                    },
                    grant(case),
                    &mut output
                )
                .unwrap_err()
                .contains("明确接受"));
            }
            if case.scenario == "maint-mirror-reordered-failure" {
                let context = running.control.journal().unwrap();
                let mut plan = load_plan(&context, &id).unwrap();
                let mut results = load_results(&context, &plan).unwrap();
                let extra = plan
                    .items
                    .iter()
                    .position(|item| item.action == "extra")
                    .unwrap();
                plan.items.swap(0, extra);
                results.items.swap(0, extra);
                durable(
                    &plan_path(&context, &id, "plan.json").unwrap(),
                    &plan,
                    false,
                )
                .unwrap();
                durable(
                    &plan_path(&context, &id, "results.json").unwrap(),
                    &results,
                    false,
                )
                .unwrap();
            }
            let result = call(
                &running,
                Request::Execute {
                    plan_id: id.clone(),
                    accept_cleanup: true,
                },
                if delete { None } else { grant(case) },
                &mut output,
            )
            .unwrap();
            let summary = result.get("plan").unwrap_or(&result);
            if case.scenario == "maint-delete-unknown" {
                assert_eq!(summary["state"], "uncertain");
                stop(running, &mut output);
                let second = start(&fixture, case, "second", &mut output);
                let error = call(
                    &second,
                    Request::Execute {
                        plan_id: id.clone(),
                        accept_cleanup: true,
                    },
                    None,
                    &mut output,
                )
                .unwrap_err();
                assert!(error.contains("回执不明"));
                stop(second, &mut output);
                continue;
            }
            if case.scenario.contains("failure") {
                assert_ne!(summary["state"], "completed");
            } else {
                assert_eq!(summary["state"], "completed", "{result}");
            }
            if case.scenario == "maint-mirror-copy-failure" {
                let recovered = call(
                    &running,
                    Request::Execute {
                        plan_id: id.clone(),
                        accept_cleanup: true,
                    },
                    grant(case),
                    &mut output,
                )
                .unwrap();
                let recovered = recovered.get("plan").unwrap_or(&recovered);
                assert_eq!(recovered["state"], "completed");
            }
        }
        stop(running, &mut output);
    }
}
