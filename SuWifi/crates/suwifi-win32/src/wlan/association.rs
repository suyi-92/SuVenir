use super::{guid, radio, wide, WlanClient};
use crate::{
    error::{active, classify, NativeError, NativeResult},
    handles::WlanHandle,
    network::{addresses, gateway},
};
use std::{
    net::SocketAddr,
    ptr::null,
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    probe::address::{usable, Addresses},
    runtime::{LinkMode, LinkState},
};
use uuid::Uuid;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Association {
    pub profile: Option<String>,
    pub quality: Option<u8>,
}

#[derive(Default)]
pub struct PassiveLink {
    pub profile: Option<String>,
    pub ssid: Option<String>,
    pub quality: Option<u8>,
    pub radio: Option<bool>,
    pub addresses: Addresses,
}

pub(crate) fn current_ssid(data: &[u32]) -> Option<String> {
    // WLAN_CONNECTION_ATTRIBUTES places DOT11_SSID immediately after the profile WCHAR[256].
    let size = *data.get(130)? as usize;
    if !(1..=32).contains(&size) {
        return None;
    }
    let bytes = data
        .get(131..131 + size.div_ceil(4))?
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .take(size)
        .collect::<Vec<_>>();
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

pub(crate) fn profile_name(data: &[u32]) -> Option<String> {
    if *data.first()? != 1 {
        return None;
    }
    let words = data.get(2..130)?;
    let units = words
        .iter()
        .flat_map(|&v| [v as u16, (v >> 16) as u16])
        .collect::<Vec<_>>();
    wide(&units).filter(|name| !name.is_empty())
}

impl WlanHandle {
    pub(super) fn query(&self, id: Uuid, opcode: i32) -> NativeResult<Vec<u32>> {
        let mut size = 0;
        let result = self.buffer(|out| unsafe {
            (self.api.query)(self.raw, &guid(id), opcode, null(), &mut size, out, &mut 0)
        });
        match result {
            Ok(buffer) => Ok(unsafe {
                std::slice::from_raw_parts(buffer.raw.cast::<u32>(), size as usize / 4)
            }
            .to_vec()),
            Err(code) if classify(code) == NativeError::InvalidHandle => Err(code),
            Err(_) => Ok(vec![]),
        }
    }

    fn profile_name(&self, id: Uuid) -> NativeResult<Option<String>> {
        Ok(profile_name(&self.query(id, 7)?))
    }
}

pub(crate) fn sample(
    end: Instant,
    mut profile: impl FnMut() -> NativeResult<Option<String>>,
    addresses: impl FnOnce() -> NativeResult<Addresses>,
    mut reachable: impl FnMut(SocketAddr, SocketAddr, u32) -> bool,
    lan: Option<&mut dyn FnMut(u32) -> bool>,
) -> NativeResult<LinkState> {
    let left = || end.saturating_duration_since(Instant::now()).as_millis() as u32;
    if left() == 0 {
        return Ok(LinkState::default());
    }
    let before = profile()?;
    let mut stable =
        || -> NativeResult<bool> { Ok(left() > 0 && before == profile()? && left() > 0) };
    if left() == 0 {
        return Ok(LinkState::default());
    }
    let data = addresses()?;
    if !stable()? {
        return Ok(LinkState::default());
    }
    let mut link = LinkState {
        connected_profile: before.clone(),
        has_valid_ip: data.sources.iter().any(|s| usable(s.address.ip(), true)),
        ..Default::default()
    };
    if before.is_none() || !link.has_valid_ip {
        return Ok(link);
    }
    let pairs = gateway::pairs(&data);
    let reserve = if lan.is_some() { left() / 2 } else { 0 };
    for (i, &(src, dst)) in pairs.iter().enumerate() {
        let slice = (left().saturating_sub(reserve) / (pairs.len() - i) as u32).min(250);
        if slice == 0 {
            break;
        }
        let ok = reachable(src, dst, slice);
        if !stable()? {
            return Ok(LinkState::default());
        }
        if ok {
            link.lan_reachable = true;
            return Ok(link);
        }
    }
    if let Some(test) = lan {
        let remaining = left();
        if remaining > 0 {
            link.lan_reachable = test(remaining);
            if !stable()? {
                return Ok(LinkState::default());
            }
        }
    }
    Ok(link)
}

impl WlanClient {
    pub fn passive_link(&mut self, id: Uuid, cancel: &CancelToken) -> NativeResult<PassiveLink> {
        self.with(cancel, |handle| {
            let radio = radio::state(&handle.query(id, 4)?);
            let empty = PassiveLink {
                radio,
                ..Default::default()
            };
            if radio == Some(false) {
                return Ok(empty);
            }
            let before = handle.query(id, 7)?;
            let Some(name) = profile_name(&before) else {
                return Ok(empty);
            };
            active(cancel)?;
            let addresses = addresses::read(id)?;
            let quality = handle
                .query(id, 19)?
                .get(1)
                .filter(|&&q| q <= 100)
                .map(|&q| q as u8);
            active(cancel)?;
            let after = handle.query(id, 7)?;
            let ssid = current_ssid(&after);
            if profile_name(&after).as_ref() != Some(&name) || current_ssid(&before) != ssid {
                return Ok(empty);
            }
            Ok(PassiveLink {
                profile: Some(name),
                ssid,
                quality,
                radio,
                addresses,
            })
        })
    }

    pub fn association(&mut self, id: Uuid, cancel: &CancelToken) -> NativeResult<Association> {
        self.with(cancel, |handle| {
            for _ in 0..2 {
                let profile = handle.profile_name(id)?;
                if profile.is_none() {
                    return Ok(Association::default());
                }
                let quality = handle
                    .query(id, 19)?
                    .get(1)
                    .filter(|&&q| q <= 100)
                    .map(|&q| q as u8);
                active(cancel)?;
                if profile == handle.profile_name(id)? {
                    return Ok(Association { profile, quality });
                }
            }
            Ok(Association {
                profile: handle.profile_name(id)?,
                quality: None,
            })
        })
    }

    pub fn observe_link(
        &mut self,
        id: Uuid,
        mode: LinkMode,
        budget_ms: u32,
        cancel: &CancelToken,
        mut lan: Option<&mut dyn FnMut(u32) -> bool>,
    ) -> NativeResult<LinkState> {
        let end = Instant::now() + Duration::from_millis(budget_ms.min(800).into());
        if budget_ms == 0 {
            return Ok(LinkState::default());
        }
        self.with(cancel, |handle| {
            if Instant::now() >= end {
                return Ok(LinkState::default());
            }
            if mode == LinkMode::AssociationOnly {
                return Ok(LinkState {
                    connected_profile: handle.profile_name(id)?,
                    ..Default::default()
                });
            }
            if handle.radio_off(id)? {
                return Ok(LinkState {
                    radio_off: true,
                    ..Default::default()
                });
            }
            sample(
                end,
                || {
                    active(cancel)?;
                    handle.profile_name(id)
                },
                || addresses::read(id),
                |s, g, ms| gateway::reachable(s, g, ms, cancel),
                lan.as_mut()
                    .map(|f| &mut **f as &mut dyn FnMut(u32) -> bool),
            )
        })
    }
}
