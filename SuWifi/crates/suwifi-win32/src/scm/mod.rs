pub mod account;
mod manager;
pub(crate) mod mutex;
pub mod power;
mod query;
#[cfg(test)]
#[path = "../../../../tests/native/scm.rs"]
mod tests;
pub use manager::{signal_loaded, Manager};
pub use query::query;

use crate::storage::last;
use std::os::windows::io::{FromRawHandle, OwnedHandle};
use suwifi_core::setup::Result;
use windows_sys::Win32::Foundation::HANDLE;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
fn handle(raw: HANDLE) -> Result<OwnedHandle> {
    if raw.is_null() {
        return Err(last());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}
fn check(ok: i32) -> Result<()> {
    if ok == 0 {
        Err(last())
    } else {
        Ok(())
    }
}
