use super::{guid, uuid, wide, WlanClient};
use crate::{
    error::{active, classify, NativeError, NativeResult},
    handles::{NotificationGuard, WlanHandle},
};
use std::{
    collections::HashMap,
    ffi::c_void,
    ptr::null,
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
        Arc, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    plan::{ScanResult, ScanState},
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
            });
        };
        let mut result = result.clone();
        if matches!(result.state, ScanState::Fresh | ScanState::UnconfirmedCache) {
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
                });
            }
            match handle.buffer(|out| unsafe {
                (handle.api.networks)(handle.raw, &guid(id), 0, null(), out)
            }) {
                Ok(buf) => Ok(ScanResult {
                    state,
                    quality: quality(unsafe { buf.rows()? }),
                }),
                Err(code) if classify(code) == NativeError::InvalidHandle => Err(code),
                Err(code) => Ok(ScanResult {
                    state: if code == 5 {
                        ScanState::Denied
                    } else {
                        ScanState::Failed
                    },
                    quality: HashMap::new(),
                }),
            }
        })?;
        if gui {
            self.scans.store(id, requested, result.clone());
        }
        Ok(result)
    }
}
