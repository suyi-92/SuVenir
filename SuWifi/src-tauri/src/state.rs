use crate::{
    jobs::{Job, Jobs, Ticket},
    preferences::UiPreferences,
};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    probe::Probe,
    setup::Result,
    storage::status::StatusAge,
};
use suwifi_win32::wlan::scan::ScanCache;
use tokio::sync::Semaphore;

#[derive(Default)]
struct UiPersistState {
    latest_accepted: Option<(u64, UiPreferences)>,
    committed_rev: Option<u64>,
}

#[derive(Default)]
pub struct UiPersistence {
    pending: Mutex<UiPersistState>,
    writer: Mutex<()>,
}

impl UiPersistence {
    pub fn has_uncommitted(&self) -> bool {
        self.pending.lock().is_ok_and(|state| {
            state
                .latest_accepted
                .as_ref()
                .is_some_and(|(rev, _)| state.committed_rev != Some(*rev))
        })
    }

    pub fn flush(&self, save: impl FnOnce(UiPreferences) -> Result<()>) -> Result<()> {
        // Serialize file writes without blocking acceptance of a newer revision during I/O.
        let _writer = self.writer.lock().map_err(|_| worker_error())?;
        let (rev, prefs) = {
            let state = self.pending.lock().map_err(|_| worker_error())?;
            let Some((rev, prefs)) = &state.latest_accepted else {
                return Ok(());
            };
            if state.committed_rev == Some(*rev) {
                return Ok(());
            }
            (*rev, prefs.clone())
        };
        save(prefs)?;
        self.pending
            .lock()
            .map_err(|_| worker_error())?
            .committed_rev = Some(rev);
        Ok(())
    }

    pub fn flush_shutdown(
        self: &Arc<Self>,
        timeout: std::time::Duration,
        save: impl Fn(UiPreferences) -> Result<()> + Send + 'static,
    ) -> bool {
        if !self.has_uncommitted() {
            return true;
        }
        let ui = Arc::clone(self);
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut ok = true;
            while ui.has_uncommitted() {
                if ui.flush(&save).is_err() {
                    ok = false;
                    break;
                }
            }
            let _ = tx.send(ok);
        });
        if timeout.is_zero() {
            return false;
        }
        rx.recv_timeout(timeout).unwrap_or(false)
    }
}

#[derive(Default)]
struct LifecycleState {
    active_deploys: usize,
    closing: bool,
}

pub struct CloseGate {
    lifecycle: Arc<Mutex<LifecycleState>>,
    committed: bool,
}

impl CloseGate {
    pub fn commit(mut self) {
        self.committed = true;
    }
}

impl Drop for CloseGate {
    fn drop(&mut self) {
        if !self.committed {
            self.lifecycle
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .closing = false;
        }
    }
}

pub struct AppState {
    pub jobs: Mutex<Jobs>,
    deploy_lifetime: Mutex<CancelToken>,
    lifecycle: Arc<Mutex<LifecycleState>>,
    pub scans: Arc<Mutex<ScanCache>>,
    pub age: Arc<Mutex<StatusAge>>,
    pub origin: Instant,
    pub probe: Arc<Probe>,
    ui_seq: AtomicU64,
    pub ui: Arc<UiPersistence>,
    workers: Arc<Semaphore>,
    deployment: Arc<Semaphore>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            jobs: Mutex::default(),
            deploy_lifetime: Mutex::default(),
            lifecycle: Arc::default(),
            scans: Arc::default(),
            age: Arc::default(),
            origin: Instant::now(),
            probe: Arc::default(),
            ui_seq: AtomicU64::new(0),
            ui: Arc::default(),
            workers: Arc::new(Semaphore::new(6)),
            deployment: Arc::new(Semaphore::new(1)),
        }
    }
}
pub fn worker_error() -> CoreError {
    CoreError::new("worker", "后台操作未能完成，请重试。")
}

impl AppState {
    pub fn next_ui_seq(&self) -> u64 {
        self.ui_seq.fetch_add(1, Ordering::Relaxed) + 1
    }

    pub fn accept_ui(&self, req: UiPreferences) -> Result<()> {
        let rev = req.revision.unwrap_or_else(|| self.next_ui_seq());
        self.ui_seq.fetch_max(rev, Ordering::Relaxed);
        let mut state = self.ui.pending.lock().map_err(|_| worker_error())?;
        if state
            .latest_accepted
            .as_ref()
            .is_none_or(|(last, _)| rev > *last)
        {
            state.latest_accepted = Some((rev, req));
        }
        Ok(())
    }

