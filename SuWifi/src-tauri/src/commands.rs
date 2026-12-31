use crate::{
    deployment::{self, ApplyRequest, DeploymentResult, RemoveRequest, ValidationResult},
    jobs::{Job, Ticket},
    preferences::{self, UiPreferences},
    state::{worker_error, AppState},
    status::{self, DiagnosticsRequest, DiagnosticsSnapshot, ServiceSnapshot},
    tray::{self, TrayState},
    window::{self, authorize, WindowFrameRequest},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    identity::{Profile, SecretText},
    plan::{NearbyNetwork, ScanResult, ScanState},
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
    wlan::{
        adapters::Adapter,
        association::{PassiveLink, PassiveLinkState},
        profiles::NewWifiProfile,
        scan::ScanCache,
        WlanClient,
    },
};
use tauri::{Manager, State, WebviewWindow};
use uuid::Uuid;
use windows_sys::Win32::Foundation::{
    ERROR_NDIS_DOT11_POWER_STATE_INVALID, ERROR_REVISION_MISMATCH,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterInfo {
    adapter_guid: String,
    name: String,
    description: String,
    connected: bool,
    offline: bool,
}

impl From<Adapter> for AdapterInfo {
    fn from(adapter: Adapter) -> Self {
        Self {
            adapter_guid: adapter.id.to_string(),
            name: adapter.name,
            description: adapter.description,
            connected: adapter.connected,
            offline: false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkSnapshot {
    adapter_guid: String,
    state: &'static str,
    connected: bool,
    profile_name: Option<String>,
    ssid: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ssid_hex: Option<String>,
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
            state: match link.state {
                PassiveLinkState::Connected => "connected",
                PassiveLinkState::Disconnected => "disconnected",
                PassiveLinkState::Transitioning => "transitioning",
                PassiveLinkState::Unknown => "unknown",
            },
            connected: link.state == PassiveLinkState::Connected,
            profile_name: link.profile,
            ssid: link.ssid,
            ssid_hex: link.ssid_hex,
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
    #[serde(default)]
    passive: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSnapshot {
    adapter_guid: String,
    state: ScanState,
    quality: HashMap<String, u8>,
    nearby: Vec<NearbyNetwork>,
    notice: &'static str,
}
impl ScanSnapshot {
    fn new(adapter_guid: String, result: ScanResult) -> Self {
        let notice = match result.state {
            ScanState::Cached => "使用缓存信号。",
            ScanState::UnconfirmedCache => "未收到扫描完成通知，使用缓存信号。",
            ScanState::Denied => "定位权限受限，无法扫描信号，按列表顺序轮询。",
            ScanState::Failed => "读取信号失败，按列表顺序轮询。",
            ScanState::Fresh | ScanState::Cooldown => "",
        };
        Self {
            adapter_guid,
            state: result.state,
            quality: result.quality,
            nearby: result.nearby,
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
            detail: if winner.is_some() {
                "目标响应符合预期".into()
            } else {
                health.detail
            },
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
    req: Option<Ticket>,
) -> Result<ConfigSnapshot> {
    authorize(window.label())?;
    match req {
        Some(ticket) => {
            state
                .request(Job::Config, ticket, |_| Ok(Files::machine()?.snapshot()))
                .await
        }
        None => state.background(|_| Ok(Files::machine()?.snapshot())).await,
    }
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
                .map(AdapterInfo::from)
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
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectRequest {
    ticket: Ticket,
    profile_name: String,
    ssid_hex: String,
    auth_tag: String,
    allow_open: bool,
}

impl ConnectRequest {
    fn adapter(&self) -> Result<Uuid> {
        if self.profile_name.trim().is_empty()
            || self.profile_name.contains('\0')
            || self.profile_name.encode_utf16().count() > 256
        {
            return Err(
                CoreError::new("invalidProfile", "请选择有效的已保存配置。").field("profileName")
            );
        }
        self.ticket.adapter()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    adapter_guid: String,
    profile_name: String,
    connected: bool,
    detail: String,
    link: LinkSnapshot,
}

fn connection_error(code: u32) -> CoreError {
    if code == ERROR_REVISION_MISMATCH {
        return CoreError::new(
            "identityChanged",
            "同名配置的网络身份已变更，请刷新后重新核对。",
        );
    }
    let mut error = native_error(code);
    error.message = match code {
        ERROR_NDIS_DOT11_POWER_STATE_INVALID => {
            error.kind = "radioOff";
            "无线射频已关闭，请先开启 Wi-Fi。".into()
        }
        5 => "没有连接此配置的权限，开放网络需要先确认风险。".into(),
        13 => "无线配置暂不可读，请刷新后重试。".into(),
        _ => format!("无法连接无线网络：{}", error.message),
    };
    error
}

fn ssid_matches_expected(expected_ssid_hex: &str, observed_ssid_hex: Option<&str>) -> bool {
    let expected = expected_ssid_hex.trim();
    if expected.is_empty() {
        return true;
    }
    observed_ssid_hex
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some_and(|actual| actual.eq_ignore_ascii_case(expected))
}

fn observe_connection(
    id: Uuid,
    name: String,
    expected_ssid_hex: &str,
    cancel: &CancelToken,
    mut sample: impl FnMut() -> Result<PassiveLink>,
    mut wait: impl FnMut() -> bool,
) -> Result<ConnectResult> {
    loop {
        ensure_active(cancel)?;
        let link = sample()?;
        if link.radio == Some(false) {
            return Err(connection_error(ERROR_NDIS_DOT11_POWER_STATE_INVALID));
        }
        let connected = link.state == PassiveLinkState::Connected
            && link.profile.as_ref() == Some(&name)
            && ssid_matches_expected(expected_ssid_hex, link.ssid_hex.as_deref());
        if connected || !wait() {
            return Ok(ConnectResult {
                adapter_guid: id.to_string(),
                detail: if connected {
                    format!("已切换至 {name}")
                } else {
                    "已发送连接请求，系统正在完成无线关联…".into()
                },
                profile_name: name,
                connected,
                link: LinkSnapshot::new(id.to_string(), link),
            });
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddProfileRequest {
    ticket: Ticket,
    ssid_hex: String,
    auth: String,
    cipher: String,
    #[serde(default)]
    passphrase: SecretText,
    #[serde(default)]
    allow_open: bool,
    #[serde(default)]
    auto_connect: bool,
    #[serde(default)]
    overwrite_profile_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddProfileResult {
    adapter_guid: String,
    profile: Profile,
    user_only: bool,
    detail: String,
}

#[tauri::command]
pub async fn add_wifi_profile(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: AddProfileRequest,
) -> Result<AddProfileResult> {
    authorize(window.label())?;
    let id = req.ticket.adapter()?;
    let cache = state.scans.clone();
    let AddProfileRequest {
        ticket,
        ssid_hex,
        auth,
        cipher,
        passphrase,
        allow_open,
        auto_connect,
        overwrite_profile_name,
    } = req;
    let is_overwrite = overwrite_profile_name.is_some();
    state
        .request(Job::AddProfile, ticket, move |cancel| {
            let mut client = WlanClient::default();
            let spec = NewWifiProfile {
                ssid_hex,
                auth,
                cipher,
                allow_open,
                auto_connect,
                overwrite_profile_name,
            };
            let added = client.add_profile(id, &spec, passphrase, cancel)?;
            if let Ok(mut guard) = cache.lock() {
                guard.promote_saved(id, &added.profile.name, &added.profile.ssid_hex);
            }
            let scope_note = if added.user_only {
                "（已按当前用户权限保存，可手动连接；开机前后台守护需所有用户配置）"
            } else {
                ""
            };
            let detail = if is_overwrite {
                format!("已更新「{}」的无线配置{scope_note}。", added.profile.name)
            } else {
                format!(
                    "已将「{}」加入已保存的 Wi-Fi{scope_note}。",
                    added.profile.name
                )
            };
            Ok(AddProfileResult {
                adapter_guid: id.to_string(),
                profile: added.profile,
                user_only: added.user_only,
                detail,
            })
        })
        .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ForgetProfileRequest {
    ticket: Ticket,
    profile_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgetProfileResult {
    adapter_guid: String,
    profile_name: String,
    existed: bool,
    detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<LinkSnapshot>,
}

#[tauri::command]
pub async fn forget_wifi_profile(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ForgetProfileRequest,
) -> Result<ForgetProfileResult> {
    authorize(window.label())?;
    let id = req.ticket.adapter()?;
    let cache = state.scans.clone();
    let ForgetProfileRequest {
        ticket,
        profile_name,
    } = req;
    state
        .request(Job::ForgetProfile, ticket, move |cancel| {
            let mut client = WlanClient::default();
            let existed = client.delete_profile(id, &profile_name, cancel)?;
            if let Ok(mut guard) = cache.lock() {
                guard.forget_saved(id, &profile_name);
            }
            let link = client
                .passive_link(id, cancel)
                .ok()
                .map(|l| LinkSnapshot::new(id.to_string(), l));
            let detail = if existed {
                format!("已从系统忘记「{profile_name}」。")
            } else {
                format!("系统已无「{profile_name}」无线配置，已从列表移除。")
            };
            Ok(ForgetProfileResult {
                adapter_guid: id.to_string(),
                profile_name,
                existed,
                detail,
                link,
            })
        })
        .await
}

#[tauri::command]
pub async fn connect_profile(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ConnectRequest,
) -> Result<ConnectResult> {
    authorize(window.label())?;
    let id = req.adapter()?;
    state
        .request(Job::Connect, req.ticket, move |cancel| {
            let mut client = WlanClient::default();
            client
                .connect_profile(
                    id,
                    &req.profile_name,
                    &req.ssid_hex,
                    &req.auth_tag,
                    req.allow_open,
                    cancel,
                )
                .map_err(connection_error)?;
            let deadline = Instant::now() + Duration::from_secs(8);
            observe_connection(
                id,
                req.profile_name,
                &req.ssid_hex,
                cancel,
                || client.passive_link(id, cancel).map_err(native_error),
                || {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining.is_zero() {
                        return false;
                    }
                    std::thread::sleep(remaining.min(Duration::from_millis(350)));
                    true
                },
            )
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
    let (generation, requested) = {
        let mut cache = cache.lock().map_err(|_| worker_error())?;
        ensure_active(cancel)?;
        let now = Instant::now();
        if let Some(result) = cache.begin(id, fresh, now) {
            return Ok(result);
        }
        (cache.generation(), now)
    };
    let result = scan()?;
    ensure_active(cancel)?;
    let merged = cache
        .lock()
        .map_err(|_| worker_error())?
        .store_for_generation(generation, id, requested, result);
    Ok(merged)
}

fn passive_scan(
    cache: &Mutex<ScanCache>,
    id: Uuid,
    cancel: &CancelToken,
    read: impl FnOnce() -> Result<ScanResult>,
) -> Result<ScanResult> {
    let generation = {
        let cache = cache.lock().map_err(|_| worker_error())?;
        ensure_active(cancel)?;
        cache.generation()
    };
    let result = read()?;
    ensure_active(cancel)?;
    let merged = cache
        .lock()
        .map_err(|_| worker_error())?
        .store_passive_for_generation_at(generation, id, result, Instant::now());
    Ok(merged)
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
    let passive = req.passive;
    let fresh = req.fresh;
    state
        .request(Job::Scan, req.ticket, move |cancel| {
            let result = if passive {
                passive_scan(&cache, id, cancel, || {
                    WlanClient::default()
                        .read_available(id, cancel)
                        .map_err(native_error)
                })?
            } else {
                cached_scan(&cache, id, fresh, cancel, || {
                    WlanClient::default()
                        .scan(id, false, cancel)
                        .map_err(native_error)
                })?
            };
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
static NATIVE_DEPLOY_SYNC_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleSnapshot {
    pub deploying: bool,
}

fn eval_native_deploying(app: &tauri::AppHandle) -> std::result::Result<(), ()> {
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let res = if let Some(main) = handle.get_webview_window("main") {
            let active = handle.state::<AppState>().is_deploying();
            let flag = if active { "true" } else { "false" };
            main.eval(format!(
                "window.__SUWIFI_NATIVE_DEPLOYING__ = {flag}; window.dispatchEvent(new CustomEvent('suwifi://native-deploying', {{ detail: {flag} }}));"
            ))
            .map_err(|_| ())
        } else {
            Ok(())
        };
        let _ = tx.send(res);
    })
    .map_err(|_| ())?;
    rx.recv_timeout(std::time::Duration::from_millis(250))
        .map_err(|_| ())?
}

pub fn sync_native_deploying(app: &tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let seq = NATIVE_DEPLOY_SYNC_SEQ.fetch_add(1, Ordering::AcqRel) + 1;
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for delay_ms in [0_u64, 25, 75, 200, 500] {
            if delay_ms > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            }
            if NATIVE_DEPLOY_SYNC_SEQ.load(Ordering::Acquire) != seq {
                return;
            }
            if handle.get_webview_window("main").is_none() {
                return;
            }
            if eval_native_deploying(&handle).is_ok() {
                return;
            }
        }
    });
}

#[tauri::command]
pub fn read_lifecycle_state(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<LifecycleSnapshot> {
    authorize(window.label())?;
    Ok(LifecycleSnapshot {
        deploying: state.is_deploying(),
    })
}

#[tauri::command]
pub async fn validate_apply(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ApplyRequest,
) -> Result<ValidationResult> {
    authorize(window.label())?;
    let app = window.app_handle().clone();
    state
        .validate_tracked(
            move || sync_native_deploying(&app),
            move |token| deployment::validate(req, token),
        )
        .await
}
#[tauri::command]
pub async fn apply_settings(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: ApplyRequest,
) -> Result<DeploymentResult> {
    authorize(window.label())?;
    let app = window.app_handle().clone();
    state
        .deploy_tracked(
            move || sync_native_deploying(&app),
            move |token| deployment::apply(req, token),
        )
        .await
}
#[tauri::command]
pub async fn remove_service(
    window: WebviewWindow,
    state: State<'_, AppState>,
    req: RemoveRequest,
) -> Result<DeploymentResult> {
    authorize(window.label())?;
    let app = window.app_handle().clone();
    state
        .deploy_tracked(
            move || sync_native_deploying(&app),
            move |token| deployment::remove(req, token),
        )
        .await
}
#[tauri::command]
pub async fn read_ui_preferences(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<UiPreferences>> {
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
    state.accept_ui(req)?;
    let ui = state.ui.clone();
    tokio::task::spawn_blocking(move || ui.flush(preferences::save))
        .await
        .map_err(|_| worker_error())?
}
#[tauri::command]
pub fn sync_window_frame(window: WebviewWindow, req: WindowFrameRequest) -> Result<()> {
    authorize(window.label())?;
    window::mark_client_frame();
    window::mark_close_handler_ready();
    let result = window::apply_frame(&window, req);
    window::show_when_ready(&window);
    result
}
#[tauri::command]
pub fn sync_tray_state(window: WebviewWindow, req: TrayState) -> Result<()> {
    authorize(window.label())?;
    window::mark_close_handler_ready();
    tray::sync(&window, req)
}
#[tauri::command]
pub fn hide_to_tray(window: WebviewWindow) -> Result<()> {
    authorize(window.label())?;
    tray::hide(&window)
}
#[tauri::command]
pub fn close_window(window: WebviewWindow, state: State<'_, AppState>) -> Result<()> {
    authorize(window.label())?;
    let gate = state.try_begin_close()?;
    window
        .destroy()
        .map_err(|e| CoreError::new("window", e.to_string()))?;
    gate.commit();
    Ok(())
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
