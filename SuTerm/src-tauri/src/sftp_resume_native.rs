//! Ignored Windows integration runner for tests/native/sftp-resume.py.
//! All transfers use production ToolJobs, NativeProcess, Protocol and Actor.
use super::*;
use crate::tool_jobs::{ConnectionFiles, SftpTarget, ToolRequest};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufWriter, Write};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    scenario: String,
    host: crate::ssh::SshHost,
    local_directory: PathBuf,
    payload_file: PathBuf,
    direction: String,
    pause_at: String,
    action: String,
    payload_sha256: String,
    mutation_marker: PathBuf,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    config: PathBuf,
    known_hosts: PathBuf,
    output: PathBuf,
    journal_directory: PathBuf,
    cases: Vec<Case>,
}
struct Running {
    jobs: ToolJobs,
    receiver: Receiver<ToolEvent>,
    control: Arc<Control>,
    job_id: String,
    finished: AtomicBool,
}
fn write(output: &mut BufWriter<File>, value: Value) {
    serde_json::to_writer(&mut *output, &value).unwrap();
    writeln!(output).unwrap();
    output.flush().unwrap();
}
fn pump(running: &Running, case: &Case, output: &mut BufWriter<File>) -> Option<ToolEvent> {
    let event = running
        .receiver
        .recv_timeout(Duration::from_millis(1))
        .ok()?;
    write(
        output,
        json!({"kind":"event","scenario":case.scenario,"jobId":running.job_id,"event":event}),
    );
    if matches!(&event, ToolEvent::Finished { .. }) {
        running.finished.store(true, Ordering::Release);
    }
    match &event {
        ToolEvent::Sftp { sequence, .. } | ToolEvent::Output { sequence, .. } if *sequence > 0 => {
            running.jobs.ack(&running.job_id, *sequence).unwrap();
        }
        _ => {}
    }
    Some(event)
}
fn start(plan: &Plan, case: &Case, suffix: &str, output: &mut BufWriter<File>) -> Running {
    let jobs = ToolJobs::default();
    jobs.configure_journal(crate::sftp_journal::Store::open(
        plan.journal_directory.join(&case.scenario),
    ));
    let (sender, receiver) = mpsc::channel();
    let job_id = format!("{}-{suffix}", case.scenario);
    jobs.start_internal(
        ToolRequest {
            expected_config_revision: None,
            expected_security_context: None,
            job_id: job_id.clone(),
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
        },
        Arc::new(move |event| sender.send(event).is_ok()),
        Some(ConnectionFiles {
            config: plan.config.clone(),
            known_hosts: Some(plan.known_hosts.clone()),
            fail_after_spawn: false,
        }),
    )
    .unwrap();
    let control = jobs.sftp_control(&job_id).unwrap();
    let running = Running {
        jobs,
        receiver,
        control,
        job_id,
        finished: AtomicBool::new(false),
    };
    let began = Instant::now();
    loop {
        if crate::ssh_shared::ssh_shared_auth_state()
            .iter()
            .any(|prompt| prompt.waiting_tool_job_ids.contains(&running.job_id))
        {
            panic!("Unexpected authentication prompt in synthetic key fixture");
        }
        assert!(
            began.elapsed() < Duration::from_secs(20),
            "{} did not negotiate SFTP",
            case.scenario
        );
        match pump(&running, case, output) {
            Some(ToolEvent::Sftp {
                event: Event::Ready { .. },
                ..
            }) => return running,
            Some(ToolEvent::Finished { message, .. }) => panic!(
                "{} connection ended before readiness: {message}",
                case.scenario
            ),
            _ => {}
        }
    }
}
fn snapshot(running: &Running, task_id: &str) -> Option<TaskView> {
    let mut cursor = 0;
    loop {
        let page = running.jobs.sftp_snapshot(&running.job_id, cursor).ok()?;
        if let Some(task) = page.tasks.into_iter().find(|task| task.id == task_id) {
            return Some(task);
        }
        cursor = page.next?;
    }
}
fn wait_task(
    running: &Running,
    case: &Case,
    task_id: &str,
    output: &mut BufWriter<File>,
    predicate: impl Fn(&TaskView) -> bool,
) -> TaskView {
    let began = Instant::now();
    let mut last = String::new();
    loop {
        pump(running, case, output);
        if let Some(task) = snapshot(running, task_id) {
            let text = serde_json::to_string(&task).unwrap();
            if text != last {
                write(
                    output,
                    json!({"kind":"task","scenario":case.scenario,"jobId":running.job_id,"task":task}),
                );
                last = text;
            }
            if predicate(&task) {
                return task;
            }
            assert!(
                ![
                    "completed",
                    "failed",
                    "uncertain",
                    "cancelled",
                    "interrupted"
                ]
                .contains(&task.state.as_str()),
                "{} ended before expected phase: {last}",
                case.scenario
            );
        }
        assert!(
            began.elapsed() < Duration::from_secs(60),
            "{} task timed out: {last}",
            case.scenario
        );
    }
}
fn recovery(running: &Running, task_id: &str) -> crate::sftp_resume::Record {
    let store = running.jobs.journal().unwrap().recovery().unwrap();
    let mut cursor = 0;
    loop {
        let page = store.page(cursor).unwrap();
        if let Some(record) = page
            .records
            .into_iter()
            .find(|record| record.task_id == task_id)
        {
            return record;
        }
        cursor = page.next.expect("Task has no durable recovery authority");
    }
}
fn task(case: &Case, destination: &str) -> Task {
    let upload = case.direction == "upload";
    let local = if upload {
        Local::Upload(selected_readonly(&case.payload_file).unwrap())
    } else {
        Local::Download(case.local_directory.join(destination))
    };
    let mut task = Task::new(
        if upload {
            "/checkpoint/published.bin"
        } else {
            "/checkpoint/payload.bin"
        }
        .into(),
        &case.direction,
        local,
        None,
    );
    if upload {
        task.source_label = Some(case.payload_file.display().to_string());
    }
    task
}
fn stop(running: Running, case: &Case, output: &mut BufWriter<File>) {
    let _ = running.jobs.cancel(&running.job_id);
    assert!(
        running.jobs.shutdown_and_wait(Duration::from_secs(15)),
        "{} left owned processes alive",
        case.scenario
    );
    while pump(&running, case, output).is_some() {}
}
fn pause_and_prove(
    running: &Running,
    case: &Case,
    task_id: &str,
    output: &mut BufWriter<File>,
) -> TaskView {
    running.control.set_pause(true).unwrap();
    // The actor may acknowledge between set_pause returning and this read.
    assert!(
        ["pausing", "paused"].contains(&running.control.pause_state()),
        "Pause request was not latched"
    );
    let began = Instant::now();
    while running.control.pause_state() != "paused" {
        pump(running, case, output);
        assert!(
            began.elapsed() < Duration::from_secs(10),
            "{} did not persist its pause",
            case.scenario
        );
    }
    let paused = snapshot(running, task_id).unwrap();
    assert_eq!(paused.state, "paused");
    let persisted = recovery(running, task_id);
    assert_eq!(
        persisted.offset, paused.bytes,
        "Paused UI bytes must equal the persisted acknowledgement checkpoint"
    );
    assert!(
        Selecting::new(running.control.clone()).is_err(),
        "A paused queue accepted a directory/system picker"
    );
    let batch = tree::Batch::download(
        vec!["/checkpoint/child".into()],
        case.local_directory.clone(),
    )
    .unwrap();
    assert!(
        running.control.submit_batch(batch).is_err(),
        "A paused queue accepted a directory batch"
    );
    running
        .control
        .action(Action::List {
            request_id: "paused-list".into(),
            path: "/checkpoint/child".into(),
            more: false,
        })
        .unwrap();
    let mut listed = false;
    let began = Instant::now();
    while began.elapsed() < Duration::from_millis(150) || !listed {
        if let Some(ToolEvent::Sftp {
            event: Event::Directory { request_id, .. },
            ..
        }) = pump(running, case, output)
        {
            listed |= request_id == "paused-list";
        }
        assert_eq!(
            snapshot(running, task_id).unwrap().bytes,
            paused.bytes,
            "Paused transfer continued writing"
        );
        assert!(
            began.elapsed() < Duration::from_secs(10),
            "Read-only browsing failed while paused"
        );
    }
    write(
        output,
        json!({"kind":"paused-proof","scenario":case.scenario,"bytes":paused.bytes,"listSucceeded":listed,"connectionRetained":true}),
    );
    paused
}
fn mutate_file(path: &std::path::Path) {
    use std::io::{Read, Seek, SeekFrom};
    let modified = std::fs::metadata(path).unwrap().modified().unwrap();
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap();
    let mut first = [0u8];
    file.read_exact(&mut first).unwrap();
    first[0] ^= 255;
    file.seek(SeekFrom::Start(0)).unwrap();
    file.write_all(&first).unwrap();
    file.sync_all().unwrap();
    file.set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(file.metadata().unwrap().modified().unwrap(), modified);
}

