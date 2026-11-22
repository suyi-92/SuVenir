//! Production-actor fault matrix driven by tests/native/sftp-tree-resume.py.
use super::*;
use crate::tool_jobs::{ConnectionFiles, SftpTarget, ToolRequest};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::BufWriter;
#[path = "sftp_tree_hard_native.rs"]
mod hard;
#[path = "sftp_tree_cancel_native.rs"]
mod late;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    scenario: String,
    host: crate::ssh::SshHost,
    local_directory: PathBuf,
    upload: bool,
    #[serde(default = "default_recoverable")]
    recoverable: bool,
    action: String,
    mutation_marker: PathBuf,
    source_roots: Vec<PathBuf>,
    remote_roots: Vec<String>,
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
fn default_recoverable() -> bool {
    true
}
struct Running {
    jobs: ToolJobs,
    receiver: Receiver<ToolEvent>,
    control: Arc<Control>,
    id: String,
}
fn out(output: &mut BufWriter<File>, value: Value) {
    serde_json::to_writer(&mut *output, &value).unwrap();
    writeln!(output).unwrap();
    output.flush().unwrap();
}
fn pump(running: &Running, case: &Case, output: &mut BufWriter<File>) -> Option<ToolEvent> {
    let event = running
        .receiver
        .recv_timeout(Duration::from_millis(1))
        .ok()?;
    out(
        output,
        json!({"kind":"event","scenario":case.scenario,"jobId":running.id,"event":event}),
    );
    match &event {
        ToolEvent::Sftp { sequence, .. } | ToolEvent::Output { sequence, .. } if *sequence > 0 => {
            running.jobs.ack(&running.id, *sequence).unwrap();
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
    let id = format!("{}-{suffix}", case.scenario);
    jobs.start_internal(
        ToolRequest {
            expected_config_revision: None,
            expected_security_context: None,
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
        },
        Arc::new(move |event| sender.send(event).is_ok()),
        Some(ConnectionFiles {
            config: plan.config.clone(),
            known_hosts: Some(plan.known_hosts.clone()),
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
            panic!("unexpected synthetic-host authentication prompt");
        }
        match pump(&running, case, output) {
            Some(ToolEvent::Sftp {
                event: Event::Ready { .. },
                ..
            }) => return running,
            Some(ToolEvent::Finished { message, .. }) => {
                panic!("{} negotiation failed: {message}", case.scenario)
            }
            _ => {}
        }
        assert!(
            began.elapsed() < Duration::from_secs(20),
            "SFTP readiness timeout"
        );
    }
}
fn wait(
    running: &Running,
    case: &Case,
    output: &mut BufWriter<File>,
    predicate: impl Fn(&View, &[Detail]) -> bool,
) -> View {
    let began = Instant::now();
    let mut last = String::new();
    loop {
        pump(running, case, output);
        if let Some(view) = status(&running.control) {
            let details = page(&running.control, &view.id, 0).unwrap().entries;
            let value = serde_json::to_string(&view).unwrap();
            if value != last {
                out(
                    output,
                    json!({"kind":"batch","scenario":case.scenario,"view":view,"entries":details}),
                );
                last = value;
            }
            if predicate(&view, &details) {
                return view;
            }
            assert!(
                retained(&view),
                "{} ended before expected phase: {last}",
                case.scenario
            );
        }
        assert!(
            began.elapsed() < Duration::from_secs(90),
            "{} timed out: {last}",
            case.scenario
        );
    }
}
fn stop(running: &Running, case: &Case, output: &mut BufWriter<File>) {
    let _ = running.jobs.cancel(&running.id);
    assert!(
        running.jobs.shutdown_and_wait(Duration::from_secs(15)),
        "owned processes survived shutdown"
    );
    while pump(running, case, output).is_some() {}
}
fn mutate(path: &std::path::Path) {
    let modified = std::fs::metadata(path).unwrap().modified().unwrap();
    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap();
    let mut first = [0];
    file.read_exact(&mut first).unwrap();
    first[0] ^= 255;
    file.seek(SeekFrom::Start(0)).unwrap();
    file.write_all(&first).unwrap();
    file.sync_all().unwrap();
    file.set_times(std::fs::FileTimes::new().set_modified(modified))
        .unwrap();
    assert_eq!(file.metadata().unwrap().modified().unwrap(), modified);
}
fn grants(case: &Case) -> Vec<Arc<Grant>> {
    if case.upload {
        case.source_roots
            .iter()
            .rev()
            .map(|p| Arc::new(Grant::open(p.clone()).unwrap()))
            .collect()
    } else {
        vec![Arc::new(
            Grant::open(case.local_directory.join("download")).unwrap(),
        )]
    }
}
fn batch(case: &Case) -> Batch {
    let mut batch = if case.upload {
        Batch::upload(case.source_roots.clone(), "/checkpoint".into()).unwrap()
    } else {
        Batch::download(
            case.remote_roots.clone(),
            case.local_directory.join("download"),
        )
        .unwrap()
    };
    batch.enable_recovery(case.recoverable);
    if case.action == "ack-mkdir" {
        batch.ack_failure = Some("directory".into());
    }
    if case.action == "ack-publish" {
        batch.ack_failure = Some("file".into());
    }
    batch
}
#[test]
#[ignore]
#[cfg(windows)]
fn native_tree_resume_fixture() {
    let mut plan: Plan = serde_json::from_slice(
        &std::fs::read(
            std::env::var_os("SUTERM_SFTP_TREE_RESUME_PLAN").expect("SUTERM_SFTP_TREE_RESUME_PLAN"),
        )
        .unwrap(),
    )
    .unwrap();
    let worker = std::env::var("SUTERM_SFTP_TREE_HARD_WORKER").ok();
    if let Some(scenario) = &worker {
        let case = plan
            .cases
            .iter()
            .find(|case| &case.scenario == scenario)
            .unwrap();
        plan.output = case.local_directory.join("hard-worker-events.jsonl");
    }
    let mut output = BufWriter::new(File::create(&plan.output).unwrap());
    for case in &plan.cases {
        if worker
            .as_ref()
            .is_some_and(|scenario| scenario != &case.scenario)
        {
            continue;
        }
        if case.action == "hard-stop" && worker.is_none() {
            hard::run(&plan, case, &mut output);
            continue;
        }
        let first = start(&plan, case, "first", &mut output);
        first.control.submit_batch(batch(case)).unwrap();
        if matches!(case.action.as_str(), "ack-mkdir" | "ack-publish") {
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            assert_eq!(final_view.state, "uncertain");
            let record_id = final_view.recovery_id.clone().unwrap();
            let exact = final_view
                .uncertain_path
                .clone()
                .expect("ACK failure lost its precise target");
            assert!(page(&first.control, &final_view.id, 0)
                .unwrap()
                .entries
                .iter()
                .any(|entry| entry.state == "uncertain"));
            stop(&first, case, &mut output);
            let store = first.jobs.journal().unwrap().tree_recovery().unwrap();
            let snapshot = store.read(&record_id).unwrap();
            assert_eq!(snapshot.record.state, "uncertain");
            assert_eq!(
                snapshot.record.uncertain_path.as_deref(),
                Some(exact.as_str())
            );
            assert!(store.claim(&record_id, false).is_err());
            if !case.upload {
                assert!(
                    std::path::Path::new(&exact).exists(),
                    "real local ACK failure preceded mutation"
                );
            }
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":"uncertain","offsetBefore":0,"completedBefore":final_view.completed,"recoveryId":record_id,"rootId":snapshot.record.root_id,"differences":0,"adopted":false,"oldTemporary":snapshot.checkpoint.and_then(|c|c.temporary),"uncertainPath":exact,"ackCommitFailed":true}),
            );
            continue;
        }
        if matches!(case.action.as_str(), "open-denied" | "open-lost") {
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            assert_eq!(final_view.state, "interrupted");
            stop(&first, case, &mut output);
            let store = first.jobs.journal().unwrap().tree_recovery().unwrap();
            let record = store.page(0).unwrap().records.remove(0);
            let snapshot = store.read(&record.id).unwrap();
            let checkpoint = snapshot.checkpoint.as_ref().unwrap();
            let temporary = checkpoint.temporary.as_ref().unwrap();
            assert!(
                std::path::Path::new(temporary).is_file(),
                "failed source OPEN removed the created safe local part"
            );
            assert!(!record.retired);
            // A disconnected actor may not publish a later progress page;
            // the pre-EXCL checkpoint remains the durable residual authority.
            assert_eq!(snapshot.record.residual.as_ref(), Some(temporary));
            assert!(!matches!(
                snapshot.progress[checkpoint.index].state.as_str(),
                "completed" | "failed" | "skipped" | "cancelled"
            ));
            let original_id = record.id.clone();
            let claimed = store.claim(&record.id, false).unwrap();
            assert_eq!(claimed.record.id, original_id);
            drop(claimed);
            assert_eq!(store.page(0).unwrap().records[0].id, original_id);
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":0,"completedBefore":record.completed,"recoveryId":record.id,"rootId":record.root_id,"differences":0,"adopted":false,"oldTemporary":temporary,"createdPartPreserved":true}),
            );
            continue;
        }
        if case.action == "cancel-close" {
            late::run(&first, case, &mut output);
            continue;
        }
        if matches!(case.action.as_str(), "target-conflict" | "target-link") {
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            stop(&first, case, &mut output);
            let records = first
                .jobs
                .journal()
                .unwrap()
                .tree_recovery()
                .unwrap()
                .page(0)
                .unwrap()
                .records;
            if !case.recoverable {
                assert!(
                    records.is_empty(),
                    "once mode fabricated directory recovery authority"
                );
            }
            if case.action == "target-conflict" {
                assert_eq!(final_view.state, "completed");
                assert!(final_view.skipped > 0);
            } else {
                assert!(matches!(
                    final_view.state.as_str(),
                    "failed" | "interrupted"
                ));
            }
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":final_view.state,"offsetBefore":0,"completedBefore":final_view.completed,"recoveryId":final_view.recovery_id.unwrap_or_else(|| final_view.id.clone()),"rootId":records.first().map(|r|r.root_id.clone()).unwrap_or(final_view.id),"differences":0,"adopted":false,"oldTemporary":null,"recoverable":case.recoverable}),
            );
            continue;
        }
        if case.action.starts_with("lost-") {
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            assert_eq!(final_view.state, "uncertain");
            stop(&first, case, &mut output);
            let store = first.jobs.journal().unwrap().tree_recovery().unwrap();
            let record = store.page(0).unwrap().records.remove(0);
            assert_eq!(record.state, "uncertain");
            assert!(store.claim(&record.id, false).is_err());
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":0,"completedBefore":record.completed,"recoveryId":record.id,"rootId":record.root_id,"differences":record.differences,"adopted":false,"oldTemporary":record.residual}),
            );
            continue;
        }
        let view = if case.action == "unsealed" {
            wait(&first, case, &mut output, |view, _| {
                view.phase == "baseline" && !view.sealed
            })
        } else {
            wait(&first, case, &mut output, |_, entries| {
                entries.iter().any(|e| {
                    e.path.ends_with("/10-current.bin")
                        && e.state == "transferring"
                        && e.bytes >= 256 * 1024
                })
            })
        };
        first.control.pause_batch(&view.id, true).unwrap();
        let paused = wait(&first, case, &mut output, |view, _| {
            view.pause_state == "paused"
        });
        let store = first.jobs.journal().unwrap().tree_recovery().unwrap();
        let original_id = paused.recovery_id.clone().unwrap();
        let snapshot = store.read(&original_id).unwrap();
        let root_id = snapshot.record.root_id.clone();
        let offset = snapshot
            .checkpoint
            .as_ref()
            .and_then(|c| c.seed())
            .map_or(0, |s| s.offset);
        let old_temporary = snapshot
            .checkpoint
            .as_ref()
            .and_then(|c| c.seed())
            .map(|s| s.temporary);
        if case.action != "unsealed" {
            assert!(offset > 0, "pause did not persist real acknowledged bytes");
            assert!(snapshot.record.completed > 0);
        }
        assert!(first.control.batch_busy.load(Ordering::Acquire));
        assert!(first.control.submit_batch(batch(case)).is_err());
        // Browsing remains responsive and the acknowledged byte count remains fixed.
        first
            .control
            .action(Action::List {
                request_id: "paused-tree-list".into(),
                path: "/checkpoint".into(),
                more: false,
            })
            .unwrap();
        let began = Instant::now();
        let mut listed = false;
        while !listed || began.elapsed() < Duration::from_millis(100) {
            if let Some(ToolEvent::Sftp {
                event: Event::Directory { request_id, .. },
                ..
            }) = pump(&first, case, &mut output)
            {
                listed |= request_id == "paused-tree-list";
            }
            assert_eq!(status(&first.control).unwrap().bytes, paused.bytes);
            assert!(began.elapsed() < Duration::from_secs(10));
        }
        out(
            &mut output,
            json!({"kind":"tree-paused","scenario":case.scenario,"record":snapshot.record,"checkpoint":snapshot.checkpoint,"handlesRetained":true,"listSucceeded":listed}),
        );
        if case.action == "hard-stop" {
            hard::worker(&first, case, &paused, &snapshot, &mut output);
        }
        if case.action == "cancel" {
            std::fs::write(
                &case.mutation_marker,
                serde_json::to_vec(&json!({"cancel":true})).unwrap(),
            )
            .unwrap();
            first.control.cancel_batch(&paused.id).unwrap();
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            assert_eq!(final_view.state, "cancelled");
            stop(&first, case, &mut output);
            let record = store.page(0).unwrap().records.remove(0);
            assert!(record.retired);
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":offset,"completedBefore":paused.completed,"recoveryId":record.id,"rootId":root_id,"differences":record.differences,"adopted":false,"oldTemporary":old_temporary}),
            );
            continue;
        }
        if case.action == "live" {
            std::fs::write(
                &case.mutation_marker,
                serde_json::to_vec(&json!({"protect":old_temporary})).unwrap(),
            )
            .unwrap();
            // Deterministically clear pause after tree_step has returned and
            // immediately before step, reproducing the old retained-file race.
            first.control.tree_continue_gap.store(1, Ordering::Release);
            let final_view = wait(&first, case, &mut output, |view, _| !retained(view));
            assert_eq!(first.control.tree_continue_gap.load(Ordering::Acquire), 2);
            assert_eq!(final_view.state, "completed");
            stop(&first, case, &mut output);
            let record = store.page(0).unwrap().records.remove(0);
            assert_ne!(record.id, original_id);
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":offset,"completedBefore":paused.completed,"recoveryId":record.id,"rootId":root_id,"differences":record.differences,"adopted":true,"oldTemporary":old_temporary,"continueGapInjected":true}),
            );
            continue;
        }
        stop(&first, case, &mut output);
        let relative = match case.action.as_str() {
            "source-pending" => "20-pending.bin",
            "source-current" => "10-current.bin",
            _ => "00-done.bin",
        };
        let mut marker = json!({"protect":old_temporary});
        if case.action == "new-source" {
            if case.upload {
                std::fs::write(
                    case.source_roots[0].join("new-entry.bin"),
                    b"new source is outside the sealed plan",
                )
                .unwrap();
            } else {
                marker["add"] = json!("/checkpoint/treeA/new-entry.bin");
            }
        } else if case.action.starts_with("source-") {
            if case.upload {
                mutate(&case.source_roots[0].join(relative));
            } else {
                marker["mutate"] = json!(format!("/checkpoint/treeA/{relative}"));
            }
        } else if case.action == "target-completed" {
            if case.upload {
                marker["mutate"] = json!("/checkpoint/sourceA/00-done.bin");
            } else {
                mutate(&case.local_directory.join("download/treeA/00-done.bin"));
            }
        } else if case.action == "part-change" {
            if case.upload {
                marker["mutate"] = json!(old_temporary.clone().unwrap());
            } else {
                mutate(std::path::Path::new(old_temporary.as_ref().unwrap()));
            }
        } else if case.action == "part-missing" {
            if case.upload {
                marker["remove"] = json!(old_temporary.clone().unwrap());
            } else {
                std::fs::remove_file(old_temporary.as_ref().unwrap()).unwrap();
            }
        }
        std::fs::write(&case.mutation_marker, serde_json::to_vec(&marker).unwrap()).unwrap();
        let second = start(&plan, case, "second", &mut output);
        let session = store.claim(&original_id, false).unwrap();
        if case.action == "copy-missing" {
            assert!(validate_recovery_connection(
                &second.control,
                &second.control.journal().unwrap(),
                &session
            )
            .is_err());
            drop(session);
            stop(&second, case, &mut output);
            let record = store.page(0).unwrap().records.remove(0);
            assert_eq!(record.id, original_id);
            assert!(!record.retired);
            let held = store.claim(&record.id, false).unwrap();
            let preserved = held.checkpoint.as_ref().and_then(|c| c.seed()).unwrap();
            let original = snapshot.checkpoint.as_ref().and_then(|c| c.seed()).unwrap();
            assert_eq!(preserved.offset, original.offset);
            assert_eq!(preserved.prefix_sha256, original.prefix_sha256);
            assert!(!matches!(
                held.progress[held.checkpoint.as_ref().unwrap().index]
                    .state
                    .as_str(),
                "failed" | "skipped" | "completed" | "cancelled"
            ));
            drop(held);
            assert_eq!(store.page(0).unwrap().records[0].id, record.id);
            out(
                &mut output,
                json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":offset,"completedBefore":paused.completed,"recoveryId":record.id,"rootId":root_id,"differences":record.differences,"adopted":false,"oldTemporary":old_temporary}),
            );
            continue;
        }
        validate_recovery_connection(
            &second.control,
            &second.control.journal().unwrap(),
            &session,
        )
        .unwrap();
        let roots = authorized_roots(&session.plan, &grants(case)).unwrap();
        let mut recovered = Batch::restore(session, roots).unwrap();
        recovered.context = Some(second.control.journal().unwrap());
        recovered.bind_control(&second.control).unwrap();
        if recovered.shared.lock().unwrap().view.sealed {
            recovered.start_preflight().unwrap();
        }
        second.control.submit_batch(recovered).unwrap();
        let final_view = wait(&second, case, &mut output, |view, _| !retained(view));
        stop(&second, case, &mut output);
        let record = store.page(0).unwrap().records.remove(0);
        let adopted = record.id != original_id;
        if matches!(
            case.action.as_str(),
            "resume" | "unsealed" | "new-source" | "invalid-name"
        ) {
            assert_eq!(
                final_view.state,
                if case.action == "invalid-name" {
                    "partial"
                } else {
                    "completed"
                },
                "{}: {}",
                case.scenario,
                final_view.message
            );
            assert!(adopted);
        } else if case.action.starts_with("copy-") {
            assert!(matches!(record.state.as_str(), "interrupted" | "failed"));
            assert!(adopted);
            assert!(!record.retired);
            let current = store.read(&record.id).unwrap();
            assert_eq!(
                current
                    .checkpoint
                    .as_ref()
                    .and_then(|c| c.seed())
                    .unwrap()
                    .temporary,
                old_temporary.clone().unwrap()
            );

            let held = store.claim(&record.id, false).unwrap();
            let current_checkpoint = held.checkpoint.as_ref().unwrap();
            let preserved = current_checkpoint.seed().unwrap();
            let original = snapshot.checkpoint.as_ref().and_then(|c| c.seed()).unwrap();
            assert_eq!(preserved.offset, original.offset);
            assert_eq!(preserved.prefix_sha256, original.prefix_sha256);
            assert!(!matches!(
                held.progress[current_checkpoint.index].state.as_str(),
                "failed" | "skipped" | "completed" | "cancelled"
            ));
            drop(held);
            assert_eq!(store.page(0).unwrap().records[0].id, record.id);
        } else {
            assert_eq!(
                record.state, "blocked",
                "{}: {}",
                case.scenario, record.message
            );
            assert!(!adopted);
            assert!(record.differences > 0);
        }
        out(
            &mut output,
            json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":offset,"completedBefore":paused.completed,"recoveryId":record.id,"rootId":root_id,"differences":record.differences,"adopted":adopted,"oldTemporary":old_temporary}),
        );
    }
}

