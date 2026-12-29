use crate::{error::native_error, network::dns::NetworkTransport, wlan::WlanClient};
use std::time::{Duration, Instant};
use suwifi_core::{
    clock::{ensure_active, CancelToken, Clock, ResumeSignal},
    engine::run_engine,
    error::CoreError,
    identity::Profile,
    plan::ScanResult,
    probe::{Health, Probe, ProbeMode},
    runtime::{KeeperRuntime, LinkMode, LinkState, Report},
    settings::{ProbePreset, ProbeScope, Settings},
};
use tokio::runtime::{Builder, Runtime};
use uuid::Uuid;

pub struct WindowsRuntime<'a, F> {
    settings: &'a Settings,
    id: Uuid,
    start: Instant,
    wifi: WlanClient,
    probe: Probe,
    executor: Option<Runtime>,
    report: F,
}

impl<F> Drop for WindowsRuntime<'_, F> {
    fn drop(&mut self) {
        if let Some(rt) = self.executor.take() {
            rt.shutdown_background();
        }
    }
}

impl<'a, F: FnMut(Report)> WindowsRuntime<'a, F> {
    pub fn new(settings: &'a Settings, report: F) -> Result<Self, CoreError> {
        let id = Uuid::parse_str(&settings.adapter).map_err(|_| native_error(87))?;
        let executor = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| CoreError::new("runtime", e.to_string()))?;
        Ok(Self {
            settings,
            id,
            start: Instant::now(),
            wifi: WlanClient::default(),
            probe: Probe::default(),
            executor: Some(executor),
            report,
        })
    }

    pub fn run(&mut self, stop: &CancelToken, resume: &ResumeSignal) -> Result<(), CoreError> {
        run_engine(self.settings, self, stop, resume)
    }
}

impl<F> Clock for WindowsRuntime<'_, F> {
    fn now_ms(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn wait_ms(&mut self, ms: u64, cancel: &CancelToken) -> Result<(), CoreError> {
        self.executor.as_ref().unwrap().block_on(async {
            tokio::select! {
                _=cancel.cancelled()=>ensure_active(cancel),
                _=tokio::time::sleep(Duration::from_millis(ms))=>Ok(()),
            }
        })
    }
}

impl<F: FnMut(Report)> KeeperRuntime for WindowsRuntime<'_, F> {
    fn check(
        &mut self,
        mode: ProbeMode,
        budget_ms: u32,
        cancel: &CancelToken,
    ) -> Result<Health, CoreError> {
        self.executor.as_ref().unwrap().block_on(self.probe.check(
            self.settings,
            mode,
            budget_ms,
            &NetworkTransport,
            cancel,
        ))
    }

    fn observe_link(
        &mut self,
        mode: LinkMode,
        budget_ms: u32,
        cancel: &CancelToken,
    ) -> Result<LinkState, CoreError> {
        let settings = self.settings;
        let mixed = settings.preset == ProbePreset::Custom
            && settings.has_internet()
            && settings
                .targets
                .iter()
                .any(|t| t.scope() == ProbeScope::Lan);
        let mut lan = |ms| {
            self.executor
                .as_ref()
                .unwrap()
                .block_on(self.probe.check(
                    settings,
                    ProbeMode::LanOnly,
                    ms,
                    &NetworkTransport,
                    cancel,
                ))
                .is_ok_and(|h| h.online)
        };
        self.wifi
            .observe_link(
                self.id,
                mode,
                budget_ms,
                cancel,
                if mixed { Some(&mut lan) } else { None },
            )
            .map_err(native_error)
    }

    fn profiles(&mut self, cancel: &CancelToken) -> Result<Vec<Profile>, CoreError> {
        self.wifi.profiles(self.id, cancel).map_err(native_error)
    }

    fn scan(&mut self, cancel: &CancelToken) -> Result<ScanResult, CoreError> {
        self.wifi.scan(self.id, false, cancel).map_err(native_error)
    }

    fn connect(&mut self, candidate: &Profile, cancel: &CancelToken) -> Result<u32, CoreError> {
        self.wifi
            .connect(self.settings, &candidate.name, cancel)
            .map_err(native_error)
    }

    fn report(&mut self, report: Report) {
        (self.report)(report)
    }
}
