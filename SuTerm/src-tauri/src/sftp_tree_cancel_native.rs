//! Cancel after the actual final remote CLOSE, while its ACK is held by Python.
//! The same production connection must remain usable for unrelated real work.
use super::*;

struct OwnedFirst<'a> {
    first: &'a Running,
    stopped: bool,
}
impl Drop for OwnedFirst<'_> {
    fn drop(&mut self) {
        if !self.stopped {
            let _ = self.first.jobs.cancel(&self.first.id);
            if !self.first.jobs.shutdown_and_wait(Duration::from_secs(15)) {
                eprintln!("owned late-cancel fixture connection did not finish its shutdown");
            }
        }
    }
}

fn ordinary_snapshot(first: &Running, task_id: &str) -> Option<crate::sftp_files::TaskView> {
    let mut cursor = 0;
    for _ in 0..321 {
        let page = first.jobs.sftp_snapshot(&first.id, cursor).unwrap();
        if let Some(task) = page.tasks.into_iter().find(|task| task.id == task_id) {
            return Some(task);
        }
        match page.next {
            Some(next) => {
                assert_ne!(next, cursor, "ordinary-task snapshot repeated its cursor");
                cursor = next;
            }
            None => return None,
        }
    }
    panic!("ordinary-task snapshot exceeded its bounded pagination");
}