fn owned_download() -> (tempfile::TempDir, Batch, Active, Arc<Control>, Arc<Job>) {
    let directory = tempfile::tempdir().unwrap();
    let control = Arc::new(Control::default());
    let context = control.journal().unwrap();
    let job = Job::sftp_for_test(control.clone());
    let mut batch = Batch::download(vec!["/source/file".into()], directory.path().into()).unwrap();
    batch.enable_recovery(true);
    batch.start_journal(context.clone()).unwrap();
    batch
        .add(
            0,
            "/source/file".into(),
            "file".into(),
            None,
            0,
            "file".into(),
            Source::Remote {
                size: Some(6),
                modified: None,
            },
            None,
        )
        .unwrap();
    let mut hash = Sha256::new();
    hash.update(b"prefix");
    batch.sha256[0] = Some(crate::sftp_resume::hex(&hash));
    let plan = batch.plan(true).unwrap();
    batch
        .session
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .seal(plan)
        .unwrap();
    batch.shared.lock().unwrap().view.sealed = true;
    *control.batch.lock().unwrap() = Some(batch.shared.clone());
    control.batch_busy.store(true, Ordering::Release);
    let grant = batch.roots[0].grant.clone();
    let mut task = Task::new(
        "/source/file".into(),
        "download",
        Local::TreeDownload {
            grant: grant.clone(),
            relative: "file".into(),
            size: Some(6),
            modified: None,
        },
        Some(6),
    );
    task.batch = Some(0);
    task.batch_id = Some(batch.shared.lock().unwrap().view.id.clone());
    batch.prepare_task(&mut task, 0).unwrap();
    task.start_journal(&context).unwrap();
    let (mut file, temporary) = grant
        .temporary_recorded("file", |candidate| {
            task.phase("temporaryIntent", Some(candidate.into()))
                .map_err(std::io::Error::other)
        })
        .unwrap();
    file.write_all(b"prefix").unwrap();
    let mut flow = Flow::new(&mut task);
    flow.stage = Stage::Transfer;
    flow.total = 6;
    flow.position = 6;
    flow.hash = hash;
    task.view.bytes = 6;
    let active = Active {
        task,
        remote: None,
        file: Some(file),
        temporary: None,
        anchored_temporary: Some(temporary),
        owned_temporary: None,
        part: None,
        publishing: false,
        started: Instant::now(),
        progress: Instant::now(),
        flow: Some(flow),
    };
    (directory, batch, active, control, job)
}
fn idle<'a>(job: &'a Arc<Job>, control: Arc<Control>, active: Active) -> Actor<'a> {
    let mut input = tempfile::tempfile().unwrap();
    input.write_all(&[0, 0, 0, 5, 2, 0, 0, 0, 3]).unwrap();
    input.seek(SeekFrom::Start(0)).unwrap();
    Actor {
        job,
        control,
        protocol: Protocol::new(input, tempfile::tempfile().unwrap(), job.clone()).unwrap(),
        listings: VecDeque::new(),
        queue: VecDeque::new(),
        history: VecDeque::new(),
        active: Some(active),
        tree: None,
        pacer: rate::DataPacer::default(),
    }
}
#[test]
fn live_pause_retains_owned_current_handles_and_stops_the_actor() {
    let (_directory, mut batch, active, control, job) = owned_download();
    let path = active.anchored_temporary.as_ref().unwrap().residual();
    let mut actor = idle(&job, control.clone(), active);
    batch.shared.lock().unwrap().view.phase_progress = Some(PhaseProgress::new("saving", "metadata", None, 0, None));
    control.batch_pause.store(1, Ordering::Release);
    batch.pause_live(&mut actor).unwrap();
    assert!(batch.shared.lock().unwrap().view.phase_progress.is_none(), "a completed save must not become a frozen paused stage");
    control.batch_pause.store(2, Ordering::Release);
    assert!(actor.active.as_ref().unwrap().file.is_some());
    assert!(actor.active.as_ref().unwrap().anchored_temporary.is_some());
    assert_eq!(
        batch
            .session
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .checkpoint
            .as_ref()
            .unwrap()
            .offset,
        6
    );
    actor.step();
    assert_eq!(actor.active.as_ref().unwrap().task.view.bytes, 6);
    assert_eq!(std::fs::read(&path).unwrap(), b"prefix");
    let mut active = actor.active.take().unwrap();
    actor
        .preserve(&mut active, "interrupted", "test shutdown")
        .unwrap();
    drop(active);
    assert_eq!(std::fs::read(&path).unwrap(), b"prefix");
}
#[test]
fn failed_pause_checkpoint_cannot_drop_and_delete_the_owned_directory_part() {
    let (_directory, mut batch, active, control, job) = owned_download();
    let path = active.anchored_temporary.as_ref().unwrap().residual();
    {
        let mut session = batch.session.as_ref().unwrap().lock().unwrap();
        let mut invalid = session.checkpoint.clone().unwrap();
        invalid.offset = 7;
        assert!(session.checkpoint(invalid).is_err());
    }
    let mut actor = idle(&job, control, active);
    assert!(batch.pause_live(&mut actor).is_err());
    assert!(
        actor.active.as_ref().unwrap().anchored_temporary.is_some(),
        "failed pause lost the only owned temporary"
    );
    let mut active = actor.active.take().unwrap();
    assert!(actor
        .preserve(&mut active, "interrupted", "failed checkpoint")
        .is_err());
    drop(active);
    assert_eq!(
        std::fs::read(&path).unwrap(),
        b"prefix",
        "storage failure deleted a real owned partial"
    );
}
#[test]
fn root_reauthorization_uses_identity_even_when_names_or_selection_order_match() {
    let parent = tempfile::tempdir().unwrap();
    for name in ["first", "second", "wrong"] {
        std::fs::create_dir(parent.path().join(name)).unwrap();
    }
    let batch = Batch::upload(
        vec![parent.path().join("first"), parent.path().join("second")],
        "/remote".into(),
    )
    .unwrap();
    let plan = batch.plan(false).unwrap();
    let reversed = vec![batch.roots[1].grant.clone(), batch.roots[0].grant.clone()];
    let mapped = authorized_roots(&plan, &reversed).unwrap();
    assert_eq!(mapped[0].id, plan.roots[0].id);
    assert_eq!(mapped[0].grant.identity().unwrap(), plan.roots[0].identity);
    let wrong = Arc::new(Grant::open(parent.path().join("wrong")).unwrap());
    assert!(authorized_roots(&plan, &[wrong, reversed[0].clone()]).is_err());
}

