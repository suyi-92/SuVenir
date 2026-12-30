pub mod adapters;
pub mod association;
mod connect;
pub(crate) mod loader;
mod metadata;
pub mod profiles;
mod radio;
pub mod scan;

#[cfg(test)]
#[path = "../../../../tests/native/wlan.rs"]
mod tests;

use crate::{
    error::{active, classify, NativeError, NativeResult},
    handles::WlanHandle,
};
use suwifi_core::clock::CancelToken;
use uuid::Uuid;
use windows_sys::core::GUID;

pub(crate) fn guid(id: Uuid) -> GUID {
    GUID::from_u128(id.as_u128())
}
fn uuid(id: GUID) -> Uuid {
    Uuid::from_fields(id.data1, id.data2, id.data3, &id.data4)
}
fn wide(data: &[u16]) -> Option<String> {
    String::from_utf16(&data[..data.iter().position(|&c| c == 0)?]).ok()
}

#[derive(Default)]
pub struct WlanClient {
    handle: Option<WlanHandle>,
    scans: scan::ScanCache,
}

fn retry<T, H>(
    handle: &mut Option<H>,
    cancel: &CancelToken,
    open: impl Fn() -> NativeResult<H>,
    mut action: impl FnMut(&H) -> NativeResult<T>,
) -> NativeResult<T> {
    for attempt in 0..2 {
        active(cancel)?;
        let result = (|| {
            if handle.is_none() {
                *handle = Some(open()?);
            }
            active(cancel)?;
            action(handle.as_ref().unwrap())
        })();
        if matches!(&result, Err(code) if classify(*code) == NativeError::InvalidHandle) {
            *handle = None;
            if attempt == 0 {
                continue;
            }
        }
        active(cancel)?;
        return result;
    }
    unreachable!()
}

impl WlanClient {
    fn with<T>(
        &mut self,
        cancel: &CancelToken,
        mut action: impl FnMut(&WlanHandle) -> NativeResult<T>,
    ) -> NativeResult<T> {
        retry(&mut self.handle, cancel, WlanHandle::open, |handle| {
            let result = action(handle);
            if handle.invalid.get() {
                Err(6)
            } else {
                result
            }
        })
    }
}
