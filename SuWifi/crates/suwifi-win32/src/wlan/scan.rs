use super::{guid, uuid, wide, WlanClient};
use crate::{
    error::{active, classify, NativeError, NativeResult},
    handles::{NotificationGuard, WlanHandle},
};
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet},
    ffi::c_void,
    fmt::Write,
    ptr::null,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    plan::{NearbyNetwork, NearbySecurity, ScanResult, ScanState},
};
use uuid::Uuid;
use windows_sys::Win32::NetworkManagement::WiFi::{
    L2_NOTIFICATION_DATA, WLAN_AVAILABLE_NETWORK, WLAN_NOTIFICATION_SOURCE_ACM,
};

#[derive(Default)]
pub struct ScanCache {
    generation: u64,
    last_requested: HashMap<Uuid, Instant>,
    cached: HashMap<Uuid, (Instant, ScanResult)>,
}

impl ScanCache {
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn invalidate_for_reload(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.cached.clear();
    }
    pub fn begin(&mut self, id: Uuid, fresh: bool, now: Instant) -> Option<ScanResult> {
        let limited = self
            .last_requested
            .get(&id)
            .is_some_and(|stamp| now.duration_since(*stamp) < Duration::from_secs(10));
        if !limited && (fresh || !self.cached.contains_key(&id)) {
            self.last_requested.insert(id, now);
            return None;
        }
        let Some((_, result)) = self.cached.get(&id) else {
            return Some(ScanResult {
                state: ScanState::Cooldown,
                quality: HashMap::new(),
                nearby: Vec::new(),
            });
        };
        let mut result = result.clone();
        if result.state == ScanState::Fresh {
            result.state = ScanState::Cached;
        }
        Some(result)
    }

    pub fn store(&mut self, id: Uuid, requested: Instant, result: ScanResult) {
        if self.last_requested.get(&id) == Some(&requested) {
            self.cached.insert(id, (Instant::now(), result));
        }
    }

    pub fn store_for_generation(
        &mut self,
        generation: u64,
        id: Uuid,
        requested: Instant,
        result: ScanResult,
    ) {
        if self.generation == generation {
            self.store(id, requested, result);
        }
    }

    pub fn promote_saved(&mut self, id: Uuid, profile_name: &str, ssid_hex: &str) {
        self.generation = self.generation.wrapping_add(1);
        if let Some((_, cached)) = self.cached.get_mut(&id) {
            let mut best = None::<u8>;
            cached.nearby.retain(|n| {
                if n.ssid_hex.eq_ignore_ascii_case(ssid_hex) {
                    best = Some(best.map_or(n.quality, |q| q.max(n.quality)));
                    false
                } else {
                    true
                }
            });
            if let Some(q) = best {
                cached
                    .quality
                    .entry(profile_name.to_owned())
                    .and_modify(|cur| *cur = (*cur).max(q))
                    .or_insert(q);
            }
        }
    }
}

pub(crate) struct Signal {
    id: Uuid,
    armed: AtomicBool,
    outcome: AtomicU32,
}

impl Signal {
    pub(crate) fn new(id: Uuid) -> Self {
        Self {
            id,
            armed: AtomicBool::new(false),
            outcome: AtomicU32::new(0),
        }
    }
    pub(crate) fn start(&self, request: impl FnOnce() -> u32) -> u32 {
        self.armed.store(true, Ordering::Release);
        let code = request();
        if code != 0 {
            self.armed.store(false, Ordering::Release);
        }
        code
    }
    pub(crate) fn notify(&self, id: Uuid, source: u32, code: u32) {
        if self.armed.load(Ordering::Acquire)
            && id == self.id
            && source == WLAN_NOTIFICATION_SOURCE_ACM
            && matches!(code, 7 | 8)
        {
            let _ = self
                .outcome
                .compare_exchange(0, code, Ordering::AcqRel, Ordering::Acquire);
        }
    }
    pub(crate) fn outcome(&self) -> u32 {
        if self.armed.load(Ordering::Acquire) {
            self.outcome.load(Ordering::Acquire)
        } else {
            0
        }
    }
}

// A callback can arrive after registration has been retired. Never pass it a borrowed pointer.
static SIGNALS: LazyLock<Mutex<HashMap<usize, Arc<Signal>>>> = LazyLock::new(Mutex::default);
static NEXT: AtomicUsize = AtomicUsize::new(1);

struct Registration(usize);
impl Drop for Registration {
    fn drop(&mut self) {
        SIGNALS.lock().unwrap().remove(&self.0);
    }
}

unsafe extern "system" fn callback(data: *mut L2_NOTIFICATION_DATA, context: *mut c_void) {
    let Some(data) = (unsafe { data.as_ref() }) else {
        return;
    };
    if let Ok(signals) = SIGNALS.lock() {
        if let Some(signal) = signals.get(&(context as usize)) {
            signal.notify(
                uuid(data.InterfaceGuid),
                data.NotificationSource,
                data.NotificationCode,
            );
        }
    }
}