    pub fn is_deploying(&self) -> bool {
        self.deployment.available_permits() == 0
            || self
                .lifecycle
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .active_deploys
                > 0
    }

    pub fn try_begin_close(&self) -> Result<CloseGate> {
        let mut state = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        if state.closing {
            return Err(CoreError::new("closing", "窗口正在关闭，请稍候。"));
        }
        if state.active_deploys > 0 || self.deployment.available_permits() == 0 {
            return Err(CoreError::new(
                "busy",
                "正在完成当前部署操作，请稍候再关闭窗口。",
            ));
        }
        state.closing = true;
        drop(state);
        Ok(CloseGate {
            lifecycle: Arc::clone(&self.lifecycle),
            committed: false,
        })
    }

    pub fn try_track_deploy(
        &self,
        on_change: impl Fn() + Send + Sync + 'static,
    ) -> Result<impl Drop> {
        struct Guard {
            lifecycle: Arc<Mutex<LifecycleState>>,
            on_change: Arc<dyn Fn() + Send + Sync>,
        }
        impl Drop for Guard {
            fn drop(&mut self) {
                let notify = {
                    let mut state = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
                    state.active_deploys = state.active_deploys.saturating_sub(1);
                    state.active_deploys == 0
                };
                if notify {
                    (self.on_change)();
                }
            }
        }
        let on_change: Arc<dyn Fn() + Send + Sync> = Arc::new(on_change);
        let notify = {
            let mut state = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
            if state.closing {
                return Err(CoreError::new("closing", "窗口正在关闭，请稍候。"));
            }
            state.active_deploys += 1;
            state.active_deploys == 1
        };
        if notify {
            on_change();
        }
        Ok(Guard {
            lifecycle: Arc::clone(&self.lifecycle),
            on_change,
        })
    }

    pub async fn validate_tracked<T: Send + 'static>(
        &self,
        on_change: impl Fn() + Send + Sync + 'static,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let guard = self.try_track_deploy(on_change)?;
        self.background(move |token| {
            let _guard = guard;
            work(token)
        })
        .await
    }

    pub async fn deploy_tracked<T: Send + 'static>(
        &self,
        on_change: impl Fn() + Send + Sync + 'static,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let guard = self.try_track_deploy(on_change)?;
        let token = self
            .deploy_lifetime
            .lock()
            .map_err(|_| worker_error())?
            .child_token();
        let permit = self
            .deployment
            .clone()
            .try_acquire_owned()
            .map_err(|_| CoreError::new("busy", "正在更新守护服务。"))?;
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            let _permit = permit;
            ensure_active(&token)?;
            work(&token)
        })
        .await
        .map_err(|_| worker_error())?
    }

    pub fn close(&self) {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .lifetime
            .cancel();
        self.deploy_lifetime
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cancel();
    }
    pub fn reload(&self) {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        jobs.lifetime.cancel();
        *jobs = Jobs::default();
        self.scans
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .invalidate_for_reload();
        *self
            .deploy_lifetime
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = CancelToken::new();
    }
    pub async fn request<T: Send + 'static>(
        &self,
        job: Job,
        req: Ticket,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let token = self
            .jobs
            .lock()
            .map_err(|_| worker_error())?
            .begin(job, req)?;
        self.read(token, work).await
    }
    pub async fn background<T: Send + 'static>(
        &self,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let token = self
            .jobs
            .lock()
            .map_err(|_| worker_error())?
            .lifetime
            .child_token();
        self.read(token, work).await
    }
    async fn read<T: Send + 'static>(
        &self,
        token: CancelToken,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let permit = tokio::select! {
            _=token.cancelled()=>return Err(CoreError::new("cancelled","请求已取消。")),
            permit=self.workers.clone().acquire_owned()=>permit.map_err(|_|worker_error())?,
        };
        let active = token.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            ensure_active(&active)?;
            work(&active)
        })
        .await
        .map_err(|_| worker_error())?;
        ensure_active(&token)?;
        result
    }
    #[cfg(test)]
    pub async fn deploy<T: Send + 'static>(
        &self,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        self.deploy_tracked(|| {}, work).await
    }
}