pub(super) fn run(first: &Running, case: &Case, output: &mut BufWriter<File>) {
    assert_eq!(case.action, "cancel-close");
    assert!(
        case.recoverable,
        "late cancellation must exercise the safe directory store"
    );
    let mut owned = OwnedFirst {
        first,
        stopped: false,
    };
    let pending_path = case.mutation_marker.with_extension("close-pending");
    let release_path = case.mutation_marker.with_extension("close-release");
    let view = wait(first, case, output, |view, entries| {
        let pending = std::fs::read(&pending_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some_and(|value| value.get("path").and_then(Value::as_str).is_some());
        pending
            && view
                .current_path
                .as_deref()
                .is_some_and(|path| path.ends_with("/10-current.bin"))
            && entries.iter().any(|entry| {
                entry.path.ends_with("/10-current.bin")
                    && entry.state == "completing"
                    && entry.bytes == 4 * 1024 * 1024
                    && entry.total == Some(4 * 1024 * 1024)
            })
    });
    let gate: Value = serde_json::from_slice(&std::fs::read(&pending_path).unwrap()).unwrap();
    assert!(
        !release_path.exists(),
        "final CLOSE was released before cancellation was requested"
    );
    assert!(view.sealed);
    assert!(first.control.alive.load(Ordering::Acquire));
    assert!(first.control.batch_busy.load(Ordering::Acquire));
    let original_id = view
        .recovery_id
        .clone()
        .expect("safe directory has no recovery record");
    let store = first.jobs.journal().unwrap().tree_recovery().unwrap();
    let before = store.read(&original_id).unwrap();
    assert!(
        !before.record.retired,
        "directory recovery was retired before cancellation"
    );
    let root_id = before.record.root_id.clone();
    let checkpoint = before
        .checkpoint
        .clone()
        .expect("full current file has no durable checkpoint");
    assert!(before.plan.nodes[checkpoint.index]
        .remote
        .ends_with("/10-current.bin"));
    assert_eq!(checkpoint.offset, 4 * 1024 * 1024);
    assert_eq!(checkpoint.total, Some(checkpoint.offset));
    let temporary = checkpoint
        .temporary
        .clone()
        .expect("current owned temporary is not recorded");
    if case.upload {
        assert_eq!(gate["path"].as_str(), Some(temporary.as_str()));
    } else {
        let remote = format!("{}/10-current.bin", case.remote_roots[0]);
        assert_eq!(gate["path"].as_str(), Some(remote.as_str()));
        assert_eq!(
            std::fs::metadata(&temporary).unwrap().len(),
            checkpoint.offset
        );
    }
    out(
        output,
        json!({"kind":"tree-close-pending","scenario":case.scenario,"jobId":first.id,
        "record":before.record,"checkpoint":checkpoint,"gate":gate}),
    );

    // Cancellation is accepted while CLOSE is in flight. Only then let the
    // fixture send that already-executed operation's successful ACK.
    std::fs::write(
        &case.mutation_marker,
        serde_json::to_vec(&json!({"cancel":true})).unwrap(),
    )
    .unwrap();
    first.control.cancel_batch(&view.id).unwrap();
    assert!(first.control.batch_cancelled.load(Ordering::Acquire));
    std::fs::write(&release_path, b"release final CLOSE ACK after cancel").unwrap();
    let cancelled = wait(first, case, output, |view, _| view.state == "cancelled");
    assert!(!retained(&cancelled));
    // The public terminal View is stored just before the actor releases its
    // retained slot. Wait for that separate ownership commit as well.
    let released = Instant::now();
    while first.control.batch_busy.load(Ordering::Acquire) {
        if let Some(ToolEvent::Finished { message, .. }) = pump(first, case, output) {
            panic!("late cancellation ended the job before releasing its batch slot: {message}");
        }
        assert!(first.control.alive.load(Ordering::Acquire));
        assert!(
            released.elapsed() < Duration::from_secs(10),
            "cancelled batch retained its slot"
        );
    }
    assert!(!first.control.batch_busy.load(Ordering::Acquire));
    assert!(
        first.control.alive.load(Ordering::Acquire),
        "late batch cancellation poisoned the connection"
    );
    assert!(Arc::ptr_eq(
        &first.jobs.sftp_control(&first.id).unwrap(),
        &first.control
    ));
    let record = store.read(&original_id).unwrap().record;
    assert!(
        record.retired,
        "late cancellation retained replay authority"
    );
    assert_eq!(record.state, "abandoned");
    assert_eq!(record.root_id, root_id);
    if !case.upload {
        assert!(
            !std::path::Path::new(&temporary).exists(),
            "cancel retained its healthy owned local part"
        );
        assert!(
            !case
                .local_directory
                .join("download/treeA/10-current.bin")
                .exists(),
            "cancel published the current local target"
        );
    }

    // A healthy Control pointer alone does not prove actor usability. Complete
    // a fresh directory request and a real ordinary transfer on this exact job.
    let request_id = format!("{}-after-cancel-list", case.scenario);
    first
        .control
        .action(Action::List {
            request_id: request_id.clone(),
            path: "/checkpoint".into(),
            more: false,
        })
        .unwrap();
    let began = Instant::now();
    loop {
        match pump(first, case, output) {
            Some(ToolEvent::Sftp {
                event:
                    Event::Directory {
                        request_id: current,
                        ..
                    },
                ..
            }) if current == request_id => break,
            Some(ToolEvent::Sftp {
                event:
                    Event::Operation {
                        request_id: current,
                        outcome,
                        message,
                        ..
                    },
                ..
            }) if current == request_id => {
                assert_eq!(
                    outcome, "completed",
                    "post-cancel browsing failed: {message}"
                );
            }
            Some(ToolEvent::Finished { message, .. }) => {
                panic!("late cancellation closed the connection before browsing: {message}")
            }
            _ => {}
        }
        assert!(first.control.alive.load(Ordering::Acquire));
        assert!(
            began.elapsed() < Duration::from_secs(10),
            "same-connection post-cancel browsing timed out"
        );
    }
    let mut ordinary = if case.upload {
        let source = case.source_roots[1].join("small");
        let file = selected_readonly(&source).unwrap();
        let size = file.metadata().unwrap().len();
        let mut task = Task::new(
            "/checkpoint/after-cancel.txt".into(),
            "upload",
            Local::Upload(file),
            Some(size),
        );
        task.source_label = Some(source.display().to_string());
        task
    } else {
        Task::new(
            "/checkpoint/mixed.txt".into(),
            "download",
            Local::Download(case.local_directory.join("after-cancel.txt")),
            None,
        )
    };
    let task_id = ordinary.view.id.clone();
    // Explicitly retain the default ordinary-task ownership: this work must not
    // inherit the abandoned batch claim or be hidden among its child entries.
    assert!(ordinary.batch.is_none() && ordinary.batch_id.is_none());
    assert!(ordinary.tree_recovery.is_none());
    ordinary.overwrite = false;
    first.control.files(vec![ordinary]).unwrap();
    let began = Instant::now();
    let mut last = String::new();
    let completed = loop {
        if let Some(ToolEvent::Finished { message, .. }) = pump(first, case, output) {
            panic!("late cancellation closed the connection during unrelated work: {message}");
        }
        if let Some(task) = ordinary_snapshot(first, &task_id) {
            let text = serde_json::to_string(&task).unwrap();
            if text != last {
                out(
                    output,
                    json!({"kind":"tree-after-cancel-task","scenario":case.scenario,"jobId":first.id,"task":task}),
                );
                last = text;
            }
            if task.state == "completed" {
                break task;
            }
            assert!(
                !["failed", "cancelled", "interrupted", "uncertain", "skipped"]
                    .contains(&task.state.as_str()),
                "same-connection ordinary transfer failed: {last}"
            );
        }
        assert!(first.control.alive.load(Ordering::Acquire));
        assert!(
            began.elapsed() < Duration::from_secs(30),
            "same-connection ordinary transfer timed out: {last}"
        );
    };
    assert!(completed.bytes > 0);
    assert_eq!(completed.total, Some(completed.bytes));
    assert!(first.control.alive.load(Ordering::Acquire));
    assert!(!first.control.batch_busy.load(Ordering::Acquire));
    assert!(Arc::ptr_eq(
        &first.jobs.sftp_control(&first.id).unwrap(),
        &first.control
    ));
    assert!(store.read(&original_id).unwrap().record.retired);
    if !case.upload {
        assert_eq!(
            std::fs::metadata(case.local_directory.join("after-cancel.txt"))
                .unwrap()
                .len(),
            completed.bytes
        );
    }
    stop(first, case, output);
    owned.stopped = true;
    let final_record = store.read(&original_id).unwrap().record;
    assert!(final_record.retired);
    assert_eq!(final_record.state, "abandoned");
    out(
        output,
        json!({"kind":"tree-result","scenario":case.scenario,"state":final_record.state,
        "offsetBefore":checkpoint.offset,"completedBefore":view.completed,"recoveryId":original_id,
        "rootId":root_id,"differences":0,"adopted":false,"oldTemporary":temporary,"sameConnectionUsable":true}),
    );
}
