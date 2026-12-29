use super::{guid, WlanClient};
use crate::error::{active, classify, NativeError, NativeResult};
use std::ptr::null;
use suwifi_core::{clock::CancelToken, policy::authorized, settings::Settings};
use uuid::Uuid;
use windows_sys::Win32::NetworkManagement::WiFi::{
    dot11_BSS_type_infrastructure, wlan_connection_mode_profile, WLAN_CONNECTION_PARAMETERS,
};

impl WlanClient {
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
        })
    }
}
