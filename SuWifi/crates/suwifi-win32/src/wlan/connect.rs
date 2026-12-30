use super::{guid, WlanClient};
use crate::error::{active, check, classify, NativeError, NativeResult};
use crate::handles::WlanHandle;
use std::ptr::null;
use suwifi_core::{
    clock::CancelToken,
    identity::Profile,
    policy::{authorized, ProfileAvailability},
    settings::Settings,
};
use uuid::Uuid;
use windows_sys::Win32::Foundation::{
    ERROR_NDIS_DOT11_POWER_STATE_INVALID, ERROR_REVISION_MISMATCH,
};
use windows_sys::Win32::NetworkManagement::WiFi::{
    dot11_BSS_type_infrastructure, wlan_connection_mode_profile, WLAN_CONNECTION_PARAMETERS,
};

fn submit(handle: &WlanHandle, id: Uuid, name: &str, cancel: &CancelToken) -> NativeResult<u32> {
    let profile: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let params = WLAN_CONNECTION_PARAMETERS {
        wlanConnectionMode: wlan_connection_mode_profile,
        strProfile: profile.as_ptr(),
        dot11BssType: dot11_BSS_type_infrastructure,
        ..Default::default()
    };
    active(cancel)?;
    let code = unsafe { (handle.api.connect)(handle.raw, &guid(id), &params, null()) };
    if classify(code) == NativeError::InvalidHandle {
        Err(code)
    } else {
        Ok(code)
    }
}

pub(super) fn interactive_access(profile: &Profile, allow_open: bool) -> NativeResult<()> {
    match profile.availability {
        ProfileAvailability::Missing => Err(1168),
        ProfileAvailability::Unreadable => Err(13),
        _ if !profile.can_connect || (profile.open && !allow_open) => Err(5),
        _ => Ok(()),
    }
}

impl WlanClient {
    pub fn connect_profile(
        &mut self,
        id: Uuid,
        name: &str,
        expected_ssid_hex: &str,
        expected_auth_tag: &str,
        allow_open: bool,
        cancel: &CancelToken,
    ) -> NativeResult<()> {
        self.with(cancel, |handle| {
            if handle.radio_off(id)? {
                return Err(ERROR_NDIS_DOT11_POWER_STATE_INVALID);
            }
            let profile = handle
                .profiles(id, Some(name), cancel)?
                .pop()
                .ok_or(1168u32)?;
            if profile.metadata_error == 0
                && (!profile.ssid_hex.eq_ignore_ascii_case(expected_ssid_hex)
                    || !profile.auth_tag.eq_ignore_ascii_case(expected_auth_tag))
            {
                return Err(ERROR_REVISION_MISMATCH);
            }
            interactive_access(&profile, allow_open)?;
            check(submit(handle, id, name, cancel)?)
        })
    }

    pub fn connect(
        &mut self,
        settings: &Settings,
        name: &str,
        cancel: &CancelToken,
    ) -> NativeResult<u32> {
        let id = Uuid::parse_str(&settings.adapter).map_err(|_| 87u32)?;
        if !settings.profiles.iter().any(|p| p.name == name) {
            return Ok(5);
        }
        self.with(cancel, |handle| {
            let Some(current) = handle.profiles(id, Some(name), cancel)?.pop() else {
                return Ok(1168);
            };
            if classify(current.metadata_error) == NativeError::Missing {
                return Ok(1168);
            }
            if !authorized(settings, &current) {
                return Ok(5);
            }
            submit(handle, id, name, cancel)
        })
    }
}
