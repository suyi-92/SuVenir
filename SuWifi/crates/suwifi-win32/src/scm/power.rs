use super::wide;
use crate::{storage::last, SERVICE_NAME};
use std::{ffi::c_void, ptr::null, sync::LazyLock};
use suwifi_core::{
    clock::{CancelToken, ResumeSignal},
    setup::Result,
};
use windows_sys::Win32::System::Services::*;

#[derive(Default)]
pub struct Signals {
    pub stop: CancelToken,
    pub resume: ResumeSignal,
}
pub static SIGNALS: LazyLock<Signals> = LazyLock::new(Signals::default);
const PBT_APMRESUMECRITICAL: u32 = 6;
const PBT_APMRESUMESUSPEND: u32 = 7;
const PBT_APMRESUMEAUTOMATIC: u32 = 18;

impl Signals {
    pub(super) fn control(&self, command: u32, event: u32) -> u32 {
        match command {
            SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN => self.stop.cancel(),
            SERVICE_CONTROL_POWEREVENT
                if matches!(
                    event,
                    PBT_APMRESUMECRITICAL | PBT_APMRESUMESUSPEND | PBT_APMRESUMEAUTOMATIC
                ) =>
            {
                self.resume.notify()
            }
            SERVICE_CONTROL_INTERROGATE | SERVICE_CONTROL_POWEREVENT => {}
            _ => return 120,
        }
        0
    }
}
unsafe extern "system" fn handler(
    command: u32,
    event: u32,
    _data: *mut c_void,
    _ctx: *mut c_void,
) -> u32 {
    std::panic::catch_unwind(|| SIGNALS.control(command, event)).unwrap_or(1)
}
pub fn register() -> Result<SERVICE_STATUS_HANDLE> {
    let name = wide(SERVICE_NAME);
    let h = unsafe { RegisterServiceCtrlHandlerExW(name.as_ptr(), Some(handler), null()) };
    if h.is_null() {
        Err(last())
    } else {
        Ok(h)
    }
}
