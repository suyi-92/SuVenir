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
    pub waiting_consumers: Vec<String>,
    pub consumer_labels: std::collections::BTreeMap<String, String>,
    pub waiting_tool_job_ids: Vec<String>,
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
pub fn ssh_shared_transport_state() -> Vec<SharedTransportState> {
    #[cfg(windows)] { native::transport_state() }
    #[cfg(not(windows))] { Vec::new() }
}

#[cfg(windows)]
#[path = "ssh_shared_windows.rs"]
mod native;
#[cfg(windows)]
pub(crate) use native::*;

#[tauri::command]
pub fn ssh_shared_auth_state() -> Vec<SharedAuthPrompt> {
    #[cfg(windows)] { native::auth_state() }
    #[cfg(not(windows))] { Vec::new() }
}
#[tauri::command]
pub fn ssh_shared_auth_respond(transport_id: String, prompt_id: String, response: String) -> Result<(), String> {
    #[cfg(windows)] { native::auth_respond(&transport_id, &prompt_id, response) }
    #[cfg(not(windows))] { let _ = (transport_id, prompt_id, response); Err("共享 OpenSSH 连接当前需要 Windows 桌面应用".into()) }
}
#[tauri::command]
pub fn ssh_shared_auth_cancel(transport_id: String) {
    #[cfg(windows)] { native::auth_cancel(&transport_id); }
    #[cfg(not(windows))] { let _ = transport_id; }
}

#[tauri::command]
pub fn ssh_shared_auth_cancel_consumer(transport_id: String, consumer_id: String) -> Vec<SharedAuthPrompt> {
    #[cfg(windows)] { native::auth_cancel_consumer(&transport_id, &consumer_id); native::auth_state() }
    #[cfg(not(windows))] { let _ = (transport_id, consumer_id); Vec::new() }
}

#[tauri::command]
pub fn ssh_shared_transport_expire(transport_id: String, epoch: String) {
    #[cfg(windows)] { native::expire_transport(&transport_id, &epoch); }
    #[cfg(not(windows))] { let _ = (transport_id, epoch); }
}

#[tauri::command]
pub fn ssh_shared_new_generation(host_id: String) -> Result<String, String> {
    #[cfg(windows)] { native::new_generation(&host_id) }
    #[cfg(not(windows))] { let _ = host_id; Err("共享 OpenSSH 连接当前需要 Windows 桌面应用".into()) }
}
