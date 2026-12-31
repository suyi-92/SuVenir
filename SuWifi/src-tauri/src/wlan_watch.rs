use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex,
};
use suwifi_win32::wlan::scan::AcmWatcher;
use tauri::{AppHandle, Manager};

static WLAN_NOTIFY_SEQ: AtomicU64 = AtomicU64::new(0);
static WATCHER_EPOCH: AtomicU64 = AtomicU64::new(0);
static ACTIVE_WATCHER: Mutex<Option<AcmWatcher>> = Mutex::new(None);

pub fn start(app: AppHandle) {
    let epoch = WATCHER_EPOCH.fetch_add(1, Ordering::AcqRel) + 1;
    let acm_app = app.clone();
    let watcher = AcmWatcher::start(move |guid, code| {
        let seq = WLAN_NOTIFY_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
        let handle = acm_app.clone();
        let adapter = guid.to_string();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(450)).await;
            if WLAN_NOTIFY_SEQ.load(Ordering::Acquire) != seq {
                return;
            }
            let Some(main) = handle.get_webview_window("main") else {
                return;
            };
            if !main.is_visible().unwrap_or(false) {
                return;
            }
            let _ = main.eval(format!(
                "window.dispatchEvent(new CustomEvent('suwifi://wlan-updated', {{ detail: {{ adapterGuid: {adapter:?}, code: {code} }} }}));"
            ));
        });
    });
    if let Ok(mut slot) = ACTIVE_WATCHER.lock() {
        *slot = watcher;
    }

    // Periodic foreground scan ticker (every 18s ONLY while native main window is visible)
    // so partial single-pass 5GHz USB Wi-Fi channel sweeps self-heal within seconds via 35s TTL cache.
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(18));
        interval.tick().await;
        loop {
            interval.tick().await;
            if WATCHER_EPOCH.load(Ordering::Acquire) != epoch {
                break;
            }
            let Some(main) = app.get_webview_window("main") else {
                break;
            };
            if !main.is_visible().unwrap_or(false) {
                continue;
            }
            let _ =
                main.eval("window.dispatchEvent(new CustomEvent('suwifi://wlan-periodic-scan'));");
        }
    });
}

pub fn stop() {
    WATCHER_EPOCH.fetch_add(1, Ordering::AcqRel);
    if let Ok(mut slot) = ACTIVE_WATCHER.lock() {
        *slot = None;
    }
}