#[test]
#[ignore]
#[cfg(windows)]
fn native_resume_fixture() {
    let plan: Plan = serde_json::from_slice(
        &std::fs::read(
            std::env::var_os("SUTERM_SFTP_RESUME_PLAN").expect("SUTERM_SFTP_RESUME_PLAN"),
        )
        .unwrap(),
    )
    .unwrap();
    let mut output = BufWriter::new(File::create(&plan.output).unwrap());
    for case in &plan.cases {
        let first = start(&plan, case, "first", &mut output);
        let original = task(case, "first-final.bin");
        let original_id = original.view.id.clone();
        let mut initial = vec![original];
        let queued_id = if case.action == "checkpoint-failure" {
            let mut queued = Task::new(
                "/checkpoint/not-started.bin".into(),
                "upload",
                Local::Upload(selected_readonly(&case.payload_file).unwrap()),
                None,
            );
            queued.source_label = Some(case.payload_file.display().to_string());
            let id = queued.view.id.clone();
            initial.push(queued);
            Some(id)
        } else {
            None
        };
        first.control.files(initial).unwrap();
        if case.action == "nonresumable-retry" {
            let failed = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "failed"
            });
            assert!(
                failed.bytes > 0,
                "The unknown-size first attempt did not fail after a real payload prefix"
            );
            let retired = recovery(&first, &original_id);
            assert!(retired.retired && retired.sha256.is_none());
            assert!(
                first.control.check().is_ok() && !first.finished.load(Ordering::Acquire),
                "A recoverable READ status killed the connection"
            );
            first
                .control
                .action(Action::Retry {
                    task_id: original_id.clone(),
                    name: None,
                    overwrite: false,
                })
                .unwrap();
            let began = Instant::now();
            loop {
                pump(&first, case, &mut output);
                let current = snapshot(&first, &original_id).unwrap();
                if current.state != "failed" {
                    break;
                }
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Retry did not leave the retired failed attempt: {}",
                    current.message
                );
            }
            let completed = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "completed"
            });
            assert_eq!(
                completed.bytes,
                std::fs::metadata(&case.payload_file).unwrap().len()
            );
            assert_eq!(
                std::fs::read(case.local_directory.join("first-final.bin")).unwrap(),
                std::fs::read(&case.payload_file).unwrap()
            );
            let recovery_store = first.jobs.journal().unwrap().recovery().unwrap();
            let records: Vec<_> = recovery_store
                .page(0)
                .unwrap()
                .records
                .into_iter()
                .filter(|record| record.task_id == original_id)
                .collect();
            assert_eq!(
                records.len(),
                2,
                "Unknown-size retry did not retain two independent retired recovery attempts"
            );
            assert!(records
                .iter()
                .all(|record| record.retired && record.sha256.is_none()));
            assert!(records.iter().any(|record| record.id == retired.id));
            for record in &records {
                assert!(
                    recovery_store.claim(&record.id, false).is_err(),
                    "A retired fallback attempt became claimable"
                );
            }
            let journal = first.jobs.journal().unwrap();
            let mut cursor = 0;
            let mut audit = Vec::new();
            loop {
                let page = journal.page(cursor, false).unwrap();
                assert!(page.issues.is_empty());
                audit.extend(page.records.into_iter().filter(|record| {
                    record.task_id.as_deref() == Some(original_id.as_str())
                        && record.kind == "download"
                }));
                if let Some(next) = page.next {
                    cursor = next;
                } else {
                    break;
                }
            }
            assert_eq!(audit.len(), 2, "Retry lost the original audit attempt");
            assert!(
                audit.iter().any(|record| record.state == "failed")
                    && audit.iter().any(|record| record.state == "completed")
            );
            assert_eq!(
                audit
                    .iter()
                    .map(|record| record.attempt_id.clone())
                    .collect::<HashSet<_>>()
                    .len(),
                2
            );
            stop(first, case, &mut output);
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"retriedFromZero":true,"retiredAttempts":records.len(),"auditAttempts":audit.len(),"bytes":completed.bytes}),
            );
            continue;
        }
        if case.action == "invalidate-read" {
            let began = Instant::now();
            let waiting_offset = loop {
                pump(&first, case, &mut output);
                let waiting = std::fs::read(&case.mutation_marker)
                    .ok()
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
                if let Some(waiting) = waiting {
                    if waiting["readWaiting"] == true {
                        let offset = waiting["offset"]
                            .as_u64()
                            .expect("Waiting READ did not expose its real offset");
                        assert!(
                            offset > 0,
                            "Invalidation must follow a successfully written prefix"
                        );
                        break offset;
                    }
                }
                assert!(
                    !first.finished.load(Ordering::Acquire),
                    "Download ended before dispatching the waiting READ"
                );
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "The unknown-size READ never became pending"
                );
            };
            let retired = recovery(&first, &original_id);
            assert!(retired.retired && retired.sha256.is_none());
            let temporary = retired
                .temporary
                .as_ref()
                .expect("Unknown-size download did not record its actual owned temporary");
            // Ordinary File::open observes the existing object without
            // changing the production owned handle's sharing permissions.
            let observer = File::open(temporary).unwrap();
            let retained_bytes = observer.metadata().unwrap().len();
            assert!(retained_bytes > 0);
            assert_eq!(retained_bytes, waiting_offset);
            assert_eq!(
                snapshot(&first, &original_id).unwrap().bytes,
                retained_bytes,
                "The displayed prefix did not reflect the first completed WRITE"
            );
            first.control.invalidate();
            std::fs::write(
                case.mutation_marker.with_extension("invalidated"),
                b"control invalidated while the second READ was pending\n",
            )
            .unwrap();
            let began = Instant::now();
            while !first.finished.load(Ordering::Acquire) {
                pump(&first, case, &mut output);
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Invalidated pending READ did not stop its connection"
                );
            }
            assert_eq!(
                observer.metadata().unwrap().len(),
                retained_bytes,
                "Bytes returned after invalidation were written to the local owned object"
            );
            let stopped = snapshot(&first, &original_id).unwrap();
            assert_eq!(stopped.bytes, retained_bytes);
            assert_eq!(stopped.state, "interrupted");
            assert_eq!(stopped.residual.as_deref(), Some(temporary.as_str()));
            assert!(
                std::path::Path::new(temporary).is_file(),
                "Connection invalidation deleted the completed partial prefix"
            );
            let retained = std::fs::read(temporary).unwrap();
            assert_eq!(retained.len() as u64, retained_bytes);
            assert_eq!(
                retained.as_slice(),
                &std::fs::read(&case.payload_file).unwrap()[..retained.len()]
            );
            let journal = first.jobs.journal().unwrap();
            let mut cursor = 0;
            let mut audit = Vec::new();
            loop {
                let page = journal.page(cursor, false).unwrap();
                assert!(page.issues.is_empty());
                audit.extend(page.records.into_iter().filter(|record| {
                    record.task_id.as_deref() == Some(original_id.as_str())
                        && record.kind == "download"
                }));
                if let Some(next) = page.next {
                    cursor = next;
                } else {
                    break;
                }
            }
            assert_eq!(audit.len(), 1);
            assert_eq!(audit[0].state, "interrupted");
            assert_eq!(audit[0].residual.as_deref(), Some(temporary.as_str()));
            assert!(
                !case.local_directory.join("first-final.bin").exists(),
                "An invalidated READ published its target"
            );
            drop(observer);
            stop(first, case, &mut output);
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"readWasPending":true,"observerBytes":retained_bytes,"partialPreserved":true,"residual":temporary,"journalState":"interrupted","noPublication":true}),
            );
            continue;
        }
        if case.action == "nonresumable" {
            let completed = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "completed"
            });
            assert_eq!(
                completed.bytes,
                std::fs::metadata(&case.payload_file).unwrap().len()
            );
            assert_eq!(
                std::fs::read(case.local_directory.join("first-final.bin")).unwrap(),
                std::fs::read(&case.payload_file).unwrap()
            );
            let record = recovery(&first, &original_id);
            assert!(
                record.retired,
                "A source without size acquired recovery authority"
            );
            assert!(
                record.sha256.is_none(),
                "A source without size fabricated a full SHA-256 baseline"
            );
            stop(first, case, &mut output);
            let store =
                crate::sftp_journal::Store::open(plan.journal_directory.join(&case.scenario))
                    .unwrap()
                    .recovery()
                    .unwrap();
            assert!(
                store.claim(&record.id, false).is_err(),
                "A nonresumable download was claimable after completion"
            );
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"nonresumableCompleted":true,"bytes":completed.bytes,"retired":record.retired}),
            );
            continue;
        }
        if case.action == "lost-publish" {
            let terminal = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "uncertain"
            });
            assert_eq!(terminal.state, "uncertain");
            let record = recovery(&first, &original_id);
            assert_eq!(record.state, "uncertain");
            stop(first, case, &mut output);
            let store =
                crate::sftp_journal::Store::open(plan.journal_directory.join(&case.scenario))
                    .unwrap()
                    .recovery()
                    .unwrap();
            let after = store
                .page(0)
                .unwrap()
                .records
                .into_iter()
                .find(|value| value.id == record.id)
                .unwrap();
            assert!(
                !after.active,
                "Uncertain test still has an active owner and cannot isolate the publication guard"
            );
            assert_eq!(after.state, "uncertain");
            assert!(
                store.claim(&record.id, false).is_err(),
                "Uncertain publication permitted resume or restart claim after owner exit"
            );
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"uncertainCannotResume":true}),
            );
            continue;
        }
        wait_task(&first, case, &original_id, &mut output, |t| {
            if case.pause_at == "baseline" {
                t.state == "verifying" && t.bytes == 0
            } else {
                t.state == "transferring" && t.bytes >= 1024 * 1024
            }
        });
        let paused = pause_and_prove(&first, case, &original_id, &mut output);
        if case.action == "checkpoint-failure" {
            assert!(paused.bytes > 0);
            let before = recovery(&first, &original_id);
            assert_eq!(before.offset, paused.bytes);
            let temporary = before
                .temporary
                .as_ref()
                .expect("Paused upload did not record its owned partial")
                .clone();
            write(
                &mut output,
                json!({"kind":"checkpoint","scenario":case.scenario,"recoveryId":before.id,"rootId":before.root_id,"offset":before.offset,"temporary":temporary}),
            );
            let root = plan
                .journal_directory
                .join(&case.scenario)
                .join("recovery-v1");
            let authority_path = root.join(format!("{}.json", before.root_id));
            let authority_raw = std::fs::read(&authority_path).unwrap();
            let injected = root.join(".snapshot-injected");
            let injected_raw =
                b"incomplete recovery snapshot; preserve these exact original bytes\n";
            std::fs::write(&injected, injected_raw).unwrap();
            first.control.set_pause(false).unwrap();
            let failed = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "failed"
            });
            assert!(
                failed.message.contains("可靠记录"),
                "Wrong checkpoint failure: {}",
                failed.message
            );
            assert_eq!(
                failed.residual.as_deref(),
                Some(temporary.as_str()),
                "Recovery-store failure did not preserve the active owned partial"
            );
            let began = Instant::now();
            while !first.finished.load(Ordering::Acquire) {
                pump(&first, case, &mut output);
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Recovery-store failure did not stop its connection"
                );
            }
            assert!(
                first.control.check().is_err(),
                "Connection kept accepting requests after checkpoint persistence failed"
            );
            let queued = snapshot(&first, queued_id.as_deref().unwrap())
                .expect("The accepted queued task lost its final snapshot");
            assert_eq!(
                queued.bytes, 0,
                "A queued transfer ran after recovery-store failure"
            );
            assert!(
                !["transferring", "verifying", "completing", "completed"]
                    .contains(&queued.state.as_str()),
                "Queued task was dispatched: {}",
                queued.state
            );
            assert!(
                queued.residual.is_none(),
                "The queued task created a partial before stopping"
            );
            assert_eq!(std::fs::read(&injected).unwrap(), injected_raw);
            assert_eq!(
                std::fs::read(&authority_path).unwrap(),
                authority_raw,
                "Failed checkpoint overwrote the last trusted recovery snapshot"
            );
            let store = first.jobs.journal().unwrap().recovery().unwrap();
            let page = store.page(0).unwrap();
            assert!(
                !page.issues.is_empty(),
                "An incomplete recovery snapshot silently disappeared from the local issue report"
            );
            assert!(
                store.claim(&before.id, false).is_err(),
                "Corrupt recovery storage still allowed a recovery claim"
            );
            drop(
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&case.payload_file)
                    .expect("Stopped active or queued transfer retained the source write lock"),
            );
            stop(first, case, &mut output);
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"connectionStopped":true,"queuedBytes":queued.bytes,"partialPreserved":true,"rawPreserved":true}),
            );
            continue;
        }
        if case.action == "continue" {
            first.control.set_pause(false).unwrap();
            let completed = wait_task(&first, case, &original_id, &mut output, |t| {
                t.state == "completed"
            });
            assert_eq!(
                completed.bytes,
                std::fs::metadata(&case.payload_file).unwrap().len()
            );
            if case.direction == "download" {
                assert_eq!(
                    std::fs::read(case.local_directory.join("first-final.bin")).unwrap(),
                    std::fs::read(&case.payload_file).unwrap()
                );
            }
            if case.direction == "upload" {
                drop(
                    std::fs::OpenOptions::new()
                        .write(true)
                        .open(&case.payload_file)
                        .expect("Completed upload history retained the source write lock"),
                );
            }
            stop(first, case, &mut output);
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"sameConnection":true}),
            );
            continue;
        }
        assert!(paused.bytes > 0);
        let old = recovery(&first, &original_id);
        let seed = old
            .seed()
            .expect("A successful transfer pause has no trusted prefix");
        assert_eq!(old.sha256.as_deref(), Some(case.payload_sha256.as_str()));
        write(
            &mut output,
            json!({"kind":"checkpoint","scenario":case.scenario,"recoveryId":old.id,"rootId":old.root_id,"offset":seed.offset,"temporary":seed.temporary,"prefixSha256":seed.prefix_sha256}),
        );
        stop(first, case, &mut output);
        let mut marker =
            json!({"protect":if case.direction=="upload" {Some(seed.temporary.clone())}else{None}});
        if case.action == "source-change" {
            if case.direction == "upload" {
                mutate_file(&case.payload_file);
            } else {
                marker["mutate"] = json!("/checkpoint/payload.bin");
            }
        }
        if case.action == "part-change" {
            if case.direction == "upload" {
                marker["mutate"] = json!(seed.temporary);
            } else {
                mutate_file(std::path::Path::new(&seed.temporary));
            }
        }
        if case.action == "seed-short" {
            marker["truncate"] = json!(seed.temporary);
        }
        let old_local = if case.direction == "download" {
            Some(std::fs::read(&seed.temporary).unwrap())
        } else {
            None
        };
        std::fs::write(&case.mutation_marker, serde_json::to_vec(&marker).unwrap()).unwrap();
        let second = start(&plan, case, "second", &mut output);
        let store = second.jobs.journal().unwrap().recovery().unwrap();
        let claim = store.claim(&old.id, false).unwrap();
        assert!(
            store.claim(&old.id, false).is_err(),
            "A second window claimed the same lineage"
        );
        assert!(claim
            .record
            .same_target(&second.control.journal().unwrap().target));
        let mut next = task(case, "recovered-final.bin");
        next.seed = Some(claim);
        if case.direction == "download" {
            next.seed_file =
                Some(selected_readonly(std::path::Path::new(&seed.temporary)).unwrap());
        }
        next.restart = case.action == "restart";
        let next_id = next.view.id.clone();
        assert_ne!(next_id, original_id);
        second.control.files(vec![next]).unwrap();
        if case.action == "cancel-seed" {
            let began = Instant::now();
            let copied_destination = loop {
                pump(&second, case, &mut output);
                let pending = std::fs::read(case.mutation_marker.with_extension("seed-pending"))
                    .ok()
                    .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
                if let Some(pending) = pending {
                    if pending["seedPending"] == true {
                        assert_eq!(pending["source"].as_str(), Some(seed.temporary.as_str()));
                        let copied = pending["copied"].as_u64().unwrap();
                        assert!(copied > 0 && copied < seed.offset, "Cancellation did not interrupt seed copying before the complete trusted prefix");
                        let destination = pending["destination"].as_str().unwrap().to_string();
                        assert_ne!(destination, seed.temporary);
                        break destination;
                    }
                }
                assert!(
                    !second.finished.load(Ordering::Acquire),
                    "Connection ended before the seed COPY ACK became pending"
                );
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Seed COPY did not enter its actual ACK wait"
                );
            };
            second.control.set_pause(true).unwrap();
            assert_eq!(
                second.control.pause_state(),
                "pausing",
                "COPY ACK was released before the pause request was latched"
            );
            std::fs::write(
                case.mutation_marker.with_extension("seed-release"),
                b"pause requested; release the completed copy ACK\n",
            )
            .unwrap();
            let began = Instant::now();
            while second.control.pause_state() != "paused" {
                pump(&second, case, &mut output);
                assert!(!second.finished.load(Ordering::Acquire));
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Seed-copy pause never acknowledged its checkpoint state"
                );
            }
            assert_eq!(snapshot(&second, &next_id).unwrap().state, "paused");
            second
                .control
                .action(Action::Cancel {
                    task_id: next_id.clone(),
                })
                .unwrap();
            let cancelled = wait_task(&second, case, &next_id, &mut output, |task| {
                task.state == "cancelled"
            });
            assert!(
                cancelled.residual.is_none(),
                "Explicit cancel left its own new partial instead of cleaning it"
            );
            let head = recovery(&second, &next_id);
            assert_eq!(head.state, "abandoned");
            assert!(
                store.claim(&head.id, false).is_err(),
                "Explicitly cancelled seed copy retained recovery authority"
            );
            assert!(
                store.claim(&old.id, false).is_err(),
                "Cancellation revived the superseded parent recovery attempt"
            );
            let stored: Value = serde_json::from_slice(
                &std::fs::read(
                    plan.journal_directory
                        .join(&case.scenario)
                        .join("recovery-v1")
                        .join(format!("{}.json", head.root_id)),
                )
                .unwrap(),
            )
            .unwrap();
            assert_eq!(stored["record"]["id"].as_str(), Some(head.id.as_str()));
            if let Some(current_part) = stored["record"]["temporary"].as_str() {
                assert_eq!(current_part, copied_destination);
                assert_ne!(current_part, seed.temporary);
            }
            assert!(second.control.check().is_ok() && !second.finished.load(Ordering::Acquire));
            second
                .control
                .action(Action::List {
                    request_id: "seed-failure-health".into(),
                    path: "/checkpoint/child".into(),
                    more: false,
                })
                .unwrap();
            let began = Instant::now();
            loop {
                let event = pump(&second, case, &mut output);
                assert!(
                    !second.finished.load(Ordering::Acquire),
                    "Explicit seed cancellation stopped the healthy connection"
                );
                if matches!(event, Some(ToolEvent::Sftp { event: Event::Directory { request_id, .. }, .. }) if request_id == "seed-failure-health")
                {
                    break;
                }
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Connection could not browse after cancelling the seed copy"
                );
            }
            drop(
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&case.payload_file)
                    .expect("Cancelled seed copy retained the selected upload source lock"),
            );
            write(
                &mut output,
                json!({"kind":"seed-failure-health","scenario":case.scenario,"listSucceeded":true,"connectionRetained":true}),
            );
            stop(second, case, &mut output);
            write(
                &mut output,
                json!({"kind":"case-passed","scenario":case.scenario,"seedWasPending":true,"cancelled":true,"newPartialCleaned":copied_destination,"oldPartPreserved":true,"recoveryAbandoned":true}),
            );
            continue;
        }
        let success = ["reconnect", "restart"].contains(&case.action.as_str());
        let terminal = wait_task(&second, case, &next_id, &mut output, |t| {
            if success {
                t.state == "completed"
            } else {
                t.state == "failed"
            }
        });
        if ["seed-short", "seed-fstat-denied"].contains(&case.action.as_str()) {
            assert!(
                !second.finished.load(Ordering::Acquire),
                "Candidate FSTAT failure stopped an otherwise healthy connection"
            );
            assert!(
                second.control.check().is_ok(),
                "Candidate FSTAT failure invalidated the connection"
            );
            second
                .control
                .action(Action::List {
                    request_id: "seed-failure-health".into(),
                    path: "/checkpoint/child".into(),
                    more: false,
                })
                .unwrap();
            let began = Instant::now();
            loop {
                let event = pump(&second, case, &mut output);
                assert!(
                    !second.finished.load(Ordering::Acquire),
                    "Connection ended before the candidate-cleanup health check"
                );
                if matches!(event, Some(ToolEvent::Sftp { event: Event::Directory { request_id, .. }, .. }) if request_id == "seed-failure-health")
                {
                    break;
                }
                assert!(
                    began.elapsed() < Duration::from_secs(15),
                    "Connection did not serve read-only browsing after candidate FSTAT failure"
                );
            }
            assert!(second.control.check().is_ok());
            write(
                &mut output,
                json!({"kind":"seed-failure-health","scenario":case.scenario,"listSucceeded":true,"connectionRetained":true}),
            );
        }
        let head = recovery(&second, &next_id);
        assert_ne!(head.id, old.id);
        assert_eq!(head.root_id, old.root_id);
        assert_eq!(head.parent_id.as_deref(), Some(old.id.as_str()));
        // page() projects a retained seed when a new attempt fails before
        // reaching that checkpoint. Inspect the authoritative attempt instead.
        let stored: Value = serde_json::from_slice(
            &std::fs::read(
                plan.journal_directory
                    .join(&case.scenario)
                    .join("recovery-v1")
                    .join(format!("{}.json", head.root_id)),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(stored["record"]["id"].as_str(), Some(head.id.as_str()));
        let next_part = stored["record"]["temporary"]
            .as_str()
            .expect("The accepted recovery attempt did not record its newly created owned partial");
        assert_ne!(
            next_part,
            seed.temporary.as_str(),
            "Recovery reused the old partial as its writable destination"
        );
        assert!(
            store.claim(&old.id, false).is_err(),
            "An old attempt remained independently recoverable"
        );
        if success {
            assert_eq!(
                terminal.bytes,
                std::fs::metadata(&case.payload_file).unwrap().len()
            );
            if case.direction == "download" {
                assert_eq!(
                    std::fs::read(case.local_directory.join("recovered-final.bin")).unwrap(),
                    std::fs::read(&case.payload_file).unwrap()
                );
            }
        } else {
            assert!(!case.local_directory.join("recovered-final.bin").exists());
            if case.action == "source-change" {
                assert!(
                    terminal.message.contains("SHA-256"),
                    "Wrong failure: {}",
                    terminal.message
                );
            }
            if case.action == "part-change" {
                assert!(
                    terminal.message.contains("前缀") || terminal.message.contains("复制"),
                    "Wrong failure: {}",
                    terminal.message
                );
            }
        }
        if case.direction == "upload" {
            drop(
                std::fs::OpenOptions::new()
                    .write(true)
                    .open(&case.payload_file)
                    .expect("Terminal recovery history retained the source write lock"),
            );
        }
        if let Some(before) = old_local {
            assert_eq!(
                std::fs::read(&seed.temporary).unwrap(),
                before,
                "Selected old local partial changed or disappeared"
            );
        }
        write(
            &mut output,
            json!({"kind":"resume-outcome","scenario":case.scenario,"task":terminal,"oldRecoveryId":old.id,"newRecoveryId":head.id,"rootId":head.root_id}),
        );
        stop(second, case, &mut output);
        write(
            &mut output,
            json!({"kind":"case-passed","scenario":case.scenario,"oldPartPreserved":true}),
        );
    }
}
