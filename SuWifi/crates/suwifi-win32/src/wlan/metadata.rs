use crate::{
    error::{classify, NativeError, NativeResult},
    handles::WlanHandle,
};
use suwifi_core::identity::Profile;
use windows_sys::{core::GUID, Win32::NetworkManagement::WiFi::WLAN_PROFILE_INFO};

pub(super) fn read(
    handle: &WlanHandle,
    id: &GUID,
    row: &WLAN_PROFILE_INFO,
    name: &str,
) -> NativeResult<Profile> {
    let mut flags = 0u32;
    let mut granted = 0;
    let xml = handle.buffer(|out| unsafe {
        (handle.api.profile)(
            handle.raw,
            id,
            row.strProfileName.as_ptr(),
            std::ptr::null(),
            out,
            &mut flags,
            &mut granted,
        )
    });
    let flags = row.dwFlags | flags;
    match xml {
        Ok(xml) => {
            let text = unsafe { crate::network::addresses::wide_string(xml.raw) };
            Ok(Profile::from_metadata(name, flags, granted, 0, &text))
        }
        Err(code) if classify(code) == NativeError::InvalidHandle => Err(code),
        Err(code) => Ok(Profile::from_metadata(name, flags, granted, code, "")),
    }
}
