use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use suwifi_core::error::CoreError;
use suwifi_win32::storage::{Files, Reporter};

pub fn exit_code(e: &CoreError) -> i32 {
    e.win32_code
        .and_then(|n| i32::try_from(n).ok())
        .filter(|n| *n > 0)
        .unwrap_or(1)
}
pub fn event(state: &str, detail: &str) {
    if let Ok(files) = Files::machine() {
        Reporter::new(files).report_status_and_event(state, detail, true);
    }
}
pub const STOP_LOG_BUDGET: Duration = Duration::from_millis(100);

pub(crate) fn until(deadline: Instant, write: impl FnOnce() + Send + 'static) {
    if Instant::now() >= deadline {
        return;
    }
    let (tx, rx) = mpsc::channel();
    // A filesystem call already in progress cannot be cancelled by the dispatcher.
    let _ = thread::Builder::new().spawn(move || {
        write();
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
}

pub fn stop_event(end: Instant, state: &'static str, detail: &'static str) {
    let deadline = end.min(Instant::now() + STOP_LOG_BUDGET);
    until(deadline, move || {
        if let Ok(files) = Files::machine() {
            Reporter::new(files).try_stop_event(state, detail, deadline);
        }
    });
}
pub fn io(e: std::io::Error) -> CoreError {
    let mut error = CoreError::new("system", e.to_string());
    error.win32_code = e.raw_os_error().map(|n| n as u32);
    error
}
