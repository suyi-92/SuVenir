//! A real process-boundary fixture: only the worker we spawn is hard-killed.
//! Its production NativeProcess owns its OpenSSH children in a Windows Job
//! Object with KILL_ON_JOB_CLOSE; no process-name or system-wide kill is used.
use super::*;
use std::process::{Child, Command, ExitStatus, Stdio};

const FIXTURE: &str = "sftp_files::tree::recovery::native::native_tree_resume_fixture";

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Ready {
    recovery_id: String,
    root_id: String,
    offset_before: u64,
    completed_before: usize,
    old_temporary: String,
}

/// A panic/readiness timeout must not orphan the one process this test owns.
/// Dropping its handles through a normal Rust unwind is not the tested stop.
struct OwnedWorker {
    child: Option<Child>,
}
impl OwnedWorker {
    fn alive(&mut self) -> bool {
        self.child
            .as_mut()
            .expect("hard worker already reaped")
            .try_wait()
            .expect("cannot inspect owned hard worker")
            .is_none()
    }
    fn kill_and_wait(&mut self) -> ExitStatus {
        let child = self.child.as_mut().expect("hard worker already reaped");
        assert!(
            child.try_wait().unwrap().is_none(),
            "hard worker exited before the hard termination"
        );
        child.kill().expect("cannot kill our owned hard worker");
        let status = child.wait().expect("cannot reap our owned hard worker");
        self.child.take();
        status
    }
}
impl Drop for OwnedWorker {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            if !matches!(child.try_wait(), Ok(Some(_))) {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

/// Recovery assertions can panic after connecting; cancel that exact connection
/// and let the production ownership path release all of its process handles.
struct OwnedConnection {
    running: Running,
    stopped: bool,
}
impl OwnedConnection {
    fn stop(&mut self, case: &Case, output: &mut BufWriter<File>) {
        stop(&self.running, case, output);
        self.stopped = true;
    }
}
impl Drop for OwnedConnection {
    fn drop(&mut self) {
        if !self.stopped {
            let _ = self.running.jobs.cancel(&self.running.id);
            let closed = self.running.jobs.shutdown_and_wait(Duration::from_secs(15));
            if !closed {
                // The single-test runner will fail and exit; its Windows Job
                // handles then close as well. Never broaden cleanup ownership.
                eprintln!("owned hard-resume connection did not finish its shutdown");
            }
        }
    }
}

pub(super) fn run(plan: &Plan, case: &Case, output: &mut BufWriter<File>) {
    assert_eq!(case.action, "hard-stop");
    assert!(
        std::env::var_os("SUTERM_SFTP_TREE_HARD_WORKER").is_none(),
        "a hard worker must not recursively spawn another worker"
    );
    let directory = std::fs::canonicalize(&case.local_directory).unwrap();
    let ready_path = directory.join("hard-ready.json");
    match std::fs::remove_file(&ready_path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => panic!("cannot remove this fixture's old readiness file: {error}"),
    }
    let log_path = directory.join("hard-worker.log");
    let log = File::create(&log_path).unwrap();
    let mut command = Command::new(std::env::current_exe().unwrap());
    command
        .arg(FIXTURE)
        .args(["--ignored", "--exact", "--nocapture"])
        .env("SUTERM_SFTP_TREE_HARD_WORKER", &case.scenario)
        .stdin(Stdio::null())
        .stdout(Stdio::from(log.try_clone().unwrap()))
        .stderr(Stdio::from(log));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let child = command
        .spawn()
        .expect("cannot spawn the isolated hard worker");
    let worker_pid = child.id();
    let mut worker = OwnedWorker { child: Some(child) };
    out(
        output,
        json!({"kind":"hard-worker-started","scenario":case.scenario,"pid":worker_pid,"workerLog":log_path}),
    );
    let began = Instant::now();
    let ready: Ready = loop {
        assert!(
            worker.alive(),
            "{} hard worker exited before readiness; see {}",
            case.scenario,
            log_path.display()
        );
        if ready_path.try_exists().unwrap() {
            let value = serde_json::from_slice(&std::fs::read(&ready_path).unwrap()).unwrap();
            assert!(worker.alive(), "worker exited while publishing readiness");
            break value;
        }
        assert!(
            began.elapsed() < Duration::from_secs(180),
            "{} hard worker readiness timed out; see {}",
            case.scenario,
            log_path.display()
        );
        std::thread::sleep(Duration::from_millis(25));
    };
    assert!(ready.offset_before >= 256 * 1024);
    assert!(ready.completed_before > 0);
    assert!(!ready.recovery_id.is_empty() && !ready.root_id.is_empty());
    assert!(!ready.old_temporary.is_empty());
    let store = crate::sftp_journal::Store::open(plan.journal_directory.join(&case.scenario))
        .unwrap()
        .tree_recovery()
        .unwrap();
    // Establish that this exact root claim really is held before killing its
    // owner, rather than merely recovering an already stopped task.
    assert!(store.claim(&ready.recovery_id, false).is_err());
    let before = store.read(&ready.recovery_id).unwrap();
    assert!(before.record.active);
    assert_eq!(before.record.root_id, ready.root_id);
    assert_eq!(
        before
            .checkpoint
            .as_ref()
            .and_then(|cp| cp.seed())
            .unwrap()
            .offset,
        ready.offset_before
    );
    let local_before = if case.upload {
        None
    } else {
        let bytes = std::fs::read(&ready.old_temporary).unwrap();
        assert!(bytes.len() as u64 >= ready.offset_before);
        Some(bytes)
    };
    // The server fixture uses this exact original part as a read-only protected
    // object. The marker is present before the replacement connection starts.
    std::fs::write(
        &case.mutation_marker,
        serde_json::to_vec(&json!({"protect":ready.old_temporary})).unwrap(),
    )
    .unwrap();
    let exit = worker.kill_and_wait();
    assert!(!exit.success(), "worker was not terminated abnormally");
    if let Some(bytes) = local_before {
        assert_eq!(
            std::fs::read(&ready.old_temporary).unwrap(),
            bytes,
            "hard termination deleted or changed the owned download partial"
        );
    }
    out(
        output,
        json!({"kind":"hard-worker-killed","scenario":case.scenario,"pid":worker_pid,"exitCode":exit.code(),"recoveryId":ready.recovery_id,"rootId":ready.root_id,"offsetBefore":ready.offset_before,"completedBefore":ready.completed_before,"oldTemporary":ready.old_temporary}),
    );

    // Reopen a fresh store and claim only after wait() has observed real process
    // exit. This proves the OS released the same stable, single root claim.
    let store = crate::sftp_journal::Store::open(plan.journal_directory.join(&case.scenario))
        .unwrap()
        .tree_recovery()
        .unwrap();
    let session = store.claim(&ready.recovery_id, false).unwrap();
    assert!(!session.record.active);
    assert_eq!(session.record.root_id, ready.root_id);
    assert_eq!(session.record.completed, ready.completed_before);
    assert_eq!(
        session
            .checkpoint
            .as_ref()
            .and_then(|cp| cp.seed())
            .unwrap()
            .temporary,
        ready.old_temporary
    );
    let mut second = OwnedConnection {
        running: start(plan, case, "hard-second", output),
        stopped: false,
    };
    validate_recovery_connection(
        &second.running.control,
        &second.running.control.journal().unwrap(),
        &session,
    )
    .unwrap();
    let roots = authorized_roots(&session.plan, &grants(case)).unwrap();
    let mut recovered = Batch::restore(session, roots).unwrap();
    recovered.context = Some(second.running.control.journal().unwrap());
    recovered.bind_control(&second.running.control).unwrap();
    assert!(recovered.shared.lock().unwrap().view.sealed);
    recovered.start_preflight().unwrap();
    second.running.control.submit_batch(recovered).unwrap();
    let final_view = wait(&second.running, case, output, |view, _| !retained(view));
    assert_eq!(final_view.state, "completed", "{}", final_view.message);
    second.stop(case, output);
    let record = store.page(0).unwrap().records.remove(0);
    assert_eq!(record.state, "completed");
    assert_eq!(record.root_id, ready.root_id);
    assert_ne!(record.id, ready.recovery_id);
    assert!(store.claim(&ready.recovery_id, false).is_err());
    out(
        output,
        json!({"kind":"tree-result","scenario":case.scenario,"state":record.state,"offsetBefore":ready.offset_before,"completedBefore":ready.completed_before,"recoveryId":record.id,"rootId":record.root_id,"differences":record.differences,"adopted":true,"oldTemporary":ready.old_temporary,"hardKilled":true,"workerPid":worker_pid,"claimReleased":true}),
    );
}

pub(super) fn worker(
    running: &Running,
    case: &Case,
    paused: &View,
    snapshot: &saved::Snapshot,
    output: &mut BufWriter<File>,
) -> ! {
    assert_eq!(
        std::env::var("SUTERM_SFTP_TREE_HARD_WORKER").unwrap(),
        case.scenario
    );
    assert_eq!(paused.pause_state, "paused");
    assert!(paused.sealed && snapshot.record.sealed && snapshot.record.active);
    assert!(running.control.batch_busy.load(Ordering::Acquire));
    let seed = snapshot
        .checkpoint
        .as_ref()
        .and_then(|cp| cp.seed())
        .unwrap();
    assert!(seed.offset >= 256 * 1024 && paused.completed > 0);
    assert_eq!(snapshot.record.completed, paused.completed);
    let ready = Ready {
        recovery_id: paused.recovery_id.clone().unwrap(),
        root_id: snapshot.record.root_id.clone(),
        offset_before: seed.offset,
        completed_before: paused.completed,
        old_temporary: seed.temporary,
    };
    assert_eq!(ready.recovery_id, snapshot.record.id);
    let directory = std::fs::canonicalize(&case.local_directory).unwrap();
    let mut file = tempfile::Builder::new()
        .prefix(".hard-ready-")
        .tempfile_in(&directory)
        .unwrap();
    serde_json::to_writer(&mut file, &ready).unwrap();
    file.flush().unwrap();
    file.as_file().sync_all().unwrap();
    file.persist(directory.join("hard-ready.json")).unwrap();
    out(
        output,
        json!({"kind":"hard-worker-ready","scenario":case.scenario,"pid":std::process::id(),"record":snapshot.record,"checkpoint":snapshot.checkpoint,"handlesRetained":true}),
    );
    // Never return or run stop()/Drop. Keep the real actor, open temporary and
    // root claim alive until the parent calls Child::kill on this process.
    loop {
        if let Some(ToolEvent::Finished { message, .. }) = pump(running, case, output) {
            panic!("hard worker connection exited before parent kill: {message}");
        }
        let current = status(&running.control).expect("hard worker lost its batch");
        assert_eq!(current.pause_state, "paused");
        assert_eq!(current.bytes, paused.bytes);
        assert!(running.control.batch_busy.load(Ordering::Acquire));
        std::thread::sleep(Duration::from_millis(10));
    }
}
