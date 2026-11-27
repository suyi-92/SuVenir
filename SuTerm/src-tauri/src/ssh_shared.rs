//! App-private OpenSSH transport pool and raw per-channel leases.
use serde::Serialize;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedAuthPrompt {
    pub transport_id: String,
    pub epoch: String,
    pub prompt_id: String,
    pub text: String,
    pub target: String,
    pub can_remember_password: bool,
    pub waiting_consumers: Vec<String>,
    pub consumer_labels: std::collections::BTreeMap<String, String>,
    pub waiting_tool_job_ids: Vec<String>,
}

#[derive(Serialize)]
pub struct SavedSshPassword {
    id: String,
    host: String,
    port: u16,
    user: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedTransportState {
    pub transport_id: String,
    pub epoch: String,
    pub pid: u32,
    pub state: &'static str,
    pub target: String,
    pub consumer_count: usize,
    pub grace_remaining_ms: Option<u64>,
    pub security_context: String,
}
#[tauri::command]
pub async fn ssh_shared_transport_state() -> Vec<SharedTransportState> {
    #[cfg(windows)] { native::transport_state() }
    #[cfg(not(windows))] { Vec::new() }
}

#[cfg(windows)]
#[path = "ssh_shared_windows.rs"]
mod native;
#[cfg(windows)]
pub(crate) use native::*;

#[cfg(not(windows))]
pub(crate) fn auth_state() -> Vec<SharedAuthPrompt> {
    Vec::new()
}

#[cfg(not(windows))]
pub(crate) fn auth_respond(
    _transport_id: &str,
    _prompt_id: &str,
    _response: String,
    _remember_password: bool,
) -> Result<(), String> {
    Err("共享 OpenSSH 连接当前需要 Windows 桌面应用".into())
}

#[cfg(windows)]
static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(windows)]
pub(crate) fn register_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

#[cfg(windows)]
fn report_save_error(message: String) {
    use tauri::Emitter;
    if let Some(app) = APP.get() {
        let _ = app.emit_to("main", "ssh-saved-password-error", serde_json::json!({ "message": message }));
    }
}

#[tauri::command]
pub async fn ssh_shared_auth_state() -> Vec<SharedAuthPrompt> {
    #[cfg(windows)] { native::auth_state() }
    #[cfg(not(windows))] { Vec::new() }
}
#[tauri::command]
pub async fn ssh_shared_auth_respond(transport_id: String, prompt_id: String, response: String, remember_password: Option<bool>) -> Result<(), String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            native::auth_respond(&transport_id, &prompt_id, response, remember_password.unwrap_or(false))
        })
        .await
        .map_err(|error| format!("SSH 认证响应任务失败：{error}"))?
    }
    #[cfg(not(windows))] { let _ = (transport_id, prompt_id, response, remember_password); Err("共享 OpenSSH 连接当前需要 Windows 桌面应用".into()) }
}

#[tauri::command]
pub fn ssh_saved_passwords_list() -> Result<Vec<SavedSshPassword>, String> {
    #[cfg(windows)] { native::list_saved_passwords() }
    #[cfg(not(windows))] { Ok(Vec::new()) }
}

#[tauri::command]
pub fn ssh_saved_password_forget(id: String) -> Result<(), String> {
    #[cfg(windows)] { native::forget_saved_password(&id) }
    #[cfg(not(windows))] { let _ = id; Err("SSH 密码管理当前需要 Windows 桌面应用".into()) }
}
#[tauri::command]
pub async fn ssh_shared_auth_cancel(transport_id: String) {
    #[cfg(windows)]
    {
        let _ = tauri::async_runtime::spawn_blocking(move || native::auth_cancel(&transport_id)).await;
    }
    #[cfg(not(windows))] { let _ = transport_id; }
}

#[tauri::command]
pub async fn ssh_shared_auth_cancel_consumer(transport_id: String, consumer_id: String) -> Vec<SharedAuthPrompt> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            native::auth_cancel_consumer(&transport_id, &consumer_id);
            native::auth_state()
        })
        .await
        .unwrap_or_default()
    }
    #[cfg(not(windows))] { let _ = (transport_id, consumer_id); Vec::new() }
}

#[tauri::command]
pub async fn ssh_shared_transport_expire(transport_id: String, epoch: String) {
    #[cfg(windows)]
    {
        let _ = tauri::async_runtime::spawn_blocking(move || native::expire_suspect_transport(&transport_id, &epoch)).await;
    }
    #[cfg(not(windows))] { let _ = (transport_id, epoch); }
}

#[tauri::command]
pub async fn ssh_shared_new_generation(host_id: String) -> Result<String, String> {
    #[cfg(windows)] { native::new_generation(&host_id) }
    #[cfg(not(windows))] { let _ = host_id; Err("共享 OpenSSH 连接当前需要 Windows 桌面应用".into()) }
}
