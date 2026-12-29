use crate::jobs::{Job, Jobs, Ticket};
use std::{
    sync::{Arc, Mutex},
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

pub struct AppState {
    pub jobs: Mutex<Jobs>,
    pub scans: Arc<Mutex<ScanCache>>,
    pub age: Arc<Mutex<StatusAge>>,
    pub origin: Instant,
    pub probe: Arc<Probe>,
    workers: Arc<Semaphore>,
    deployment: Arc<Semaphore>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            jobs: Mutex::default(),
            scans: Arc::default(),
            age: Arc::default(),
            origin: Instant::now(),
            probe: Arc::default(),
            workers: Arc::new(Semaphore::new(6)),
            deployment: Arc::new(Semaphore::new(1)),
        }
    }
}
pub fn worker_error() -> CoreError {
    CoreError::new("worker", "后台操作未能完成，请重试。")
}

impl AppState {
    pub fn close(&self) {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .lifetime
            .cancel();
    }
    pub fn reload(&self) {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        jobs.lifetime.cancel();
        *jobs = Jobs::default();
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
    pub async fn deploy<T: Send + 'static>(
        &self,
        work: impl FnOnce(&CancelToken) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let token = self
            .jobs
            .lock()
            .map_err(|_| worker_error())?
            .lifetime
            .child_token();
        let permit = self
            .deployment
            .clone()
            .try_acquire_owned()
            .map_err(|_| CoreError::new("busy", "正在更新守护服务。"))?;
        tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            ensure_active(&token)?;
            work(&token)
        })
        .await
        .map_err(|_| worker_error())?
    }
}
