use super::{guid, metadata, wide, WlanClient};
use crate::{
    error::{active, NativeResult},
    handles::WlanHandle,
};
use std::ptr::null;
use suwifi_core::{clock::CancelToken, identity::Profile};
use uuid::Uuid;
use windows_sys::Win32::NetworkManagement::WiFi::WLAN_PROFILE_INFO;

impl WlanHandle {
    pub(super) fn profiles(
        &self,
        id: Uuid,
        only: Option<&str>,
        cancel: &CancelToken,
    ) -> NativeResult<Vec<Profile>> {
        let id = guid(id);
        let list = self.buffer(|out| unsafe { (self.api.profiles)(self.raw, &id, null(), out) })?;
        let mut profiles = Vec::new();
        for row in unsafe { list.rows::<WLAN_PROFILE_INFO>()? } {
            active(cancel)?;
            let name = wide(&row.strProfileName).ok_or(13u32)?;
            if only.is_none_or(|wanted| name == wanted) {
                profiles.push(metadata::read(self, &id, row, &name)?);
            }
        }
        Ok(profiles)
    }
}

impl WlanClient {
    pub fn profiles(&mut self, id: Uuid, cancel: &CancelToken) -> NativeResult<Vec<Profile>> {
        self.with(cancel, |handle| handle.profiles(id, None, cancel))
    }
}
