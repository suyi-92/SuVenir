use crate::error::CoreError;
use std::sync::Mutex;
pub use tokio_util::sync::CancellationToken as CancelToken;

pub trait Clock {
    fn now_ms(&self) -> u64;
    fn wait_ms(&mut self, ms: u64, cancel: &CancelToken) -> Result<(), CoreError>;
}

#[derive(Default)]
pub struct ResumeSignal(Mutex<Option<CancelToken>>);

impl ResumeSignal {
    pub fn notify(&self) {
        let active = self.0.lock().unwrap().take();
        if let Some(cycle) = active {
            cycle.cancel();
        }
    }

    pub(crate) fn start_cycle(&self, stop: &CancelToken) -> CancelToken {
        let cycle = stop.child_token();
        *self.0.lock().unwrap() = Some(cycle.clone());
        cycle
    }
}

pub fn ensure_active(cancel: &CancelToken) -> Result<(), CoreError> {
    if cancel.is_cancelled() {
        Err(CoreError::new("cancelled", "本轮操作已取消"))
    } else {
        Ok(())
    }
}
