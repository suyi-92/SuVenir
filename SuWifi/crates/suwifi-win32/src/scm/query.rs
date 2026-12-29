use super::{check, wide};
use crate::{network::addresses::wide_string, storage::last, SERVICE_NAME};
use std::{
    ptr::null,
    time::{Duration, Instant},
};
use suwifi_core::{
    error::CoreError,
    setup::{Properties, Recovery, Result, ServiceInfo},
};
use windows_sys::Win32::System::Services::*;

pub(super) struct Service(pub SC_HANDLE);
impl Drop for Service {
    fn drop(&mut self) {
        unsafe {
            CloseServiceHandle(self.0);
        }
    }
}
impl Service {
    pub fn new(h: SC_HANDLE) -> Result<Self> {
        if h.is_null() {
            Err(last())
        } else {
            Ok(Self(h))
        }
    }
    pub fn manager(access: u32) -> Result<Self> {
        Self::new(unsafe { OpenSCManagerW(null(), null(), access) })
    }
    pub fn open(access: u32) -> Result<Self> {
        let scm = Self::manager(SC_MANAGER_CONNECT)?;
        Self::new(unsafe { OpenServiceW(scm.0, wide(SERVICE_NAME).as_ptr(), access) })
    }
    pub fn state(&self) -> Result<SERVICE_STATUS> {
        let mut status = SERVICE_STATUS::default();
        check(unsafe { QueryServiceStatus(self.0, &mut status) })?;
        Ok(status)
    }
    pub fn stable(&self) -> Result<SERVICE_STATUS> {
        self.wait(false)
    }
    pub fn wait_stopped(&self) -> Result<()> {
        self.wait(true).map(|_| ())
    }
    fn wait(&self, stopping: bool) -> Result<SERVICE_STATUS> {
        let start = Instant::now();
        wait_stable(
            stopping,
            || self.state(),
            || start.elapsed(),
            std::thread::sleep,
        )
    }

    fn info(&self, wait: bool) -> Result<ServiceInfo> {
        let status = if wait { self.stable()? } else { self.state()? };
        let mut buf = [0u64; 1024];
        let mut required = 0;
        unsafe {
            let config = buf.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
            check(QueryServiceConfigW(
                self.0,
                config,
                size_of_val(&buf) as _,
                &mut required,
            ))?;
            Ok(ServiceInfo {
                image: wide_string((*config).lpBinaryPathName),
                account: wide_string((*config).lpServiceStartName),
                start_type: (*config).dwStartType,
                running: status.dwCurrentState == SERVICE_RUNNING,
                own_process: (*config).dwServiceType == SERVICE_WIN32_OWN_PROCESS,
            })
        }
    }

    pub fn properties(&self) -> Result<Properties> {
        let mut buf = [0u64; 1024];
        let mut required = 0;
        unsafe {
            check(QueryServiceConfig2W(
                self.0,
                SERVICE_CONFIG_DESCRIPTION,
                buf.as_mut_ptr().cast(),
                size_of_val(&buf) as _,
                &mut required,
            ))?;
            let description =
                wide_string((*buf.as_ptr().cast::<SERVICE_DESCRIPTIONW>()).lpDescription);
            check(QueryServiceConfig2W(
                self.0,
                SERVICE_CONFIG_FAILURE_ACTIONS,
                buf.as_mut_ptr().cast(),
                size_of_val(&buf) as _,
                &mut required,
            ))?;
            let f = &*buf.as_ptr().cast::<SERVICE_FAILURE_ACTIONSW>();
            let actions = (0..f.cActions as usize)
                .map(|i| {
                    let action = *f.lpsaActions.add(i);
                    (action.Type, action.Delay)
                })
                .collect();
            Ok(Properties {
                description,
                recovery: Recovery {
                    reset_seconds: f.dwResetPeriod,
                    actions,
                    reboot_message: wide_string(f.lpRebootMsg),
                    command: wide_string(f.lpCommand),
                },
            })
        }
    }
}
pub(super) fn wait_stable(
    stopping: bool,
    mut read: impl FnMut() -> Result<SERVICE_STATUS>,
    elapsed: impl Fn() -> Duration,
    mut sleep: impl FnMut(Duration),
) -> Result<SERVICE_STATUS> {
    loop {
        let status = read()?;
        match status.dwCurrentState {
            SERVICE_STOPPED => return Ok(status),
            SERVICE_RUNNING if !stopping => return Ok(status),
            // The control handler only cancels the worker. STOP_PENDING can arrive later.
            SERVICE_RUNNING | SERVICE_START_PENDING | SERVICE_STOP_PENDING => {}
            _ => return Err(CoreError::new("serviceState", "服务处于不支持的状态。")),
        }
        let left = Duration::from_secs(18).saturating_sub(elapsed());
        if left.is_zero() {
            return Err(crate::storage::win_error(1460));
        }
        sleep(left.min(Duration::from_millis(200)));
    }
}
pub(super) fn inspect(wait: bool) -> Result<Option<ServiceInfo>> {
    match Service::open(SERVICE_QUERY_CONFIG | SERVICE_QUERY_STATUS) {
        Ok(s) => s.info(wait).map(Some),
        Err(e) if e.win32_code == Some(1060) => Ok(None),
        Err(e) => Err(e),
    }
}
pub fn query() -> Result<Option<ServiceInfo>> {
    inspect(false)
}
