use super::{handle, wide};
use crate::storage::{acl::Descriptor, last, win_error};
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use suwifi_core::setup::{MutexGuard, Result};
use windows_sys::Win32::{Foundation::*, System::Threading::*};

pub(super) const PROTECTED: &str = "D:P(A;;GA;;;SY)(A;;GA;;;BA)";
struct Guard {
    mutex: OwnedHandle,
    abandoned: bool,
}
impl MutexGuard for Guard {
    fn abandoned(&self) -> bool {
        self.abandoned
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        unsafe {
            ReleaseMutex(self.mutex.as_raw_handle());
        }
    }
}
pub(crate) fn acquire() -> Result<Box<dyn MutexGuard>> {
    let sd = Descriptor::new(PROTECTED)?;
    let mutex = handle(unsafe {
        CreateMutexW(&sd.attributes(), 0, wide(r"Global\SuWifi.Setup").as_ptr())
    })?;
    let abandoned = match unsafe { WaitForSingleObject(mutex.as_raw_handle(), 30_000) } {
        WAIT_OBJECT_0 => false,
        WAIT_ABANDONED => true,
        WAIT_TIMEOUT => return Err(win_error(1460)),
        _ => return Err(last()),
    };
    Ok(Box::new(Guard { mutex, abandoned }))
}
