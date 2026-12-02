//! Native windows are projections of the one main-window runtime. The native
//! registry owns caller identity and rendezvous; it never executes UI payloads.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::{HashMap, VecDeque}, sync::Mutex, time::Duration};
use tauri::{Emitter, Manager, State, WebviewWindow};
use tokio::sync::oneshot;

const MAX_PENDING: usize = 64;
const MAX_LEDGER: usize = 256;
const COMMAND_BYTES: usize = 4 * 1024 * 1024;
const REPLY_BYTES: usize = 16 * 1024 * 1024;
const FRAME_BYTES: usize = 16 * 1024 * 1024;
const WAIT: Duration = Duration::from_secs(90);
const STALE: &str = "窗口连接已变化；旧请求不会自动重放。已开始的操作可能仍在执行，请核实结果。";
static CREATION: Mutex<()> = Mutex::new(());

/// This is the full application surface inventory, not a user-selected route.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Hub, Sftp, Monitor, Forward, Check, Paste, Repair, Details, Host, HostSupport,
    TerminalSettings, Replacement, ReloadWorkspace, SshSettings, Help, Auth,
    SftpProperties, SftpConfirm, SftpHistory, SftpTreeRecovery, SftpRecovery,
    SftpEditor, SftpMaintenance, SessionRecovery, SshConfigPreview, AppExit, SftpEditorClose, ShellCommands, TerminalWorkflow, TerminalRecordings, SharedRecovery,
}
impl Kind {
    fn command_bytes(self) -> usize {
        if self == Self::SftpEditor { 16 * 1024 * 1024 } else { COMMAND_BYTES }
    }
    fn pending_limit(self) -> usize {
        if self == Self::SftpEditor { 4 } else { MAX_PENDING }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Hub => "hub", Self::Sftp => "sftp", Self::Monitor => "monitor",
            Self::Forward => "forward", Self::Check => "check", Self::Paste => "paste",
            Self::Repair => "repair", Self::Details => "details", Self::Host => "host",
            Self::HostSupport => "host-support",
            Self::TerminalSettings => "terminal-settings", Self::Replacement => "replacement",
            Self::ReloadWorkspace => "reload-workspace", Self::SshSettings => "ssh-settings",
            Self::Help => "help", Self::Auth => "auth", Self::SftpProperties => "sftp-properties", Self::SftpConfirm => "sftp-confirm",
            Self::SftpHistory => "sftp-history", Self::SftpTreeRecovery => "sftp-tree-recovery",
            Self::SftpRecovery => "sftp-recovery",
            Self::SftpEditor => "sftp-editor", Self::SftpMaintenance => "sftp-maintenance",
            Self::SessionRecovery => "session-recovery",
            Self::SshConfigPreview => "ssh-config-preview", Self::AppExit => "app-exit",
            Self::SftpEditorClose => "sftp-editor-close",
            Self::ShellCommands => "shell-commands", Self::TerminalWorkflow => "terminal-workflow", Self::TerminalRecordings => "terminal-recordings", Self::SharedRecovery => "shared-recovery",
        }
    }
    fn label(self) -> String { format!("app-{}", self.name()) }
    fn from_label(label: &str) -> Option<Self> {
        let name = label.strip_prefix("app-")?;
        serde_json::from_value(Value::String(name.into())).ok()
    }
    fn default_size(self) -> (f64, f64) {
        match self {
            Self::Sftp | Self::Monitor | Self::Forward | Self::SftpEditor | Self::SftpMaintenance => (1200., 820.),
            Self::Hub | Self::Check => (960., 740.),
            Self::Help => (820., 760.),
            Self::TerminalSettings => (960., 740.),
            Self::Host | Self::SshSettings | Self::Details => (760., 740.),
            Self::HostSupport => (560., 460.),
            Self::Auth => (640., 520.),
            Self::SftpProperties => (520., 380.),
            _ => (720., 580.),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    owner_epoch: u64,
    client_epoch: u64,
    window_id: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayedNotice {
    session: Session,
    lease: String,
    revision: u64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Operation { Event, Close }
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Command { operation: Operation, args: Value }
struct Pending {
    session: Session,
    command: Option<Command>,
    claimed: bool,
    reply: oneshot::Sender<Result<Value, String>>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    id: u64,
    request_id: u64,
    client_epoch: u64,
    status: &'static str,
}
struct Client {
    kind: Kind,
    client_epoch: u64,
    ready: bool,
    displayed_lease: Option<String>,
    startup_close_lease: Option<String>,
    desired_lease: Option<String>,
    pending_first_show: Option<String>,
    sequence: u64,
    highest_request: u64,
    pending: HashMap<u64, Pending>,
    outcomes: VecDeque<Outcome>,
    navigation_allowed: bool,
}
impl Client {
    fn new(kind: Kind) -> Self {
        Self { kind, client_epoch: 0, ready: false, displayed_lease: None, startup_close_lease: None, desired_lease: None, pending_first_show: None, sequence: 0, highest_request: 0,
            pending: HashMap::new(), outcomes: VecDeque::new(), navigation_allowed: false }
    }
    fn invalidate(&mut self) {
        self.navigation_allowed = false;
        self.ready = false;
        self.displayed_lease = None;
        self.sequence = 0;
        self.highest_request = 0;
        for (id, pending) in self.pending.drain() {
            if let Some(outcome) = self.outcomes.iter_mut().find(|item| item.id == id) {
                outcome.status = if pending.claimed { "unknown" } else { "revoked" };
            }
            let _ = pending.reply.send(Err(STALE.into()));
        }
    }
    fn record(&mut self, outcome: Outcome) {
        self.outcomes.push_back(outcome);
        while self.outcomes.len() > MAX_LEDGER { self.outcomes.pop_front(); }
    }
    fn acknowledge_view(&mut self, lease: Option<String>) -> Result<(), String> {
        if lease.as_deref().is_some_and(|value| !valid_lease(value)) {
            return Err("窗口视图标识无效。".into());
        }
        // A previous React commit may acknowledge after main prepared a new
        // source. It must not re-enable or relabel the old visible prompt.
        if lease != self.desired_lease { return Ok(()); }
        self.startup_close_lease = None;
        self.displayed_lease = lease;
        self.ready = true;
        Ok(())
    }
    fn acknowledge_displayed_view(&mut self, lease: Option<String>, revision: Option<u64>) -> Result<Option<(String, u64)>, String> {
        if revision.is_some_and(|value| value == 0 || value > 9_007_199_254_740_991) {
            return Err("窗口显示版本无效。".into());
        }
        self.acknowledge_view(lease.clone())?;
        match (lease, revision) {
            (Some(lease), Some(revision)) if self.ready
                && self.desired_lease.as_deref() == Some(lease.as_str())
                && self.displayed_lease.as_deref() == Some(lease.as_str()) => Ok(Some((lease, revision))),
            _ => Ok(None),
        }
    }
    fn close_notice(&self) -> CloseNotice {
        let startup = self.startup_close_lease.as_ref().filter(|lease| self.desired_lease.as_ref() == Some(*lease));
        CloseNotice { kind: self.kind, lease: self.displayed_lease.as_ref().or(startup).cloned() }
    }
    fn desire_view(&mut self, lease: String) -> Result<(), String> {
        if !valid_lease(&lease) { return Err("窗口目标标识无效。".into()); }
        if self.desired_lease.as_ref() != Some(&lease) {
            self.ready = false;
            // The recording library can be dismissed while WebView2 still shows its
            // startup page. Bind that gesture to the first opening only.
            self.startup_close_lease = (self.kind == Kind::TerminalRecordings
                && self.desired_lease.is_none() && self.needs_initial_attach()).then(|| lease.clone());
            if self.pending_first_show.is_some() {
                self.pending_first_show = Some(lease.clone());
            }
        }
        self.desired_lease = Some(lease);
        Ok(())
    }
    fn permits_hide(&self, lease: &str) -> bool {
        self.desired_lease.as_deref() == Some(lease)
    }
    fn needs_initial_attach(&self) -> bool { self.client_epoch == 0 }
    fn preparing_notice(&self, expected: &Session, command: &Command) -> Option<PreparingNotice> {
        let lease = self.desired_lease.as_ref()?;
        if self.ready || command.args.get("lease").and_then(Value::as_str) == Some(lease.as_str()) { return None; }
        Some(PreparingNotice { session: expected.clone(), lease: lease.clone() })
    }
    fn reserve(&mut self, id: u64, request_id: u64, expected: Session, command: Command, reply: oneshot::Sender<Result<Value, String>>) -> Result<(), String> {
        if !self.ready { return Err("请等待窗口完成连接。".into()); }
        if request_id <= self.highest_request {
            return Err("窗口请求编号已使用，操作不会重放；请核实原操作结果。".into());
        }
        if self.pending.len() >= self.kind.pending_limit() { return Err("窗口请求繁忙，请等待当前操作完成。".into()); }
        self.highest_request = request_id;
        self.record(Outcome { id, request_id, client_epoch: expected.client_epoch, status: "pending" });
        self.pending.insert(id, Pending { session: expected, command: Some(command), claimed: false, reply });
        Ok(())
    }
    fn claim(&mut self, owner_epoch: u64, id: u64) -> Option<Claim> {
        let pending = self.pending.get_mut(&id)?;
        if pending.claimed || pending.session.owner_epoch != owner_epoch || pending.session.client_epoch != self.client_epoch { return None; }
        // Response text is handed to main exactly once, and is no longer kept
        // in the pending table while authentication waits for an answer.
        let command = pending.command.take()?;
        pending.claimed = true;
        if let Some(outcome) = self.outcomes.iter_mut().find(|item| item.id == id) { outcome.status = "executing"; }
        Some(Claim { session: pending.session.clone(), command })
    }
}
fn valid_lease(value: &str) -> bool {
    value.len() == 36 && value.bytes().enumerate().all(|(index, byte)| {
        if matches!(index, 8 | 13 | 18 | 23) { byte == b'-' } else { byte.is_ascii_hexdigit() }
    })
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloseNotice { kind: Kind, lease: Option<String> }
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreparingNotice { session: Session, lease: String }
#[derive(Default)]
struct Inner {
    owner_epoch: u64,
    owner_ready: bool,
    shutting_down: bool,
    next_request: u64,
    windows: HashMap<String, Client>,
    picker_owner: Option<(u64, Option<Kind>, String)>,
}
#[derive(Default)]
pub struct Broker(Mutex<Inner>);

fn set_picker_owner(inner: &mut Inner, kind: Option<Kind>, lease: String) -> Result<(), String> {
    if !inner.owner_ready || inner.shutting_down { return Err(STALE.into()); }
    if !valid_lease(&lease) { return Err("选择器操作标识无效。".into()); }
    if let Some(kind) = kind {
        if !inner.windows.contains_key(&kind.label()) { return Err("选择器来源尚未登记。".into()); }
        if let Some((epoch, active_kind, active_lease)) = &inner.picker_owner {
            if *epoch != inner.owner_epoch || *active_kind != Some(kind) || active_lease != &lease {
                return Err("已有文件选择操作正在等待结果，请先完成原操作。".into());
            }
            return Ok(());
        }
        inner.picker_owner = Some((inner.owner_epoch, Some(kind), lease));
    } else if let Some((epoch, _, active_lease)) = &inner.picker_owner {
        if *epoch != inner.owner_epoch || active_lease != &lease {
            return Err("此操作不能清除其他文件选择操作的来源。".into());
        }
        inner.picker_owner = None;
    }
    Ok(())
}

fn picker_owner_label(inner: &Inner) -> Option<String> {
    inner.picker_owner.as_ref()
        .filter(|(epoch, _, _)| *epoch == inner.owner_epoch && inner.owner_ready && !inner.shutting_down)
        .map(|(_, kind, _)| kind.map(|kind| kind.label()).unwrap_or_else(|| "main".into()))
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("此窗口不能管理应用窗口运行时。".into()) }
}
fn active_owner(inner: &Inner, epoch: u64) -> Result<(), String> {
    if inner.owner_ready && !inner.shutting_down && inner.owner_epoch == epoch { Ok(()) }
    else { Err(STALE.into()) }
}
fn current_view_intent(inner: &Inner, epoch: u64, kind: Kind, lease: &str) -> Result<(), String> {
    active_owner(inner,epoch)?;
    if inner.windows.get(&kind.label()).is_some_and(|client|client.permits_hide(lease)) { Ok(()) }
    else { Err(STALE.into()) }
}
fn session(inner: &Inner, client: &Client) -> Session {
    Session { owner_epoch: inner.owner_epoch, client_epoch: client.client_epoch, window_id: client.kind.label() }
}
fn same(a: &Session, b: &Session) -> bool {
    a.owner_epoch == b.owner_epoch && a.client_epoch == b.client_epoch && a.window_id == b.window_id
}
fn client_session<'a>(inner: &'a Inner, expected: &Session) -> Result<&'a Client, String> {
    active_owner(inner, expected.owner_epoch)?;
    let client = inner.windows.get(&expected.window_id).ok_or(STALE)?;
    if !same(&session(inner, client), expected) { return Err(STALE.into()); }
    Ok(client)
}
fn caller_session(inner: &Inner, window: &WebviewWindow, expected: &Session) -> Result<(), String> {
    if Kind::from_label(window.label()).is_none() || expected.window_id != window.label() {
        return Err("此窗口不能访问其他窗口的请求。".into());
    }
    client_session(inner, expected)?;
    Ok(())
}

pub fn reset_owner(app: &tauri::AppHandle) {
    let broker = app.state::<Broker>();
    let mut inner = broker.0.lock().unwrap();
    inner.owner_epoch += 1;
    inner.owner_ready = false;
    inner.picker_owner = None;
    for client in inner.windows.values_mut() {
        client.invalidate();
        client.desired_lease = None;
        client.pending_first_show = None;
        client.outcomes.clear();
    }
    let labels = inner.windows.keys().cloned().collect::<Vec<_>>();
    drop(inner);
    for label in labels {
        let _ = app.emit_to(&label, "native-window-revoked", ());
        // A main reload creates fresh controllers with every view closed.
        // Retain native instances, but never leave an orphaned old modal visible.
        if let Some(window) = app.get_webview_window(&label) { let _ = window.hide(); }
    }
}

/// A page rebuild is not an explicit user close and never cancels a tool job.
pub fn child_reloading(app: &tauri::AppHandle, label: &str) {
    let broker = app.state::<Broker>();
    let mut inner = broker.0.lock().unwrap();
    if let Some(client) = inner.windows.get_mut(label) {
        client.client_epoch += 1;
        client.invalidate();
        let kind = client.kind;
        drop(inner);
        let _ = app.emit_to(label, "native-window-revoked", ());
        let _ = app.emit_to("main", "native-window-client", kind);
    }
}

pub fn request_close(app: &tauri::AppHandle, label: &str) {
    let broker = app.state::<Broker>();
    let notice = {
        let inner = broker.0.lock().unwrap();
        if inner.shutting_down { None } else { inner.windows.get(label).map(Client::close_notice) }
    };
    if let Some(notice) = notice {
        // The captured lease keeps a later source change from retargeting the gesture.
        // Drop the lock before emission to permit reentrant owner IPC.
        let _ = app.emit_to("main", "native-window-close", notice);
    }
}

pub fn shutdown(app: &tauri::AppHandle) {
    let broker = app.state::<Broker>();
    let labels = {
        let mut inner = broker.0.lock().unwrap();
        inner.shutting_down = true;
        inner.owner_ready = false;
        inner.picker_owner = None;
        for client in inner.windows.values_mut() {
            client.invalidate();
            client.desired_lease = None;
            client.pending_first_show = None;
        }
        inner.windows.keys().cloned().collect::<Vec<_>>()
    };
    for label in labels {
        let _ = app.emit_to(&label, "native-window-revoked", ());
        if let Some(window) = app.get_webview_window(&label) { let _ = window.hide(); }
    }
}

#[tauri::command]
pub fn native_windows_owner_register(window: WebviewWindow, state: State<'_, Broker>) -> Result<u64, String> {
    main_only(&window)?;
    let (epoch, labels) = {
        let mut inner = state.0.lock().unwrap();
        if inner.shutting_down { return Err("应用正在退出。".into()); }
        inner.owner_epoch += 1;
        inner.owner_ready = true;
        inner.picker_owner = None;
        for client in inner.windows.values_mut() {
            client.invalidate();
            client.desired_lease = None;
            client.outcomes.clear();
        }
        (inner.owner_epoch, inner.windows.keys().cloned().collect::<Vec<_>>())
    };
    for label in labels {
        let _ = window.app_handle().emit_to(label, "native-window-ready", ());
    }
    Ok(epoch)
}

#[tauri::command]
pub fn native_windows_owner_status(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, kind: Kind) -> Result<Session, String> {
    main_only(&window)?;
    let inner = state.0.lock().unwrap();
    active_owner(&inner, owner_epoch)?;
    let client = inner.windows.get(&kind.label()).ok_or("窗口尚未创建。")?;
    Ok(session(&inner, client))
}

#[tauri::command]
pub fn native_window_attach(window: WebviewWindow, state: State<'_, Broker>) -> Result<Session, String> {
    let kind = Kind::from_label(window.label()).ok_or("此窗口没有应用视图权限。")?;
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready || inner.shutting_down { return Err("主窗口服务正在初始化，请稍后重新连接视图。".into()); }
    let epoch = inner.owner_epoch;
    let client = inner.windows.get_mut(window.label()).ok_or("窗口尚未登记。")?;
    client.invalidate();
    client.client_epoch += 1;
    let result = Session { owner_epoch: epoch, client_epoch: client.client_epoch, window_id: window.label().into() };
    drop(inner);
    let _ = window.app_handle().emit_to("main", "native-window-client", kind);
    Ok(result)
}

#[cfg(windows)]
fn raise_window_on_current_thread(child: &WebviewWindow) {
    #[link(name = "user32")]
    extern "system" {
        fn BringWindowToTop(window: isize) -> i32;
        fn SetForegroundWindow(window: isize) -> i32;
        fn SetWindowPos(window: isize, insert_after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }
    const HWND_TOP: isize = 0;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_SHOWWINDOW: u32 = 0x0040;
    if let Ok(hwnd) = child.hwnd() {
        let raw = hwnd.0 as isize;
        unsafe {
            let _ = SetWindowPos(raw, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
            let _ = BringWindowToTop(raw);
            let _ = SetForegroundWindow(raw);
        }
    }
    let _ = child.set_focus();
}

fn complete_pending_first_show(app: &tauri::AppHandle, owner_epoch: u64, kind: Kind, lease: &str) {
    let label = kind.label();
    let should_show = {
        let state = app.state::<Broker>();
        let mut inner = state.0.lock().unwrap();
        if active_owner(&inner, owner_epoch).is_ok()
            && inner.windows.get(&label).is_some_and(|client| {
                client.permits_hide(lease) && client.pending_first_show.as_deref() == Some(lease)
            })
        {
            inner.windows.get_mut(&label).unwrap().pending_first_show = None;
            true
        } else {
            false
        }
    };
    if !should_show {
        return;
    }
    let app_clone = app.clone();
    let lease_owned = lease.to_string();
    let _ = app.run_on_main_thread(move || {
        let still_valid = {
            let state = app_clone.state::<Broker>();
            let inner = state.0.lock().unwrap();
            current_view_intent(&inner, owner_epoch, kind, &lease_owned).is_ok()
        };
        if !still_valid {
            return;
        }
        if let Some(child) = app_clone.get_webview_window(&label) {
            let _ = crate::startup::apply_caption_palette(&child, crate::startup::cached_caption_palette());
            let _ = child.unminimize();
            let _ = show_with_visibility_readback(
                || child.is_visible().map_err(|error| error.to_string()),
                || child.hide().map_err(|error| error.to_string()),
                || child.show().map_err(|error| error.to_string()),
            );
            #[cfg(windows)]
            raise_window_on_current_thread(&child);
            #[cfg(not(windows))]
            let _ = child.set_focus();
        }
    });
}

#[tauri::command]
pub fn native_window_client_ready(window: WebviewWindow, state: State<'_, Broker>, expected: Session, lease: Option<String>, revision: Option<u64>) -> Result<(), String> {
    let (displayed, kind) = {
        let mut inner = state.0.lock().unwrap();
        caller_session(&inner, &window, &expected)?;
        let client = inner.windows.get_mut(window.label()).unwrap();
        let kind = client.kind;
        let displayed = client.acknowledge_displayed_view(lease, revision)?;
        (displayed, kind)
    };
    if let Some((lease, revision)) = displayed {
        complete_pending_first_show(window.app_handle(), expected.owner_epoch, kind, &lease);
        // Only this caller-checked backend path grants publication credit.
        // Child capabilities cannot emit an event into the main WebView.
        window.app_handle().emit_to("main", "native-window-displayed", DisplayedNotice { session: expected, lease, revision })
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RequestNotice { window_id: String, id: u64 }
#[tauri::command]
pub async fn native_window_request(window: WebviewWindow, state: State<'_, Broker>, expected: Session, request_id: u64, command: Command) -> Result<Value, String> {
    if request_id == 0 || request_id > 9_007_199_254_740_991 {
        return Err("窗口请求编号无效。".into());
    }
    let command_bytes = Kind::from_label(window.label()).map(Kind::command_bytes).unwrap_or(COMMAND_BYTES);
    if serde_json::to_vec(&command).map_err(|e|e.to_string())?.len() > command_bytes {
        return Err("窗口请求过大，请缩小选择范围。".into());
    }
    let (sender, receiver) = oneshot::channel();
    let id = {
        let mut inner = state.0.lock().unwrap();
        caller_session(&inner, &window, &expected)?;
        if let Some(preparing) = inner.windows.get(window.label()).unwrap().preparing_notice(&expected,&command) {
            // This old-view request has not been reserved or claimed. Preserve
            // the attached session so the queued preparation/view can arrive;
            // the client must reject this gesture rather than replaying it.
            return Ok(serde_json::json!({"ok":false,"error":"窗口内容正在更新，本次操作未受理；请核对最新内容后重新操作。","preparing":preparing}));
        }
        inner.next_request += 1;
        let id = inner.next_request;
        let client = inner.windows.get_mut(window.label()).unwrap();
        client.reserve(id,request_id,expected.clone(),command,sender)?;
        id
    };
    if let Err(error) = window.app_handle().emit_to("main", "native-window-request", RequestNotice { window_id: window.label().into(), id }) {
        let mut inner = state.0.lock().unwrap();
        if let Some(client) = inner.windows.get_mut(window.label()) {
            client.pending.remove(&id);
            if let Some(outcome) = client.outcomes.iter_mut().find(|item| item.id == id) { outcome.status = "failed"; }
        }
        return Err(error.to_string());
    }
    match tokio::time::timeout(WAIT, receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(STALE.into()),
        Err(_) => {
            let mut inner = state.0.lock().unwrap();
            if let Some(client) = inner.windows.get_mut(window.label()) {
                if let Some(pending) = client.pending.remove(&id) {
                    if let Some(outcome) = client.outcomes.iter_mut().find(|item| item.id == id) {
                        outcome.status = if pending.claimed { "unknown" } else { "expired" };
                    }
                }
            }
            Err("等待窗口操作结果已超时；已接受的操作可能仍在执行，请核实结果，勿重复提交。".into())
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim { session: Session, command: Command }
#[tauri::command]
pub fn native_windows_owner_claim(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, window_id: String, id: u64) -> Result<Option<Claim>, String> {
    main_only(&window)?;
    let mut inner = state.0.lock().unwrap();
    active_owner(&inner, owner_epoch)?;
    let Some(client) = inner.windows.get_mut(&window_id) else { return Ok(None); };
    Ok(client.claim(owner_epoch,id))
}

#[tauri::command]
pub fn native_windows_owner_respond(window: WebviewWindow, state: State<'_, Broker>, expected: Session, id: u64, value: Option<Value>, error: Option<Value>) -> Result<(), String> {
    main_only(&window)?;
    let mut inner = state.0.lock().unwrap();
    active_owner(&inner, expected.owner_epoch)?;
    let Some(client) = inner.windows.get_mut(&expected.window_id) else { return Ok(()); };
    // A late response may update the non-sensitive result ledger after a child
    // refresh. It can never be delivered into that child's new session.
    let Some(outcome) = client.outcomes.iter_mut().find(|item| item.id == id && item.client_epoch == expected.client_epoch) else { return Ok(()); };
    if !matches!(outcome.status, "executing" | "unknown") { return Ok(()); }
    let response = if let Some(error) = error {
        if serde_json::to_vec(&error).map_err(|e|e.to_string())?.len() > REPLY_BYTES { Err("窗口错误响应过大。".into()) }
        else { Ok(serde_json::json!({"ok":false,"error":error})) }
    } else {
        let value = value.unwrap_or(Value::Null);
        if serde_json::to_vec(&value).map_err(|e|e.to_string())?.len() > REPLY_BYTES { Err("窗口响应超过传输上限，请缩小读取范围。".into()) }
        else { Ok(serde_json::json!({"ok":true,"value":value})) }
    };
    outcome.status = if response.as_ref().is_ok_and(|reply| reply.get("ok") == Some(&Value::Bool(true))) { "completed" } else { "failed" };
    if let Some(pending) = client.pending.remove(&id) {
        if pending.claimed && same(&pending.session, &expected) { let _ = pending.reply.send(response); }
    }
    Ok(())
}

#[tauri::command]
pub fn native_window_status(window: WebviewWindow, state: State<'_, Broker>, expected: Session, request_id: u64, client_epoch: Option<u64>) -> Result<Value, String> {
    let inner = state.0.lock().unwrap();
    caller_session(&inner, &window, &expected)?;
    let client = inner.windows.get(window.label()).unwrap();
    let epoch = client_epoch.unwrap_or(expected.client_epoch);
    Ok(client.outcomes.iter().find(|item| item.request_id == request_id && item.client_epoch == epoch)
        .map(|item| serde_json::json!({"requestId":item.request_id,"clientEpoch":item.client_epoch,"status":item.status}))
        .unwrap_or_else(|| serde_json::json!({"requestId":request_id,"clientEpoch":epoch,"status":"unavailable"})))
}

#[tauri::command]
pub fn native_windows_owner_publish(window: WebviewWindow, state: State<'_, Broker>, expected: Session, frame: Value) -> Result<(), String> {
    main_only(&window)?;
    if serde_json::to_vec(&frame).map_err(|e|e.to_string())?.len() > FRAME_BYTES { return Err("窗口更新超过传输上限。".into()); }
    let sequence = {
        let mut inner = state.0.lock().unwrap();
        client_session(&inner, &expected)?;
        let client = inner.windows.get_mut(&expected.window_id).unwrap();
        client.sequence += 1;
        client.sequence
    };
    // A refresh after this snapshot was taken makes its session stale; clients
    // reject that packet without keeping a broker lock across WebView eval.
    window.app_handle().emit_to(&expected.window_id, "native-window-snapshot", serde_json::json!({"session":expected,"sequence":sequence,"frame":frame})).map_err(|e|e.to_string())
}

#[tauri::command]
pub fn native_window_prepare_reload(window: WebviewWindow, state: State<'_, Broker>, expected: Session, lease: String) -> Result<(), String> {
    let mut inner = state.0.lock().unwrap();
    caller_session(&inner, &window, &expected)?;
    let client = inner.windows.get_mut(window.label()).ok_or(STALE)?;
    if client.kind != Kind::SftpEditor || client.desired_lease.as_deref() != Some(&lease) { return Err(STALE.into()); }
    client.navigation_allowed = true;
    Ok(())
}

fn allow_editor_navigation(app: &tauri::AppHandle, label: &str) -> bool {
    let broker = app.state::<Broker>();
    let mut inner = broker.0.lock().unwrap();
    if !inner.owner_ready { return true; }
    let Some(client) = inner.windows.get_mut(label) else { return true; };
    if client.kind != Kind::SftpEditor || client.client_epoch == 0 || client.desired_lease.is_none() { return true; }
    if std::mem::take(&mut client.navigation_allowed) { return true; }
    let notice = serde_json::json!({"session":session(&inner,inner.windows.get(label).unwrap()),"lease":inner.windows.get(label).unwrap().desired_lease});
    drop(inner);
    let _ = app.emit_to(label,"native-window-reload-intent",notice);
    false
}

#[tauri::command]
pub fn native_window_flush_ack(window: WebviewWindow, state: State<'_, Broker>, expected: Session, nonce: String, lease: String, error: Option<String>) -> Result<(), String> {
    let inner = state.0.lock().unwrap();
    caller_session(&inner, &window, &expected)?;
    let client = client_session(&inner, &expected)?;
    if client.kind != Kind::SftpEditor || client.desired_lease.as_deref() != Some(&lease)
        || !valid_lease(&nonce) || error.as_ref().is_some_and(|message| message.len() > 8192) {
        return Err("编辑窗口输入确认已失效。".into());
    }
    drop(inner);
    window.app_handle().emit_to("main", "native-window-flushed", serde_json::json!({"session":expected,"nonce":nonce,"lease":lease,"error":error})).map_err(|error|error.to_string())
}

#[tauri::command]
pub fn native_window_close(window: WebviewWindow, state: State<'_, Broker>) -> Result<(), String> {
    let inner = state.0.lock().unwrap();
    if Kind::from_label(window.label()).is_none() || !inner.windows.contains_key(window.label()) { return Err("此窗口没有关闭权限。".into()); }
    drop(inner);
    request_close(window.app_handle(), window.label());
    Ok(())
}

#[tauri::command]
pub async fn native_windows_hide(window: WebviewWindow, owner_epoch: u64, kind: Kind, lease: String) -> Result<(), String> {
    main_only(&window)?;
    if !valid_lease(&lease) { return Err("窗口目标标识无效。".into()); }
    // Show and compare-and-hide share one visibility critical section. Doing
    // this in an async command keeps a contended creation lock off the UI thread.
    let _creation = CREATION.lock().map_err(|_| "窗口创建状态不可用。")?;
    #[cfg(windows)]
    {
        // Wry queues hide() from a worker. Complete both the foreground handoff
        // and the actual hide on the window thread before a new show can start.
        let (done, reply) = std::sync::mpsc::sync_channel(1);
        let app = window.app_handle().clone();
        app.run_on_main_thread(move || {
            let _ = done.send(hide_current_window(&window, owner_epoch, kind, &lease));
        }).map_err(|e|e.to_string())?;
        reply.recv().map_err(|_| "窗口关闭操作已中断。")?
    }
    #[cfg(not(windows))]
    { hide_current_window(&window, owner_epoch, kind, &lease) }
}

fn hide_current_window(window: &WebviewWindow, owner_epoch: u64, kind: Kind, lease: &str) -> Result<(), String> {
    {
        let state = window.state::<Broker>();
        let mut inner = state.0.lock().unwrap();
        active_owner(&inner,owner_epoch)?;
        let Some(client) = inner.windows.get_mut(&kind.label()) else { return Ok(()); };
        if !client.permits_hide(lease) { return Ok(()); }
        client.pending_first_show = None;
    }
    if let Some(child) = window.app_handle().get_webview_window(&kind.label()) {
        #[cfg(windows)]
        hide_with_foreground_return(&child, window)?;
        #[cfg(not(windows))]
        child.hide().map_err(|e|e.to_string())?;
    }
    // Hiding keeps the view lease and draft. It is main's close policy that
    // cancels the relevant unsubmitted operation, not a transport disconnect.
    Ok(())
}

#[cfg(any(windows, test))]
struct ForegroundReturn {
    child: isize,
    target: isize,
    last_input: Option<u32>,
}

#[cfg(any(windows, test))]
impl ForegroundReturn {
    fn from_active_child(child: isize, target: isize, foreground: isize, last_input: Option<u32>) -> Option<Self> {
        (foreground == child && target != child).then_some(Self { child, target, last_input })
    }

    fn should_restore(&self, foreground: isize, in_app: bool, last_input: Option<u32>) -> bool {
        foreground != self.target && (foreground == self.child || !in_app)
            && self.last_input.is_some() && self.last_input == last_input
    }
}

#[cfg(windows)]
fn hide_with_foreground_return(child: &WebviewWindow, main: &WebviewWindow) -> Result<(), String> {
    #[repr(C)]
    struct LastInputInfo { size: u32, tick: u32 }
    #[link(name = "user32")]
    extern "system" {
        fn GetForegroundWindow() -> isize;
        fn GetWindow(window: isize, command: u32) -> isize;
        fn GetWindowThreadProcessId(window: isize, process_id: *mut u32) -> u32;
        fn GetLastInputInfo(info: *mut LastInputInfo) -> i32;
        fn IsWindowVisible(window: isize) -> i32;
        fn IsWindowEnabled(window: isize) -> i32;
        fn IsIconic(window: isize) -> i32;
        fn SetActiveWindow(window: isize) -> isize;
        fn SetForegroundWindow(window: isize) -> i32;
    }
    let in_app = |window: isize| {
        let mut pid = 0;
        unsafe { window != 0 && GetWindowThreadProcessId(window, &mut pid) != 0 && pid == std::process::id() }
    };
    let available = |window: isize| unsafe {
        in_app(window) && IsWindowVisible(window) != 0 && IsWindowEnabled(window) != 0 && IsIconic(window) == 0
    };
    let last_input = || {
        let mut info = LastInputInfo { size: std::mem::size_of::<LastInputInfo>() as u32, tick: 0 };
        (unsafe { GetLastInputInfo(&mut info) } != 0).then_some(info.tick)
    };
    let handoff = child.hwnd().ok().and_then(|hwnd| unsafe {
        let child = hwnd.0 as isize;
        if GetForegroundWindow() != child { return None; }
        const GW_OWNER: u32 = 4;
        let owner = GetWindow(child, GW_OWNER);
        let target = if owner == 0 { main.hwnd().ok()?.0 as isize } else { owner };
        let last_input = last_input();
        if !available(target) { return None; }
        let handoff = ForegroundReturn::from_active_child(child, target, GetForegroundWindow(), last_input)?;
        SetActiveWindow(target);
        if GetForegroundWindow() == child { SetForegroundWindow(target); }
        Some(handoff)
    });
    child.hide().map_err(|e|e.to_string())?;
    if let Some(handoff) = handoff {
        // SW_HIDE can select another application. Only correct this immediate
        // transition when no new input or activation of a sibling intervened.
        unsafe {
            let foreground = GetForegroundWindow();
            if available(handoff.target) && handoff.should_restore(foreground, in_app(foreground), last_input())
                && GetForegroundWindow() == foreground {
                SetForegroundWindow(handoff.target);
            }
        }
    }
    Ok(())
}

#[cfg(windows)]
fn set_owner(child: &WebviewWindow, owner: Option<&WebviewWindow>, owner_epoch: u64) -> Result<(), String> {
    #[link(name = "user32")]
    extern "system" {
        fn SetWindowLongPtrW(window: isize, index: i32, value: isize) -> isize;
        fn GetWindow(window: isize, command: u32) -> isize;
        fn IsWindow(window: isize) -> i32;
        fn GetWindowThreadProcessId(window: isize, process_id: *mut u32) -> u32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn SetLastError(error: u32);
        fn GetLastError() -> u32;
        fn GetCurrentThreadId() -> u32;
        fn GetCurrentProcessId() -> u32;
    }
    let hwnd = child.hwnd().map_err(|e|e.to_string())?.0 as isize;
    let owner_hwnd = owner.map(|window| window.hwnd().map(|value|value.0 as isize)).transpose().map_err(|e|e.to_string())?.unwrap_or(0);
    // GWLP_HWNDPARENT changes the owner of a top-level window. We never set
    // WS_CHILD or use parent_raw, so no parent client-area clipping is possible.
    unsafe {
        let mut child_pid = 0;
        let child_thread = GetWindowThreadProcessId(hwnd,&mut child_pid);
        let mut owner_pid = 0;
        let owner_thread = if owner_hwnd == 0 { 0 } else { GetWindowThreadProcessId(owner_hwnd,&mut owner_pid) };
        let app_pid = GetCurrentProcessId();
        let caller_thread = GetCurrentThreadId();
        let child_valid = IsWindow(hwnd) != 0 && child_pid == app_pid;
        let before = if child_valid { GetWindow(hwnd,4) } else { 0 };
        let diagnostic = |stage: &str, after: isize, returned: isize, error: u32, valid: bool| {
            if std::env::var("SUTERM_NATIVE_WINDOW_TRACE").ok().as_deref() == Some("1") {
                use std::io::Write;
                // These are native identities and constant status names only;
                // never include titles, paths, snapshots or response text.
                let _ = writeln!(std::io::stderr(), "native-window-owner {}", serde_json::json!({
                    "kind":child.label(),"ownerEpoch":owner_epoch,"stage":stage,
                    "childHwnd":hwnd,"childPid":child_pid,"childTid":child_thread,
                    "appPid":app_pid,"callerTid":caller_thread,"ownerHwnd":owner_hwnd,
                    "ownerPid":owner_pid,"ownerTid":owner_thread,"before":before,
                    "after":after,"returnedPrevious":returned,"lastError":error,"isWindow":valid
                }));
            }
        };
        if !child_valid {
            diagnostic("invalid-child",before,0,1400,false);
            return Err("独立窗口句柄已失效，请重新打开。".into());
        }
        if owner_hwnd != 0 && (IsWindow(owner_hwnd) == 0 || owner_pid != app_pid) {
            diagnostic("invalid-owner",before,0,1400,true);
            return Err("来源窗口已失效，请重新打开。".into());
        }
        if before == owner_hwnd {
            let valid = IsWindow(hwnd) != 0;
            diagnostic("unchanged",before,before,0,valid);
            return verify_owner_readback(valid,before,owner_hwnd,0);
        }
        SetLastError(0);
        let previous = SetWindowLongPtrW(hwnd, -8, owner_hwnd);
        let error = GetLastError();
        let after = GetWindow(hwnd,4);
        let valid = IsWindow(hwnd) != 0;
        diagnostic("set-owner",after,previous,error,valid);
        // Detaching an owner can leave ERROR_INVALID_WINDOW_HANDLE even when
        // GW_OWNER already reads back as zero on a valid HWND. Verify state;
        // neither the old-owner return value nor last-error alone proves failure.
        verify_owner_readback(valid,after,owner_hwnd,error)
    }
}
#[cfg(not(windows))]
fn set_owner(_child: &WebviewWindow, _owner: Option<&WebviewWindow>, _owner_epoch: u64) -> Result<(), String> { Ok(()) }

#[cfg(any(windows,test))]
fn verify_owner_readback(valid: bool, actual: isize, expected: isize, error: u32) -> Result<(), String> {
    if !valid { return Err("独立窗口句柄已失效，请重新打开。".into()); }
    if actual == expected { return Ok(()); }
    if error != 0 { Err(format!("无法设置窗口来源：Windows 错误 {error}。")) }
    else { Err("窗口来源设置未生效，请重新打开。".into()) }
}

fn visible_rect(position: (i32, i32), size: (u32, u32), work: (i32, i32, u32, u32)) -> bool {
    let (x,y) = (i64::from(position.0), i64::from(position.1));
    let (wx,wy) = (i64::from(work.0), i64::from(work.1));
    let overlap_x = (x+i64::from(size.0)).min(wx+i64::from(work.2)) - x.max(wx);
    // A reachable title bar, rather than a sliver of the bottom edge.
    let overlap_y = (y+40).min(wy+i64::from(work.3)) - y.max(wy);
    overlap_x >= 80 && overlap_y >= 24
}

fn centered_position(owner: (i32, i32, u32, u32), size: (u32, u32), work: (i32, i32, u32, u32)) -> (i32, i32) {
    let axis = |origin: i32, extent: u32, child: u32, work_origin: i32, work_extent: u32| {
        let center = i64::from(origin) + (i64::from(extent) - i64::from(child)) / 2;
        let start = i64::from(work_origin);
        let end = start + i64::from(work_extent.saturating_sub(child));
        center.clamp(start, end).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    };
    (axis(owner.0, owner.2, size.0, work.0, work.2), axis(owner.1, owner.3, size.1, work.1, work.3))
}

fn fit_to_work_area(window: &WebviewWindow, monitor: &tauri::Monitor) -> Result<(), String> {
    let area = monitor.work_area();
    let max_w = area.size.width.saturating_sub(24).max(240);
    let max_h = area.size.height.saturating_sub(24).max(180);
    let size = window.outer_size().map_err(|e|e.to_string())?;
    let inner = window.inner_size().map_err(|e|e.to_string())?;
    let chrome_w = size.width.saturating_sub(inner.width);
    let chrome_h = size.height.saturating_sub(inner.height);
    window.set_min_size(Some(tauri::PhysicalSize::new(
        ((320. * monitor.scale_factor()) as u32).min(max_w.saturating_sub(chrome_w)),
        ((220. * monitor.scale_factor()) as u32).min(max_h.saturating_sub(chrome_h)),
    ))).map_err(|e|e.to_string())?;
    // Accommodate a smaller replacement monitor and different DPI without
    // repeatedly resetting a user's normal window dimensions or position.
    if size.width > max_w || size.height > max_h {
        window.set_size(tauri::PhysicalSize::new(size.width.min(max_w).saturating_sub(chrome_w),size.height.min(max_h).saturating_sub(chrome_h))).map_err(|e|e.to_string())?;
    }
    Ok(())
}

fn center_on_owner(window: &WebviewWindow, owner: &WebviewWindow) -> Result<(), String> {
    let origin = owner.outer_position().map_err(|e|e.to_string())?;
    let owner_size = owner.outer_size().map_err(|e|e.to_string())?;
    let monitor = owner.current_monitor().map_err(|e|e.to_string())?
        .or(owner.primary_monitor().map_err(|e|e.to_string())?);
    let Some(monitor) = monitor else { return ensure_reachable(window); };
    let area = monitor.work_area();
    let work = (area.position.x, area.position.y, area.size.width, area.size.height);
    let owner_rect = (origin.x, origin.y, owner_size.width, owner_size.height);
    let place = |size: tauri::PhysicalSize<u32>| {
        let (x, y) = centered_position(owner_rect, (size.width, size.height), work);
        window.set_position(tauri::PhysicalPosition::new(x, y)).map_err(|e|e.to_string())
    };
    // Move the hidden window onto its source monitor first. Windows can change
    // its DPI and frame dimensions during this move, so fit and center using
    // the actual outer size read back afterward, never the requested inner size.
    place(window.outer_size().map_err(|e|e.to_string())?)?;
    fit_to_work_area(window, &monitor)?;
    place(window.outer_size().map_err(|e|e.to_string())?)
}

fn ensure_reachable(window: &WebviewWindow) -> Result<(), String> {
    let monitors = window.available_monitors().map_err(|e|e.to_string())?;
    let pos = window.outer_position().map_err(|e|e.to_string())?;
    let size = window.outer_size().map_err(|e|e.to_string())?;
    let reachable = monitors.iter().any(|monitor| {
        let area = monitor.work_area();
        visible_rect((pos.x,pos.y),(size.width,size.height),(area.position.x,area.position.y,area.size.width,area.size.height))
    });
    let monitor = window.current_monitor().map_err(|e|e.to_string())?
        .or(window.primary_monitor().map_err(|e|e.to_string())?);
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        fit_to_work_area(window, &monitor)?;
        if !reachable {
            window.set_position(tauri::PhysicalPosition::new(area.position.x+12,area.position.y+12)).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

fn flush_pending_owner_show(app: &tauri::AppHandle, owner: &WebviewWindow) -> bool {
    let pending = {
        let state = app.state::<Broker>();
        let inner = state.0.lock().unwrap();
        inner.windows.get(owner.label()).and_then(|c| {
            c.pending_first_show.as_ref().map(|lease| (inner.owner_epoch, c.kind, lease.clone()))
        })
    };
    if let Some((epoch, kind, lease)) = pending {
        let (done, rx) = std::sync::mpsc::sync_channel(1);
        let app_clone = app.clone();
        complete_pending_first_show(&app_clone, epoch, kind, &lease);
        let _ = app.run_on_main_thread(move || { let _ = done.send(()); });
        let _ = rx.recv_timeout(Duration::from_millis(250));
    }
    owner.is_visible().unwrap_or(false)
}

fn resolve_owner(window: &WebviewWindow, kind: Kind, owner_kind: Option<&str>) -> Result<Option<WebviewWindow>, String> {
    let app = window.app_handle();
    if kind == Kind::HostSupport {
        return app.get_webview_window(&Kind::Host.label()).filter(|owner| flush_pending_owner_show(app, owner))
            .map(Some).ok_or_else(|| "主机编辑窗口未就绪，请重新打开。".into());
    }
    match owner_kind {
        Some("main") => Ok(Some(window.clone())),
        Some(name) => {
            let owner_kind: Kind = serde_json::from_value(Value::String(name.into())).map_err(|_|"窗口来源无效。")?;
            if owner_kind == kind { return Err("窗口不能归属于自身。".into()); }
            Ok(app.get_webview_window(&owner_kind.label())
                .filter(|owner| flush_pending_owner_show(app, owner) && !owner.is_minimized().unwrap_or(true)).or_else(||Some(window.clone())))
        }
        None => Ok(None),
    }
}

/// Metadata follows main's desired source independently of native activation.
/// Background directory/progress updates must never restore or focus a window.
#[tauri::command]
pub async fn native_windows_update(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, kind: Kind, lease: String, title: String, owner_kind: Option<String>) -> Result<(), String> {
    main_only(&window)?;
    if !valid_lease(&lease) { return Err("窗口目标标识无效。".into()); }
    if title.len() > 1024 || title.contains('\0') { return Err("窗口标题无效。".into()); }
    let _creation = CREATION.lock().map_err(|_| "窗口创建状态不可用。")?;
    {
        let inner = state.0.lock().unwrap();
        active_owner(&inner,owner_epoch)?;
    }
    let owner = resolve_owner(&window,kind,owner_kind.as_deref())?;
    let child = window.app_handle().get_webview_window(&kind.label()).ok_or("窗口尚未创建。")?;
    let preparing = {
        let mut inner = state.0.lock().unwrap();
        active_owner(&inner,owner_epoch)?;
        let client = inner.windows.get_mut(&kind.label()).ok_or("窗口尚未登记。")?;
        client.desire_view(lease.clone())?;
        PreparingNotice { session: session(&inner,inner.windows.get(&kind.label()).unwrap()), lease }
    };
    child.emit("native-window-preparing",preparing).map_err(|error|error.to_string())?;
    set_owner(&child,owner.as_ref(),owner_epoch)?;
    child.set_title(&title).map_err(|error|error.to_string())?;
    Ok(())
}

fn show_with_visibility_readback(
    mut is_visible: impl FnMut() -> Result<bool,String>,
    mut hide: impl FnMut() -> Result<(),String>,
    mut show: impl FnMut() -> Result<(),String>,
) -> Result<(),String> {
    // Windows hides owned popups when their owner is minimized, without
    // updating Tao's cached VISIBLE flag. Reset that cache only on explicit
    // activation; otherwise show() may see no flag change and do nothing.
    if !is_visible()? { hide()?; }
    show()?;
    if is_visible()? { Ok(()) } else { Err("窗口未能显示，请重新找回窗口。".into()) }
}

#[tauri::command]
pub async fn native_windows_show(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, kind: Kind, lease: String, opening: String, title: String, owner_kind: Option<String>, width: Option<f64>, height: Option<f64>) -> Result<String, String> {
    main_only(&window)?;
    if !valid_lease(&lease) || !valid_lease(&opening) { return Err("窗口目标标识无效。".into()); }
    if title.len() > 1024 || title.contains('\0') { return Err("窗口标题无效。".into()); }
    let app = window.app_handle().clone();
    let _creation = CREATION.lock().map_err(|_| "窗口创建状态不可用。")?;
    let label = kind.label();
    {
        let mut inner = state.0.lock().unwrap();
        active_owner(&inner,owner_epoch)?;
        inner.windows.entry(label.clone()).or_insert_with(||Client::new(kind)).desire_view(lease.clone())?;
    }
    let owner = resolve_owner(&window,kind,owner_kind.as_deref())?;
    let reference = owner.as_ref().unwrap_or(&window);
    if kind == Kind::HostSupport && reference.is_minimized().map_err(|error| error.to_string())? {
        reference.unminimize().map_err(|error| error.to_string())?;
    }
    let (child, created) = if let Some(child) = app.get_webview_window(&label) { (child, false) } else {
        let (default_w,default_h) = kind.default_size();
        let valid = |value: Option<f64>, fallback: f64| value.filter(|value|value.is_finite()).unwrap_or(fallback).clamp(320.,2000.);
        let mut w = valid(width,default_w);
        let mut h = valid(height,default_h);
        if let Some(monitor) = reference.current_monitor().map_err(|e|e.to_string())? {
            w = w.min((f64::from(monitor.work_area().size.width)-32.)/monitor.scale_factor());
            h = h.min((f64::from(monitor.work_area().size.height)-64.)/monitor.scale_factor());
        }
        let navigation_app = app.clone();
        let navigation_label = label.clone();
        let palette = crate::startup::cached_caption_palette();
        let mut builder = tauri::WebviewWindowBuilder::new(&app, &label, tauri::WebviewUrl::App(format!("index.html?appWindow={}",kind.name()).into()))
            .background_color(crate::startup::cached_webview_bg_color())
            .general_autofill_enabled(false)
            .on_navigation(move |_| allow_editor_navigation(&navigation_app,&navigation_label))
            .title(&title).inner_size(w.max(240.),h.max(180.)).min_inner_size(320.,220.)
            .decorations(true).resizable(true).visible(false);
        #[cfg(windows)]
        {
            builder = builder.additional_browser_args(crate::startup::WEBVIEW_ADDITIONAL_BROWSER_ARGS);
        }
        if let Some(theme) = palette.theme {
            builder = builder.theme(Some(theme));
        }
        // An async command avoids the Windows WebView creation deadlock.
        let child = builder.build().map_err(|e|e.to_string())?;
        let _ = crate::startup::apply_caption_palette(&child, palette);
        #[cfg(windows)]
        crate::context_menu::install(&child);
        (child, true)
    };
    let preparing = {
        let inner = state.0.lock().unwrap();
        current_view_intent(&inner,owner_epoch,kind,&lease)
            .map(|_|PreparingNotice { session:session(&inner,inner.windows.get(&label).unwrap()),lease:lease.clone() })
    };
    let preparing = match preparing { Ok(preparing) => preparing, Err(_) => { let _ = child.hide(); return Err(STALE.into()); } };
    if !created {
        // Visibility/focus may synchronously restore WebView2's previous DOM
        // editor. Wait for the retained document to park it before show or
        // unminimize; emitting an asynchronous bridge event is insufficient.
        let opening_json = serde_json::to_string(&opening).map_err(|e|e.to_string())?;
        let script = format!(r#"(() => {{
          const opening = {opening_json};
          const panel = document.querySelector('.native-window-surface');
          if (panel && panel.dataset.nativeOpening !== opening) {{
            document.documentElement.dataset.nativeOpening = opening;
            panel.inert = true;
            if (panel.contains(document.activeElement)) document.activeElement.blur();
          }}
          return true;
        }})()"#);
        let (done, reply) = std::sync::mpsc::sync_channel(1);
        child.eval_with_callback(script, move |value| { let _ = done.send(value); }).map_err(|e|e.to_string())?;
        if reply.recv_timeout(Duration::from_secs(5)).as_deref() != Ok("true") {
            return Err("窗口焦点尚未准备完成，请重试打开窗口。".into());
        }
    }
    // Emission cannot hold Broker: a WebView may synchronously attach or ack.
    // The child freezes its old content before this window becomes visible.
    child.emit("native-window-preparing",preparing).map_err(|error|error.to_string())?;
    set_owner(&child,owner.as_ref(),owner_epoch)?;
    child.set_title(&title).map_err(|e|e.to_string())?;
    let _ = crate::startup::apply_caption_palette(&child, crate::startup::cached_caption_palette());
    if created {
        center_on_owner(&child, reference)?;
        {
            let mut inner = state.0.lock().unwrap();
            if current_view_intent(&inner, owner_epoch, kind, &lease).is_err() {
                let _ = child.hide();
                return Err(STALE.into());
            }
            if let Some(client) = inner.windows.get_mut(&label) {
                client.pending_first_show = Some(lease.clone());
            }
        }
        let fallback_app = app.clone();
        let fallback_lease = lease.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(350)).await;
            complete_pending_first_show(&fallback_app, owner_epoch, kind, &fallback_lease);
        });
    } else {
        child.unminimize().map_err(|e|e.to_string())?;
        ensure_reachable(&child)?;
        show_with_visibility_readback(
            ||child.is_visible().map_err(|error|error.to_string()),
            ||child.hide().map_err(|error|error.to_string()),
            ||child.show().map_err(|error|error.to_string()),
        )?;
        let current = {
            let inner = state.0.lock().unwrap();
            current_view_intent(&inner,owner_epoch,kind,&lease)
        };
        if current.is_err() { let _ = child.hide(); return Err(STALE.into()); }
        child.set_focus().map_err(|e|e.to_string())?;
        #[cfg(windows)]
        {
            let child_for_raise = child.clone();
            let _ = app.run_on_main_thread(move || raise_window_on_current_thread(&child_for_raise));
        }
    }
    let needs_attach = {
        let inner = state.0.lock().unwrap();
        current_view_intent(&inner,owner_epoch,kind,&lease).map(|_|inner.windows.get(&label).is_some_and(Client::needs_initial_attach))
    };
    let needs_attach = match needs_attach { Ok(needs_attach) => needs_attach, Err(_) => { let _ = child.hide(); return Err(STALE.into()); } };
    // Preparing another lease keeps the attached client's epoch and in-flight
    // results. Only a window with no client yet needs this initial wake-up.
    if needs_attach { let _ = app.emit_to(&label, "native-window-ready", ()); }
    Ok(label)
}

/// A main-owned operation lease stays in place for the complete picker promise.
/// A second operation cannot overwrite it or clear another operation's owner.
#[tauri::command]
pub fn native_windows_picker_owner(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, kind: Option<Kind>, lease: String, main: Option<bool>) -> Result<(), String> {
    main_only(&window)?;
    let mut inner = state.0.lock().unwrap();
    active_owner(&inner,owner_epoch)?;
    if main == Some(true) {
        if !valid_lease(&lease) { return Err("选择器操作标识无效".into()); }
        if let Some((epoch, active_kind, active_lease)) = &inner.picker_owner {
            if *epoch != inner.owner_epoch || active_kind.is_some() || active_lease != &lease { return Err("已有文件选择操作正在等待结果，请先完成原操作。".into()); }
        } else { inner.picker_owner = Some((owner_epoch, None, lease)); }
        return Ok(());
    }
    set_picker_owner(&mut inner,kind,lease)
}

pub fn file_dialog(app: &tauri::AppHandle) -> rfd::FileDialog {
    let owner = app.try_state::<Broker>().and_then(|broker| {
        let inner = broker.0.lock().unwrap();
        picker_owner_label(&inner)
    });
    let parent = owner.and_then(|label|app.get_webview_window(&label))
        .filter(|window|window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true))
        .or_else(||app.get_webview_window("main"));
    let dialog = rfd::FileDialog::new();
    if let Some(parent) = parent { dialog.set_parent(&parent) } else { dialog }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepairFile { file_name: String, raw: String }
#[tauri::command]
pub async fn native_windows_pick_repair(window: WebviewWindow, state: State<'_, Broker>) -> Result<Option<RepairFile>, String> {
    use std::io::Read;
    main_only(&window)?;
    {
        let inner = state.0.lock().unwrap();
        if !inner.owner_ready || inner.shutting_down { return Err(STALE.into()); }
    }
    let picker = rfd::FileDialog::new().set_parent(&window).set_title("导入修复存档").add_filter("JSON 主机存档", &["json"]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = picker.pick_file() else { return Ok(None); };
        let file = std::fs::File::open(&path).map_err(|error|format!("无法读取修复存档：{error}"))?;
        if file.metadata().map_err(|error|error.to_string())?.len() > 4 * 1024 * 1024 {
            return Err("修复存档超过 4 MiB，请检查文件。".into());
        }
        let mut raw = String::new();
        file.take(4 * 1024 * 1024 + 1).read_to_string(&mut raw).map_err(|error|format!("无法读取修复存档：{error}"))?;
        if raw.len() > 4 * 1024 * 1024 { return Err("修复存档超过 4 MiB，请检查文件。".into()); }
        Ok(Some(RepairFile { file_name: path.file_name().map(|name|name.to_string_lossy().into_owned()).unwrap_or_default(), raw }))
    }).await.map_err(|error|error.to_string())?
}

pub fn child_command_allowed(label: &str, command: &str) -> bool {
    Kind::from_label(label).is_some() && matches!(command,
        "native_window_attach" | "native_window_client_ready" | "native_window_request" | "native_window_status" | "native_window_flush_ack" | "native_window_prepare_reload" | "workbench_caption")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn background_child_close_cannot_start_a_foreground_handoff() {
        let (child, owner, other) = (11, 12, 13);
        for foreground in [owner, other, 0] {
            assert!(ForegroundReturn::from_active_child(child, owner, foreground, Some(100)).is_none());
        }
        assert!(ForegroundReturn::from_active_child(child, child, child, Some(100)).is_none());
    }

    #[test]
    fn foreground_close_restores_only_an_uninterrupted_shell_transition() {
        let (child, owner, sibling, external) = (11, 12, 13, 14);
        let handoff = ForegroundReturn::from_active_child(child, owner, child, Some(100)).unwrap();
        for (foreground, in_app) in [(external, false), (0, false), (child, true)] {
            assert!(handoff.should_restore(foreground, in_app, Some(100)));
            assert!(!handoff.should_restore(foreground, in_app, Some(101)));
            assert!(!handoff.should_restore(foreground, in_app, None));
        }
        assert!(!handoff.should_restore(owner, true, Some(100)));
        assert!(!handoff.should_restore(sibling, true, Some(100)));
        let unknown = ForegroundReturn::from_active_child(child, owner, child, None).unwrap();
        assert!(!unknown.should_restore(external, false, None));
    }

    #[test]
    fn editor_command_budget_accepts_the_worst_case_escaped_text_with_a_bounded_queue() {
        for character in ['\n','\u{1}'] {
            let command = Command { operation:Operation::Event,args:serde_json::json!({"handlerId":"document-patch","lease":"editor-lease","revision":1,"values":[{"docId":"document","baseVersion":0,"sequence":1,"start":0,"deleteCount":0,"text":character.to_string().repeat(2*1024*1024)}]}) };
            let bytes = serde_json::to_vec(&command).unwrap().len();
            assert!(bytes > Kind::Sftp.command_bytes());
            assert!(bytes <= Kind::SftpEditor.command_bytes());
        }
        assert_eq!(Kind::Sftp.command_bytes(),4*1024*1024);
        let mut client = Client::new(Kind::SftpEditor);
        client.ready = true;
        let expected = Session { owner_epoch:1,client_epoch:0,window_id:client.kind.label() };
        for id in 1..=4 {
            let (reply,_received) = oneshot::channel();
            client.reserve(id,id,expected.clone(),Command { operation:Operation::Event,args:Value::Null },reply).unwrap();
        }
        let (reply,_received) = oneshot::channel();
        assert!(client.reserve(5,5,expected,Command { operation:Operation::Event,args:Value::Null },reply).is_err());
        assert_eq!(client.pending.len(),4);
        assert_eq!(client.highest_request,4);
    }
    #[test]
    fn editor_navigation_permission_is_retired_with_the_client_session() {
        let mut client = Client::new(Kind::SftpEditor);
        client.navigation_allowed = true;
        client.invalidate();
        assert!(!client.navigation_allowed);
    }
    #[test]
    fn inventory_and_command_guard_are_closed() {
        let kinds = [Kind::Hub,Kind::Sftp,Kind::Monitor,Kind::Forward,Kind::Check,Kind::Paste,Kind::Repair,Kind::Details,Kind::Host,Kind::HostSupport,
            Kind::TerminalSettings,Kind::Replacement,Kind::ReloadWorkspace,Kind::SshSettings,Kind::Help,Kind::Auth,
            Kind::SftpProperties,Kind::SftpConfirm,Kind::SftpHistory,Kind::SftpTreeRecovery,Kind::SftpRecovery,
            Kind::SftpEditor,Kind::SftpMaintenance,Kind::SessionRecovery,Kind::SshConfigPreview,Kind::AppExit,Kind::SftpEditorClose,Kind::ShellCommands,Kind::TerminalWorkflow,Kind::TerminalRecordings,Kind::SharedRecovery];
        assert_eq!(kinds.len(),31);
        for kind in kinds { assert_eq!(Kind::from_label(&kind.label()),Some(kind)); }
        for label in ["main","sftp","app-unknown","app-auth-extra",""] { assert!(!child_command_allowed(label,"native_window_request")); }
        for command in ["ssh_connect","tool_start","sftp_action","native_windows_show","native_windows_update","native_windows_owner_claim","native_windows_picker_owner","native_windows_pick_repair","native_sftp_request","native_window_close"] {
            assert!(!child_command_allowed("app-sftp",command));
        }
        assert!(child_command_allowed("app-auth","native_window_request"));
        assert!(child_command_allowed("app-host","workbench_caption"));
        assert!(child_command_allowed("app-sftp-properties","workbench_caption"));
        assert!(!child_command_allowed("app-unknown","workbench_caption"));
        assert!(serde_json::from_value::<Command>(serde_json::json!({"operation":"eval","args":{}})).is_err());
        assert!(serde_json::from_value::<Session>(serde_json::json!({"ownerEpoch":1,"clientEpoch":2,"windowId":"app-auth","command":"eval"})).is_err());
    }
    #[test]
    fn owner_readback_accepts_a_verified_null_owner_despite_stale_win32_error() {
        assert!(verify_owner_readback(true,0,0,1400).is_ok());
        assert!(verify_owner_readback(true,12345,12345,1400).is_ok());
        assert!(verify_owner_readback(true,0,0,0).is_ok());
    }
    #[test]
    fn owner_readback_never_accepts_an_invalid_window_or_wrong_owner() {
        assert!(verify_owner_readback(false,0,0,0).is_err());
        assert!(verify_owner_readback(false,12345,12345,1400).is_err());
        assert!(verify_owner_readback(true,0,12345,1400).is_err());
        assert!(verify_owner_readback(true,12345,0,0).is_err());
    }
    #[test]
    fn explicit_recall_recovers_an_owner_hidden_popup_with_a_stale_visible_cache() {
        use std::cell::{Cell,RefCell};
        // This models Tao's cached flag staying true when Win32 hides an
        // owned popup. A repeated cached show alone cannot change visibility.
        let visible = Cell::new(false); let cached = Cell::new(true);
        let calls = RefCell::new(Vec::new());
        show_with_visibility_readback(
            ||Ok(visible.get()),
            || { calls.borrow_mut().push("hide"); cached.set(false); visible.set(false); Ok(()) },
            || { calls.borrow_mut().push("show"); if !cached.replace(true) { visible.set(true); } Ok(()) },
        ).unwrap();
        assert!(visible.get()); assert!(cached.get()); assert_eq!(*calls.borrow(),vec!["hide","show"]);
        calls.borrow_mut().clear();
        show_with_visibility_readback(
            ||Ok(visible.get()),
            || { calls.borrow_mut().push("hide"); Ok(()) },
            || { calls.borrow_mut().push("show"); Ok(()) },
        ).unwrap();
        assert_eq!(*calls.borrow(),vec!["show"]); // Visible recalls must not flicker.
        assert!(show_with_visibility_readback(||Ok(false),||Ok(()),||Ok(())).is_err());
    }
    #[test]
    fn a_refresh_revokes_only_its_own_pending_and_retains_unknown_outcome() {
        let mut a = Client::new(Kind::Sftp);
        a.client_epoch = 7; a.ready = true; a.highest_request = 10;
        let (reply,mut received) = oneshot::channel();
        a.record(Outcome { id:1,request_id:10,client_epoch:7,status:"executing" });
        a.pending.insert(1,Pending { session:Session { owner_epoch:3,client_epoch:7,window_id:a.kind.label() },command:None,claimed:true,reply });
        let mut b = Client::new(Kind::Forward); b.client_epoch = 8; b.ready = true; b.sequence = 12;
        let (other,mut untouched) = oneshot::channel();
        b.pending.insert(2,Pending { session:Session { owner_epoch:3,client_epoch:8,window_id:b.kind.label() },command:Some(Command { operation:Operation::Event,args:Value::Null }),claimed:false,reply:other });
        a.client_epoch += 1; a.invalidate();
        assert!(received.try_recv().unwrap().is_err());
        assert_eq!(a.outcomes[0].status,"unknown");
        assert_eq!(a.highest_request,0); assert!(!a.ready); assert!(a.pending.is_empty());
        assert!(untouched.try_recv().is_err()); assert_eq!(b.pending.len(),1); assert!(b.ready); assert_eq!(b.sequence,12);
    }
    #[test]
    fn session_identity_includes_the_window_and_both_epochs() {
        let expected = Session { owner_epoch:3,client_epoch:5,window_id:"app-host".into() };
        for changed in [Session { window_id:"app-auth".into(),..expected.clone() },Session { owner_epoch:4,..expected.clone() },Session { client_epoch:6,..expected.clone() }] {
            assert!(!same(&expected,&changed));
        }
        assert!(same(&expected,&expected));
    }
    #[test]
    fn native_close_is_bound_to_the_last_acknowledged_view_lease() {
        let mut client = Client::new(Kind::Auth);
        let old_lease = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let new_lease = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        assert!(client.close_notice().lease.is_none());
        client.desire_view(old_lease.into()).unwrap();
        client.acknowledge_view(Some(old_lease.into())).unwrap();
        let old_gesture = client.close_notice();
        assert_eq!(old_gesture.lease.as_deref(),Some(old_lease));
        // Preparing/publishing another prompt does not relabel an old gesture.
        client.desire_view(new_lease.into()).unwrap();
        client.acknowledge_view(Some(new_lease.into())).unwrap();
        assert_eq!(old_gesture.lease.as_deref(),Some(old_lease));
        assert_ne!(old_gesture.lease,client.close_notice().lease);
        assert_eq!(client.close_notice().lease.as_deref(),Some(new_lease));
        client.invalidate();
        assert!(client.close_notice().lease.is_none());
        assert!(!client.ready);
        client.acknowledge_view(None).unwrap();
        assert!(!client.ready);
        assert!(client.close_notice().lease.is_none());
    }
    #[test]
    fn recording_window_can_close_during_its_first_webview_startup() {
        let first = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let next = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        let mut client = Client::new(Kind::TerminalRecordings);
        client.desire_view(first.into()).unwrap();
        let gesture = client.close_notice();
        assert_eq!(gesture.lease.as_deref(), Some(first));
        // Initial client attachment precedes its React display acknowledgement.
        client.invalidate();
        client.client_epoch += 1;
        assert_eq!(client.close_notice().lease.as_deref(), Some(first));
        client.desire_view(next.into()).unwrap();
        assert!(client.close_notice().lease.is_none());
        assert!(!client.permits_hide(gesture.lease.as_deref().unwrap()));
        client.acknowledge_view(Some(next.into())).unwrap();
        assert_eq!(client.close_notice().lease.as_deref(), Some(next));
        client.invalidate();
        assert!(client.close_notice().lease.is_none());

        let mut auth = Client::new(Kind::Auth);
        auth.desire_view(first.into()).unwrap();
        assert!(auth.close_notice().lease.is_none());
    }
    #[test]
    fn displayed_view_lease_ack_rejects_malformed_or_unbounded_values() {
        let mut client = Client::new(Kind::Host);
        for invalid in ["", "not-a-lease", "b452f6433edf4ceabfc2cd433e08ed19", "z452f643-3edf-4cea-bfc2-cd433e08ed19", "b452f643-3edf-4cea-bfc2-cd433e08ed19-extra", "秘密-b452f643-3edf-4cea-bfc2-cd433e08ed19"] {
            assert!(client.acknowledge_view(Some(invalid.into())).is_err());
            assert!(!client.ready);
            assert!(client.close_notice().lease.is_none());
        }
        assert!(client.acknowledge_view(Some("B452F643-3EDF-4CEA-BFC2-CD433E08ED19".into())).is_ok());
    }
    #[test]
    fn a_late_old_hide_cannot_hide_a_new_show_before_its_display_ack() {
        let mut client = Client::new(Kind::Auth);
        let old = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let new = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        client.desire_view(old.into()).unwrap();
        client.acknowledge_view(Some(old.into())).unwrap();
        assert!(client.permits_hide(old));
        client.desire_view(new.into()).unwrap();
        // The next view has not rendered yet. Visibility must use desired,
        // while OS close gestures must continue to use the displayed lease.
        assert_eq!(client.close_notice().lease.as_deref(),Some(old));
        assert!(!client.permits_hide(old));
        assert!(client.permits_hide(new));
        client.desire_view(new.into()).unwrap(); // Ordinary reactivation.
        assert!(!client.permits_hide(old));
        client.invalidate(); // Child refresh must retain main's desired view.
        assert!(client.close_notice().lease.is_none());
        assert!(client.permits_hide(new));
        client.desired_lease = None; // Owner reset invalidates both identities.
        assert!(!client.permits_hide(new));
        assert!(client.desire_view("unbounded arbitrary value".into()).is_err());
    }
    #[test]
    fn background_metadata_changes_desired_identity_without_acknowledging_a_view() {
        let mut client = Client::new(Kind::Sftp);
        let displayed = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let background = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        client.client_epoch = 7; client.sequence = 12; client.highest_request = 4;
        client.desire_view(displayed.into()).unwrap();
        client.acknowledge_view(Some(displayed.into())).unwrap();
        client.desire_view(background.into()).unwrap();
        assert_eq!(client.close_notice().lease.as_deref(),Some(displayed));
        assert!(client.permits_hide(background)); assert!(!client.permits_hide(displayed));
        assert!(!client.ready); assert_eq!(client.client_epoch,7); assert_eq!(client.sequence,12); assert_eq!(client.highest_request,4);
        // The command's static implementation only changes ownership/title. It
        // deliberately contains no native visibility, minimization or focus call.
        let source = include_str!("native_windows.rs");
        let implementation = source.split("pub async fn native_windows_update(").nth(1).unwrap().split("#[tauri::command]").next().unwrap();
        for forbidden in [".show(",".hide(",".set_focus(",".unminimize(",".minimize(","ensure_reachable(","WebviewWindowBuilder"] {
            assert!(!implementation.contains(forbidden),"metadata update must not activate or move a window: {forbidden}");
        }
    }
    #[test]
    fn preparing_a_new_lease_blocks_old_events_without_revoking_inflight_work() {
        let mut client = Client::new(Kind::Paste);
        assert!(client.needs_initial_attach());
        let old = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let new = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        client.client_epoch = 7; client.sequence = 12;
        client.desire_view(old.into()).unwrap();
        client.acknowledge_view(Some(old.into())).unwrap();
        let expected = Session { owner_epoch:3,client_epoch:7,window_id:client.kind.label() };
        let (reply,mut received) = oneshot::channel();
        client.reserve(1,4,expected.clone(),Command { operation:Operation::Event,args:Value::Null },reply).unwrap();
        client.claim(3,1).unwrap();
        client.desire_view(new.into()).unwrap();
        assert!(!client.ready);
        assert!(!client.needs_initial_attach()); // A new source must not reconnect an attached client.
        assert_eq!(client.displayed_lease.as_deref(),Some(old));
        assert_eq!(client.sequence,12); assert_eq!(client.highest_request,4); assert_eq!(client.client_epoch,7);
        assert_eq!(client.pending.len(),1); assert_eq!(client.outcomes[0].status,"executing");
        assert!(received.try_recv().is_err());
        let (next,_received) = oneshot::channel();
        assert!(client.reserve(2,5,expected,Command { operation:Operation::Event,args:Value::Null },next).is_err());
        assert_eq!(client.highest_request,4);
        client.acknowledge_view(Some(new.into())).unwrap();
        assert!(client.ready);
        client.desire_view(new.into()).unwrap();
        assert!(client.ready); // Finding the same prompt does not interrupt input.
    }
    #[test]
    fn a_late_old_display_ack_cannot_enable_or_relabel_the_prepared_source() {
        let mut client = Client::new(Kind::Auth);
        let old = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let new = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        client.desire_view(old.into()).unwrap();
        client.acknowledge_view(Some(old.into())).unwrap();
        client.desire_view(new.into()).unwrap();
        client.acknowledge_view(Some(old.into())).unwrap();
        client.acknowledge_view(None).unwrap();
        assert!(!client.ready);
        assert_eq!(client.close_notice().lease.as_deref(),Some(old));
        assert!(client.acknowledge_view(Some("malformed".into())).is_err());
        assert!(!client.ready);
        client.acknowledge_view(Some(new.into())).unwrap();
        assert!(client.ready);
        client.acknowledge_view(Some(old.into())).unwrap();
        assert!(client.ready);
        assert_eq!(client.close_notice().lease.as_deref(),Some(new));
    }
    #[test]
    fn a_request_before_preparing_delivery_is_rejected_without_consuming_its_number() {
        let mut client = Client::new(Kind::Paste);
        let old = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let new = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        client.client_epoch = 7;
        client.desire_view(old.into()).unwrap();
        client.acknowledge_view(Some(old.into())).unwrap();
        let expected = Session { owner_epoch:3,client_epoch:7,window_id:client.kind.label() };
        let old_command = Command { operation:Operation::Event,args:serde_json::json!({"lease":old}) };
        assert!(client.preparing_notice(&expected,&old_command).is_none());
        client.desire_view(new.into()).unwrap();
        let preparation = client.preparing_notice(&expected,&old_command).unwrap();
        assert!(same(&preparation.session,&expected));
        assert_eq!(preparation.lease,new);
        assert_eq!(client.highest_request,0); assert!(client.pending.is_empty()); assert!(client.outcomes.is_empty());
        let current_command = Command { args:serde_json::json!({"lease":new}),..old_command };
        assert!(client.preparing_notice(&expected,&current_command).is_none());
        let (too_early,_received) = oneshot::channel();
        assert!(client.reserve(1,1,expected.clone(),current_command.clone(),too_early).is_err());
        client.acknowledge_view(Some(new.into())).unwrap();
        let (reply,_received) = oneshot::channel();
        client.reserve(1,1,expected,current_command,reply).unwrap();
        assert_eq!(client.highest_request,1); assert_eq!(client.pending.len(),1);
    }
    #[test]
    fn main_reload_invalidates_queued_visibility_intents_even_with_the_same_lease() {
        let mut inner = Inner { owner_epoch:3,owner_ready:true,..Inner::default() };
        let lease = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let mut client = Client::new(Kind::Sftp);client.desire_view(lease.into()).unwrap();
        inner.windows.insert(Kind::Sftp.label(),client);
        assert!(current_view_intent(&inner,3,Kind::Sftp,lease).is_ok());
        inner.owner_ready = false;
        assert!(current_view_intent(&inner,3,Kind::Sftp,lease).is_err());
        inner.owner_epoch = 4;inner.owner_ready = true;
        assert!(current_view_intent(&inner,3,Kind::Sftp,lease).is_err());
        assert!(current_view_intent(&inner,4,Kind::Sftp,lease).is_ok());
        inner.windows.get_mut(&Kind::Sftp.label()).unwrap().desired_lease = None;
        assert!(current_view_intent(&inner,4,Kind::Sftp,lease).is_err());
        inner.shutting_down = true;
        assert!(active_owner(&inner,4).is_err());
    }
    #[test]
    fn picker_operation_cannot_be_overwritten_or_cleared_by_another_operation() {
        let mut inner = Inner { owner_epoch:3,owner_ready:true,..Inner::default() };
        inner.windows.insert(Kind::Sftp.label(),Client::new(Kind::Sftp));
        inner.windows.insert(Kind::SftpRecovery.label(),Client::new(Kind::SftpRecovery));
        let first = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let second = "48047a1e-f870-425d-bbf3-a3597cc056eb";
        set_picker_owner(&mut inner,Some(Kind::Sftp),first.into()).unwrap();
        assert!(set_picker_owner(&mut inner,Some(Kind::SftpRecovery),second.into()).is_err());
        assert!(set_picker_owner(&mut inner,Some(Kind::Sftp),second.into()).is_err());
        assert!(set_picker_owner(&mut inner,Some(Kind::SftpRecovery),first.into()).is_err());
        assert!(set_picker_owner(&mut inner,None,second.into()).is_err());
        assert_eq!(picker_owner_label(&inner).as_deref(),Some("app-sftp"));
        // Reading ownership for multiple dialogs in one recovery workflow does
        // not consume the lease, and retrying the same acquisition is harmless.
        assert_eq!(picker_owner_label(&inner).as_deref(),Some("app-sftp"));
        set_picker_owner(&mut inner,Some(Kind::Sftp),first.into()).unwrap();
        set_picker_owner(&mut inner,None,first.into()).unwrap();
        assert!(picker_owner_label(&inner).is_none());
        set_picker_owner(&mut inner,Some(Kind::SftpRecovery),second.into()).unwrap();
        assert!(set_picker_owner(&mut inner,None,first.into()).is_err());
        assert_eq!(picker_owner_label(&inner).as_deref(),Some("app-sftp-recovery"));
        set_picker_owner(&mut inner,None,second.into()).unwrap();
    }
    #[test]
    fn picker_lease_requires_a_registered_window_current_owner_and_bounded_uuid() {
        let mut inner = Inner { owner_epoch:3,owner_ready:true,..Inner::default() };
        let lease = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        assert!(set_picker_owner(&mut inner,Some(Kind::Sftp),lease.into()).is_err());
        inner.windows.insert(Kind::Sftp.label(),Client::new(Kind::Sftp));
        assert!(set_picker_owner(&mut inner,Some(Kind::Sftp),"arbitrary text".into()).is_err());
        set_picker_owner(&mut inner,Some(Kind::Sftp),lease.into()).unwrap();
        inner.owner_epoch += 1;
        assert!(active_owner(&inner,3).is_err());
        assert!(active_owner(&inner,4).is_ok());
        assert!(picker_owner_label(&inner).is_none());
        assert!(set_picker_owner(&mut inner,None,lease.into()).is_err());
        inner.picker_owner = None;
        inner.shutting_down = true;
        assert!(set_picker_owner(&mut inner,Some(Kind::Sftp),lease.into()).is_err());
        assert!(picker_owner_label(&inner).is_none());
    }
    #[test]
    fn duplicate_requests_and_duplicate_claims_never_execute_twice() {
        let mut client = Client::new(Kind::Auth);
        client.ready = true; client.client_epoch = 5;
        let expected = Session { owner_epoch:3,client_epoch:5,window_id:client.kind.label() };
        let command = Command { operation:Operation::Event,args:serde_json::json!({"response":"synthetic-response"}) };
        let (reply,_received) = oneshot::channel();
        assert!(client.reserve(1,1,expected.clone(),command.clone(),reply).is_ok());
        let (duplicate,_received) = oneshot::channel();
        assert!(client.reserve(2,1,expected.clone(),command.clone(),duplicate).is_err());
        assert!(client.claim(4,1).is_none());
        assert!(client.claim(3,2).is_none());
        assert_eq!(client.claim(3,1).unwrap().command.args,command.args);
        assert!(client.claim(3,1).is_none());
        assert!(client.pending[&1].command.is_none());
        assert_eq!(client.outcomes.len(),1); assert_eq!(client.outcomes[0].status,"executing");
        client.invalidate(); client.client_epoch += 1; client.ready = true;
        assert!(client.claim(3,1).is_none());
        let (new_reply,_received) = oneshot::channel();
        let current = Session { client_epoch:6,..expected };
        assert!(client.reserve(3,1,current,command,new_reply).is_ok());
        assert!(client.claim(3,3).is_some());
    }
    #[test]
    fn pending_limit_rejects_without_consuming_the_next_client_request_number() {
        let mut client = Client::new(Kind::Sftp);
        client.ready = true;
        let expected = Session { owner_epoch:1,client_epoch:0,window_id:client.kind.label() };
        for id in 1..=MAX_PENDING as u64 {
            let (reply,_received) = oneshot::channel();
            client.reserve(id,id,expected.clone(),Command { operation:Operation::Event,args:Value::Null },reply).unwrap();
        }
        let (reply,_received) = oneshot::channel();
        assert!(client.reserve(100,MAX_PENDING as u64+1,expected,Command { operation:Operation::Event,args:Value::Null },reply).is_err());
        assert_eq!(client.highest_request,MAX_PENDING as u64);
        assert_eq!(client.pending.len(),MAX_PENDING);
    }
    #[test]
    fn displayed_revision_credit_requires_the_current_accepted_lease() {
        let first = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let second = "76c40126-ddb0-41a7-80e6-c52ab3c6fd76";
        let mut client = Client::new(Kind::Sftp);
        client.desire_view(first.into()).unwrap();
        assert_eq!(client.acknowledge_displayed_view(Some(first.into()), Some(41)).unwrap(), Some((first.into(), 41)));
        client.desire_view(second.into()).unwrap();
        assert!(!client.ready);
        assert!(client.acknowledge_displayed_view(Some(first.into()), Some(41)).unwrap().is_none());
        assert!(!client.ready);
        assert_eq!(client.acknowledge_displayed_view(Some(second.into()), Some(42)).unwrap(), Some((second.into(), 42)));
        assert!(client.ready);
    }
    #[test]
    fn legacy_display_ack_keeps_ready_behavior_without_granting_revision_credit() {
        let lease = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let mut client = Client::new(Kind::Sftp);
        client.desire_view(lease.into()).unwrap();
        assert!(client.acknowledge_displayed_view(Some(lease.into()), None).unwrap().is_none());
        assert!(client.ready);
        assert_eq!(client.displayed_lease.as_deref(), Some(lease));
    }
    #[test]
    fn first_window_position_centers_on_the_owner_outer_rect_in_physical_pixels() {
        assert_eq!(centered_position((420, 180, 1200, 900), (760, 740), (0, 0, 2560, 1400)), (640, 260));
        // A 150%-DPI frame already includes its physical title bar and borders.
        assert_eq!(centered_position((-2100, 160, 1800, 1200), (1140, 1158), (-2560, 0, 2560, 1440)), (-1770, 181));
        // A source tool can be on a different display from the main window.
        assert_eq!(centered_position((2750, -800, 1200, 900), (720, 580), (2560, -1080, 1920, 1080)), (2990, -640));
    }
    #[test]
    fn first_window_position_clamps_to_the_source_work_area_and_keeps_oversized_frames_reachable() {
        let work = (-1920, 40, 1920, 1000);
        assert_eq!(centered_position((-2200, -200, 900, 700), (760, 740), work), (-1920, 40));
        assert_eq!(centered_position((-500, 700, 900, 700), (760, 740), work), (-760, 300));
        let oversized = centered_position((-1700, 100, 900, 700), (2400, 1600), work);
        assert_eq!(oversized, (-1920, 40));
        assert!(visible_rect(oversized, (2400, 1600), work));
        assert_eq!(centered_position((i32::MAX - 10, 0, u32::MAX, 700), (760, 580), (i32::MAX - 1000, 0, 1000, 1000)), (i32::MAX - 760, 60));
    }
    #[test]
    fn invalid_display_revisions_do_not_change_readiness_or_grant_credit() {
        let lease = "b452f643-3edf-4cea-bfc2-cd433e08ed19";
        let mut client = Client::new(Kind::Sftp);
        client.desire_view(lease.into()).unwrap();
        for revision in [0, 9_007_199_254_740_992] {
            assert!(client.acknowledge_displayed_view(Some(lease.into()), Some(revision)).is_err());
            assert!(!client.ready);
            assert!(client.displayed_lease.is_none());
        }
    }
    #[test]
    fn outcomes_are_bounded_and_reachability_accepts_negative_coordinates() {
        let mut client = Client::new(Kind::Help);
        for id in 0..MAX_LEDGER as u64+20 { client.record(Outcome { id,request_id:id,client_epoch:1,status:"completed" }); }
        assert_eq!(client.outcomes.len(),MAX_LEDGER); assert_eq!(client.outcomes.front().unwrap().id,20);
        assert!(visible_rect((-1700,50),(900,700),(-1920,0,1920,1080)));
        assert!(!visible_rect((6000,50),(900,700),(-1920,0,1920,1080)));
        assert!(!visible_rect((100,-680),(900,700),(0,0,1920,1080)));
    }
}