#[test]
fn workspace_download_reauthorization_rejects_replaced_browsed_destination() {
    let selected = tempfile::tempdir().unwrap();
    let child = selected.path().join("team").join("incoming");
    let replacement = selected.path().join("replacement");
    std::fs::create_dir_all(&child).unwrap();
    std::fs::create_dir(&replacement).unwrap();

    let ancestor = Arc::new(Grant::open(selected.path().to_path_buf()).unwrap());
    ancestor.verify_directory("team/incoming", None).unwrap();
    let batch = Batch::download_in_workspace(
        vec!["/remote/file.bin".into()],
        ancestor.clone(),
        "team/incoming",
        true,
    )
    .unwrap();
    let plan = batch.plan(false).unwrap();
    assert_eq!(plan.roots[0].relative, "file.bin");
    let original = Arc::new(Grant::open(child.clone()).unwrap());
    assert!(authorized_roots(&plan, &[original]).is_ok());
    assert!(authorized_roots(&plan, &[ancestor]).is_err());
    drop(batch);

    std::fs::rename(&child, selected.path().join("original")).unwrap();
    std::fs::rename(replacement, &child).unwrap();
    let changed = Arc::new(Grant::open(child).unwrap());
    assert_eq!(changed.label.to_string_lossy(), plan.roots[0].local);
    assert_ne!(changed.identity().unwrap(), plan.roots[0].identity);
    assert!(authorized_roots(&plan, &[changed]).is_err());
}