fn request(handle: &WlanHandle, id: Uuid, cancel: &CancelToken) -> NativeResult<ScanState> {
    let signal = Arc::new(Signal::new(id));
    let key = Registration(NEXT.fetch_add(1, Ordering::Relaxed));
    SIGNALS.lock().unwrap().insert(key.0, signal.clone());
    let code = unsafe {
        (handle.api.register)(
            handle.raw,
            WLAN_NOTIFICATION_SOURCE_ACM,
            0,
            Some(callback),
            key.0 as *const c_void,
            null(),
            &mut 0,
        )
    };
    if classify(code) == NativeError::InvalidHandle {
        return Err(code);
    }
    let _guard = NotificationGuard {
        handle,
        registered: code == 0,
    };
    active(cancel)?;
    let start = Instant::now();
    let result = signal
        .start(|| unsafe { (handle.api.scan)(handle.raw, &guid(id), null(), null(), null()) });
    if classify(result) == NativeError::InvalidHandle {
        return Err(result);
    }
    if result == 5 || code == 5 {
        return Ok(ScanState::Denied);
    }
    if result != 0 || code != 0 {
        return Ok(ScanState::UnconfirmedCache);
    }
    let limit = Duration::from_millis(2800);
    while start.elapsed() < limit {
        active(cancel)?;
        match signal.outcome() {
            7 => return Ok(ScanState::Fresh),
            8 => break,
            _ => std::thread::sleep(
                Duration::from_millis(10).min(limit.saturating_sub(start.elapsed())),
            ),
        }
    }
    Ok(ScanState::UnconfirmedCache)
}

pub(crate) fn quality(rows: &[WLAN_AVAILABLE_NETWORK]) -> HashMap<String, u8> {
    let mut values = HashMap::new();
    for row in rows {
        if row.bNetworkConnectable == 0 {
            continue;
        }
        if let Some(name) = wide(&row.strProfileName).filter(|n| !n.is_empty()) {
            let entry = values.entry(name).or_insert(0u8);
            *entry = (*entry).max(row.wlanSignalQuality.min(100) as u8);
        }
    }
    values
}

fn ssid_hex_of(row: &WLAN_AVAILABLE_NETWORK) -> Option<(String, String)> {
    let len = row.dot11Ssid.uSSIDLength as usize;
    if len == 0 || len > row.dot11Ssid.ucSSID.len() {
        return None;
    }
    let bytes = &row.dot11Ssid.ucSSID[..len];
    if bytes.iter().all(|&b| b == 0) {
        return None;
    }
    let ssid = String::from_utf8_lossy(bytes).into_owned();
    if ssid.trim().is_empty() || ssid.chars().any(|c| c < ' ') {
        return None;
    }
    let mut hex = String::with_capacity(len * 2);
    for b in bytes {
        let _ = write!(hex, "{b:02X}");
    }
    Some((ssid, hex))
}

fn classify_nearby_security(
    auth: i32,
    cipher: i32,
    security_enabled: bool,
) -> (&'static str, &'static str, NearbySecurity, u8) {
    let psk_cipher = match cipher {
        2 => Some("TKIP"),
        4 | 8 | 9 | 10 => Some("AES"),
        _ => None,
    };
    match auth {
        1 if !security_enabled || cipher == 0 => ("OPEN", "NONE", NearbySecurity::Open, 2),
        10 => ("OWE", "AES", NearbySecurity::EnhancedOpen, 4),
        9 => ("WPA3SAE", "AES", NearbySecurity::Personal, 7),
        7 => match psk_cipher {
            Some(c) => ("WPA2PSK", c, NearbySecurity::Personal, 6),
            None => ("UNSUPPORTED", "UNSUPPORTED", NearbySecurity::Unsupported, 0),
        },
        4 => match psk_cipher {
            Some(c) => ("WPAPSK", c, NearbySecurity::Personal, 5),
            None => ("UNSUPPORTED", "UNSUPPORTED", NearbySecurity::Unsupported, 0),
        },
        8 | 11 => ("WPA3ENT", "AES", NearbySecurity::Enterprise, 3),
        3 | 6 => ("WPA2ENT", "AES", NearbySecurity::Enterprise, 3),
        _ => ("UNSUPPORTED", "UNSUPPORTED", NearbySecurity::Unsupported, 0),
    }
}

