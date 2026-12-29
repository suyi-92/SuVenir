use super::{uuid, wide, WlanClient};
use crate::{error::NativeResult, network::addresses};
use suwifi_core::clock::CancelToken;
use uuid::Uuid;
use windows_sys::Win32::NetworkManagement::WiFi::{
    wlan_interface_state_connected, WLAN_INTERFACE_INFO,
};

#[derive(Clone, Debug)]
pub struct Adapter {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub connected: bool,
}

pub(crate) fn match_interfaces(
    rows: &[WLAN_INTERFACE_INFO],
    nets: &[addresses::Interface],
) -> Vec<Adapter> {
    let mut adapters = rows
        .iter()
        .map(|row| {
            let id = uuid(row.InterfaceGuid);
            let net = nets.iter().find(|net| net.id == id);
            let description = net
                .map(|n| n.description.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| wide(&row.strInterfaceDescription).unwrap_or_default());
            let name = net
                .map(|n| n.friendly.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| description.clone());
            Adapter {
                id,
                name,
                description,
                connected: row.isState == wlan_interface_state_connected,
            }
        })
        .collect::<Vec<_>>();
    adapters.sort_by_key(|a| !a.connected);
    adapters
}

impl WlanClient {
    pub fn adapters(&mut self, cancel: &CancelToken) -> NativeResult<Vec<Adapter>> {
        self.with(cancel, |handle| {
            let buffer = handle.buffer(|out| unsafe {
                (handle.api.interfaces)(handle.raw, std::ptr::null(), out)
            })?;
            Ok(match_interfaces(
                unsafe { buffer.rows()? },
                &addresses::interfaces(None)?,
            ))
        })
    }
}