#[test]
fn acknowledged_local_publication_is_never_shown_completed_before_its_directory_ack_commit() {
    let (directory, mut batch, mut active, _control, _job) = owned_download();
    let hash = active.flow.as_ref().unwrap().hash.clone();
    active.task.flow_checkpoint(6, &hash).unwrap();
    active.task.phase("publishIntent", None).unwrap();
    active
        .anchored_temporary
        .as_mut()
        .unwrap()
        .publish()
        .unwrap();
    active.file.take();
    active.anchored_temporary.take();
    active.task.view.state = "completed".into();
    active.task.view.bytes = 6;
    let id = batch
        .session
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .record
        .id
        .clone();
    let context = batch.context.as_ref().unwrap().clone();
    batch
        .session
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .inject_failure("head");
    batch.finish(active.task);
    let exact = batch.target_path(0);
    let view = batch.shared.lock().unwrap().view.clone();
    assert_eq!(view.completed, 0);
    assert_eq!(view.state, "uncertain");
    assert_eq!(view.uncertain_path.as_deref(), Some(exact.as_str()));
    assert_eq!(batch.shared.lock().unwrap().entries[0].state, "uncertain");
    assert_eq!(
        std::fs::read(directory.path().join("file")).unwrap(),
        b"prefix"
    );
    batch.stop("interrupted", "later generic connection stop".into(), None);
    assert_eq!(batch.state(), "uncertain");
    drop(batch);
    let saved = context.store.tree_recovery().unwrap().read(&id).unwrap();
    assert_eq!(saved.record.state, "uncertain");
    assert_eq!(saved.record.uncertain_path.as_deref(), Some(exact.as_str()));
    assert!(context
        .store
        .tree_recovery()
        .unwrap()
        .claim(&id, false)
        .is_err());
}