pub(crate) fn nearby_networks(rows: &[WLAN_AVAILABLE_NETWORK]) -> Vec<NearbyNetwork> {
    let mut saved_ssids = HashSet::new();
    for row in rows {
        let has_profile =
            (row.dwFlags & 2 != 0) || wide(&row.strProfileName).is_some_and(|n| !n.is_empty());
        if has_profile {
            if let Some((_, hex)) = ssid_hex_of(row) {
                saved_ssids.insert(hex);
            }
        }
    }
    struct Aggregated {
        rank: u8,
        item: NearbyNetwork,
    }
    let mut grouped: HashMap<String, Aggregated> = HashMap::new();
    for row in rows {
        if row.dot11BssType != 0 && row.dot11BssType != 1 {
            continue;
        }
        if (row.dwFlags & 2 != 0) || wide(&row.strProfileName).is_some_and(|n| !n.is_empty()) {
            continue;
        }
        let Some((ssid, ssid_hex)) = ssid_hex_of(row) else {
            continue;
        };
        if saved_ssids.contains(&ssid_hex) {
            continue;
        }
        let (auth, cipher, security, rank) = classify_nearby_security(
            row.dot11DefaultAuthAlgorithm,
            row.dot11DefaultCipherAlgorithm,
            row.bSecurityEnabled != 0,
        );
        let quality = row.wlanSignalQuality.min(100) as u8;
        let connectable = row.bNetworkConnectable != 0;
        let cand_usable = connectable && security != NearbySecurity::Unsupported;
        match grouped.get_mut(&ssid_hex) {
            Some(agg) => {
                let cur_usable =
                    agg.item.connectable && agg.item.security != NearbySecurity::Unsupported;
                // Enterprise rank (3) > Open rank (2): an Enterprise SSID is never downgraded to Open;
                // among connectable candidates, higher security rank wins without cross-stitching connectable flags.
                let prefer_enterprise_over_open = (security == NearbySecurity::Enterprise
                    && agg.item.security == NearbySecurity::Open)
                    || (agg.item.security == NearbySecurity::Enterprise
                        && security == NearbySecurity::Open);
                let replace = if prefer_enterprise_over_open {
                    security == NearbySecurity::Enterprise
                        && (agg.item.security == NearbySecurity::Open || quality > agg.item.quality)
                } else {
                    (cand_usable, rank, quality) > (cur_usable, agg.rank, agg.item.quality)
                };
                if agg.item.security == security && agg.item.connectable == connectable {
                    agg.item.quality = agg.item.quality.max(quality);
                }
                if replace {
                    let merged_quality =
                        if agg.item.security == security && agg.item.connectable == connectable {
                            agg.item.quality.max(quality)
                        } else {
                            quality
                        };
                    agg.rank = rank;
                    agg.item.auth = auth.into();
                    agg.item.cipher = cipher.into();
                    agg.item.security = security;
                    agg.item.connectable = connectable;
                    agg.item.quality = merged_quality;
                }
            }
            None => {
                grouped.insert(
                    ssid_hex.clone(),
                    Aggregated {
                        rank,
                        item: NearbyNetwork {
                            ssid,
                            ssid_hex,
                            auth: auth.into(),
                            cipher: cipher.into(),
                            security,
                            quality,
                            connectable,
                        },
                    },
                );
            }
        }
    }
    let mut items: Vec<NearbyNetwork> = grouped.into_values().map(|agg| agg.item).collect();
    items.sort_by(|a, b| {
        Reverse(a.connectable)
            .cmp(&Reverse(b.connectable))
            .then_with(|| Reverse(a.quality).cmp(&Reverse(b.quality)))
            .then_with(|| a.ssid.cmp(&b.ssid))
    });
    items
}

impl WlanClient {
    pub fn scan(&mut self, id: Uuid, gui: bool, cancel: &CancelToken) -> NativeResult<ScanResult> {
        active(cancel)?;
        let requested = Instant::now();
        if gui {
            if let Some(result) = self.scans.begin(id, true, requested) {
                return Ok(result);
            }
        }
        let result = self.with(cancel, |handle| {
            let state = request(handle, id, cancel)?;
            active(cancel)?;
            if handle.invalid.get() {
                return Err(6);
            }
            if state == ScanState::Denied {
                return Ok(ScanResult {
                    state,
                    quality: HashMap::new(),
                    nearby: Vec::new(),
                });
            }
            match handle.buffer(|out| unsafe {
                (handle.api.networks)(handle.raw, &guid(id), 0, null(), out)
            }) {
                Ok(buf) => {
                    let rows = unsafe { buf.rows()? };
                    Ok(ScanResult {
                        state,
                        quality: quality(rows),
                        nearby: nearby_networks(rows),
                    })
                }
                Err(code) if classify(code) == NativeError::InvalidHandle => Err(code),
                Err(code) => Ok(ScanResult {
                    state: if code == 5 {
                        ScanState::Denied
                    } else {
                        ScanState::Failed
                    },
                    quality: HashMap::new(),
                    nearby: Vec::new(),
                }),
            }
        })?;
        if gui {
            self.scans.store(id, requested, result.clone());
        }
        Ok(result)
    }
}
