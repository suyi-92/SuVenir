use crate::{
    deployment::{self, ApplyRequest, DeploymentResult, RemoveRequest, ValidationResult},
    jobs::{Job, Ticket},
    preferences::{self, UiPreferences},
    state::{worker_error, AppState},
    status::{self, DiagnosticsRequest, DiagnosticsSnapshot, ServiceSnapshot},
    window::authorize,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex, time::Instant};
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    identity::Profile,
    plan::{ScanResult, ScanState},
    probe::{schedule::Winner, Health, ProbeMode},
    settings::{
        AddressFamilyPolicy, ProbePreset, ProbeProtocol, ProbeScope, ProbeTarget, Settings,
    },
    setup::Result,
    storage::baseline::ConfigSnapshot,
};
use suwifi_win32::{
    error::native_error,
    network::dns::NetworkTransport,
    storage::Files,
    wlan::{association::PassiveLink, scan::ScanCache, WlanClient},
};
use tauri::{State, WebviewWindow};
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterInfo {
    adapter_guid: String,
    name: String,
    connected: bool,
    offline: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSnapshot {
    adapter_guid: String,
    connected: bool,
    profile_name: Option<String>,
    ssid: Option<String>,
    quality: Option<u8>,
    addresses: Vec<String>,
    gateways: Vec<String>,
    radio: &'static str,
}
impl LinkSnapshot {
    fn new(adapter_guid: String, link: PassiveLink) -> Self {
        let ip = |a: std::net::SocketAddr| match a {
            std::net::SocketAddr::V6(v) if v.scope_id() != 0 => {
                format!("{}%{}", v.ip(), v.scope_id())
            }
            _ => a.ip().to_string(),
        };
        Self {
            adapter_guid,
            connected: link.profile.is_some(),
            profile_name: link.profile,
            ssid: link.ssid,
            quality: link.quality,
            addresses: link
                .addresses
                .sources
                .iter()
                .map(|s| ip(s.address))
                .collect(),
            gateways: link.addresses.gateways.into_iter().map(ip).collect(),
            radio: match link.radio {
                Some(true) => "on",
                Some(false) => "off",
                None => "unknown",
            },
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ScanRequest {
    ticket: Ticket,
    fresh: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSnapshot {
    adapter_guid: String,
    state: ScanState,
    quality: HashMap<String, u8>,
    notice: &'static str,
}
impl ScanSnapshot {
    fn new(adapter_guid: String, result: ScanResult) -> Self {
        let notice = match result.state {
            ScanState::Cached => "使用缓存信号。",
            ScanState::UnconfirmedCache => "未收到扫描完成通知，使用缓存信号。",
            ScanState::Denied => "定位权限受限，无法扫描信号，按列表顺序轮询。",
            ScanState::Failed => "读取信号失败，按列表顺序轮询。",
            ScanState::Fresh => "",
        };
        Self {
            adapter_guid,
            state: result.state,
            quality: result.quality,
            notice,
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeRequest {
    ticket: Ticket,
    policy: ProbePolicy,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProbePolicy {
    preset: ProbePreset,
    family: AddressFamilyPolicy,
    targets: Vec<ProbeTarget>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    online: bool,
    scope: ProbeScope,
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    family: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    protocol: Option<ProbeProtocol>,
}
pub fn scope(settings: &Settings) -> ProbeScope {
    if settings.has_internet() {
        ProbeScope::Internet
    } else {
        ProbeScope::Lan
    }
}
impl ProbeResult {
    fn new(settings: &Settings, health: Health, winner: Option<Winner>) -> Self {
        Self {
            online: health.online,
            scope: scope(settings),
            detail: health.detail,
            endpoint: winner.as_ref().map(|w| {
                if w.host.contains(':') {
                    format!("[{}]:{}", w.host, w.port)
                } else {
                    format!("{}:{}", w.host, w.port)
                }
            }),
            family: winner
                .as_ref()
                .map(|w| if w.ipv4 { "IPv4" } else { "IPv6" }),
            protocol: winner.map(|w| w.protocol),
        }
    }
}

#[tauri::command]
pub async fn read_config(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<ConfigSnapshot> {
    authorize(window.label())?;
    state.background(|_| Ok(Files::machine()?.snapshot())).await
}
#[tauri::command]
pub async fn list_adapters(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: Ticket,
) -> Result<Vec<AdapterInfo>> {
    authorize(window.label())?;
    state
        .request(Job::Adapters, req, |cancel| {
            Ok(WlanClient::default()
                .adapters(cancel)
                .map_err(native_error)?
                .into_iter()
                .map(|a| AdapterInfo {
                    adapter_guid: a.id.to_string(),
                    name: a.name,
                    connected: a.connected,
                    offline: false,
                })
                .collect())
        })
        .await
}
#[tauri::command]
pub async fn list_profiles(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: Ticket,
) -> Result<Vec<Profile>> {
    authorize(window.label())?;
    let id = req.adapter()?;
    state
        .request(Job::Profiles, req, move |cancel| {
            WlanClient::default()
                .profiles(id, cancel)
                .map_err(native_error)
        })
        .await
}
#[tauri::command]
pub async fn read_link(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: Ticket,
) -> Result<LinkSnapshot> {
    authorize(window.label())?;
    let id = req.adapter()?;
    state
        .request(Job::Link, req, move |cancel| {
            let link = WlanClient::default()
                .passive_link(id, cancel)
                .map_err(native_error)?;
            Ok(LinkSnapshot::new(id.to_string(), link))
        })
        .await
}
fn cached_scan(
    cache: &Mutex<ScanCache>,
    id: Uuid,
    fresh: bool,
    cancel: &CancelToken,
    scan: impl FnOnce() -> Result<ScanResult>,
) -> Result<ScanResult> {
    let requested = {
        let mut cache = cache.lock().map_err(|_| worker_error())?;
        ensure_active(cancel)?;
        let now = Instant::now();
        if let Some(result) = cache.begin(id, fresh, now) {
            return Ok(result);
        }
        now
    };
    let result = scan()?;
    ensure_active(cancel)?;
    cache
        .lock()
        .map_err(|_| worker_error())?
        .store(id, requested, result.clone());
    Ok(result)
}

#[tauri::command]
pub async fn scan_signals(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ScanRequest,
) -> Result<ScanSnapshot> {
    authorize(window.label())?;
    let id = req.ticket.adapter()?;
    let cache = state.scans.clone();
    state
        .request(Job::Scan, req.ticket, move |cancel| {
            let result = cached_scan(&cache, id, req.fresh, cancel, || {
                WlanClient::default()
                    .scan(id, false, cancel)
                    .map_err(native_error)
            })?;
            Ok(ScanSnapshot::new(id.to_string(), result))
        })
        .await
}
#[tauri::command]
pub async fn probe_target(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ProbeRequest,
) -> Result<ProbeResult> {
    authorize(window.label())?;
    let adapter = req.ticket.adapter()?.to_string();
    let probe = state.probe.clone();
    state
        .request(Job::Probe, req.ticket, move |cancel| {
            let mut settings = Settings {
                adapter,
                preset: req.policy.preset,
                family: req.policy.family,
                targets: req.policy.targets,
                ..Default::default()
            };
            if let Some(saved) = Files::machine()?.snapshot().settings {
                settings.restore_legacy_paths(&saved);
            }
            settings.validate_probe()?;
            let (health, winner) = tauri::async_runtime::block_on(probe.measure(
                &settings,
                ProbeMode::Normal,
                4000,
                &NetworkTransport,
                cancel,
            ))?;
            Ok(ProbeResult::new(&settings, health, winner))
        })
        .await
}
#[tauri::command]
pub async fn read_status(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: Ticket,
) -> Result<ServiceSnapshot> {
    authorize(window.label())?;
    let origin = state.origin;
    let age = state.age.clone();
    state
        .request(Job::Status, req, move |cancel| {
            status::read(age, origin, cancel)
        })
        .await
}
#[tauri::command]
pub async fn read_diagnostics(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: DiagnosticsRequest,
) -> Result<DiagnosticsSnapshot> {
    authorize(window.label())?;
    state.background(move |_| req.read()).await
}
#[tauri::command]
pub async fn validate_apply(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ApplyRequest,
) -> Result<ValidationResult> {
    authorize(window.label())?;
    state
        .background(move |token| deployment::validate(req, token))
        .await
}
#[tauri::command]
pub async fn apply_settings(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ApplyRequest,
) -> Result<DeploymentResult> {
    authorize(window.label())?;
    state
        .deploy(move |token| deployment::apply(req, token))
        .await
}
#[tauri::command]
pub async fn remove_service(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: RemoveRequest,
) -> Result<DeploymentResult> {
    authorize(window.label())?;
    state
        .deploy(move |token| deployment::remove(req, token))
        .await
}
#[tauri::command]
pub async fn read_ui_preferences(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<UiPreferences> {
    authorize(window.label())?;
    state.background(|_| preferences::read()).await
}
#[tauri::command]
pub async fn save_ui_preferences(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: UiPreferences,
) -> Result<()> {
    authorize(window.label())?;
    state.background(move |_| preferences::save(req)).await
}
#[tauri::command]
pub fn cancel_job(window: WebviewWindow, state: State<'_, AppState>, req: Ticket) -> Result<()> {
    authorize(window.label())?;
    state.jobs.lock().map_err(|_| worker_error())?.cancel(req);
    Ok(())
}

#[cfg(test)]
#[path = "../../tests/native/desktop_contracts.rs"]
mod tests;
