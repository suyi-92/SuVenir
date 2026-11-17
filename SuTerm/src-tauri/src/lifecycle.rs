use serde::Serialize;
use std::sync::{atomic::{AtomicBool, AtomicU64, Ordering}, Mutex};
use tauri::{Emitter, State};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Request { id: u64, action: String }

#[derive(Default)]
pub struct Lifecycle {
    ready: AtomicBool,
    navigation_allowed: AtomicBool,
    exit_allowed: AtomicBool,
    serial: AtomicU64,
    pending: Mutex<Option<Request>>,
}

impl Lifecycle {
    pub fn request(&self, app: &tauri::AppHandle, action: &str) -> bool {
        if !self.ready.load(Ordering::Acquire) { return false; }
        let request = {
            let mut pending = self.pending.lock().unwrap();
            // A close request takes priority over a pending refresh.
            if pending.as_ref().is_none_or(|current| current.action != "close" && action == "close") {
                *pending = Some(Request { id: self.serial.fetch_add(1, Ordering::AcqRel) + 1, action: action.into() });
            }
            pending.as_ref().unwrap().clone()
        };
        let _ = app.emit_to("main", "app-lifecycle-request", request);
        true
    }
    pub fn navigation(&self, app: &tauri::AppHandle) -> bool {
        if self.navigation_allowed.swap(false, Ordering::AcqRel) { return true; }
        !self.request(app, "reload")
    }
    pub fn exit_allowed(&self) -> bool { self.exit_allowed.load(Ordering::Acquire) }
    pub fn reset(&self) {
        self.ready.store(false, Ordering::Release);
        *self.pending.lock().unwrap() = None;
    }
}

#[tauri::command]
pub fn lifecycle_register(state: State<'_, Lifecycle>) {
    state.ready.store(true, Ordering::Release);
}

#[tauri::command]
pub fn lifecycle_request(app: tauri::AppHandle, state: State<'_, Lifecycle>, action: String) -> Result<(), String> {
    if !matches!(action.as_str(), "close" | "reload") { return Err("应用动作无效。".into()); }
    if !state.request(&app, &action) { return Err("应用尚未完成初始化。".into()); }
    Ok(())
}

#[tauri::command]
pub fn lifecycle_cancel(state: State<'_, Lifecycle>, id: u64) {
    let mut pending = state.pending.lock().unwrap();
    if pending.as_ref().is_some_and(|request| request.id == id) { *pending = None; }
}

#[tauri::command]
pub fn lifecycle_confirm(app: tauri::AppHandle, state: State<'_, Lifecycle>, id: u64) -> Result<String, String> {
    let mut pending = state.pending.lock().unwrap();
    let request = pending.as_ref().filter(|request| request.id == id).ok_or("应用退出请求已变化，请重试。")?.clone();
    *pending = None;
    drop(pending);
    if request.action == "close" {
        state.exit_allowed.store(true, Ordering::Release);
        app.exit(0);
    } else {
        state.navigation_allowed.store(true, Ordering::Release);
    }
    Ok(request.action)
}
