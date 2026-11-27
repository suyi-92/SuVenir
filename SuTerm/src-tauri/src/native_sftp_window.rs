//! The SFTP webview is a view, never a second runtime owner. Only main may
//! execute existing commands; this bounded rendezvous forwards a closed set of
//! UI operations to the application-owned managers in main.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{Emitter, Manager, State, WebviewWindow};
use tokio::sync::oneshot;

const MAX_PENDING: usize = 64;
const COMMAND_BYTES: usize = 2 * 1024 * 1024;
const REPLY_BYTES: usize = 16 * 1024 * 1024;
const FRAME_BYTES: usize = 512 * 1024;
const WAIT: Duration = Duration::from_secs(90);
const STALE: &str = "文件窗口已重新连接；旧请求不会自动重放。已开始的操作可能仍在执行，请核实结果。";
static WINDOW_CREATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Operation {
    Start, Disconnect, List, Mutate, Upload, Download, CopyRemote, Pause, SetTransferLimit, Recover,
    UploadDirectories, DownloadTree, RecoverBatch, PauseBatch, CancelBatch,
    AcknowledgeBatch, ShowBatchEntries, CancelTask, Retry, SaveAs,
    History, HistoryAcknowledge, Recoveries, RecoveryAbandon,
    TreeRecoveries, TreeRecoveryEntries, TreeRecoveryAbandon,
    AuthRespond, AuthCancel, Presented, Modal,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Command {
    operation: Operation,
    args: Value,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Session {
    owner_epoch: u64,
    client_epoch: u64,
}

struct Pending {
    session: Session,
    command: Command,
    claimed: bool,
    reply: oneshot::Sender<Result<Value, String>>,
}

#[derive(Default)]
struct Inner {
    owner_epoch: u64,
    owner_ready: bool,
    client_epoch: u64,
    client_ready: bool,
    next_request: u64,
    sequence: u64,
    pending: HashMap<u64, Pending>,
}
#[derive(Default)]
pub struct Broker(Mutex<Inner>);

fn label(window: &WebviewWindow, expected: &str) -> Result<(), String> {
    if window.label() == expected { Ok(()) } else { Err("此窗口没有文件服务权限。".into()) }
}
fn same(a: Session, b: Session) -> bool {
    a.owner_epoch == b.owner_epoch && a.client_epoch == b.client_epoch
}
fn session(inner: &Inner) -> Session {
    Session { owner_epoch: inner.owner_epoch, client_epoch: inner.client_epoch }
}
fn invalidate(inner: &mut Inner) {
    inner.client_ready = false;
    for (_, pending) in inner.pending.drain() { let _ = pending.reply.send(Err(STALE.into())); }
}

pub fn reset_owner(app: &tauri::AppHandle) {
    let broker = app.state::<Broker>();
    let mut inner = broker.0.lock().unwrap();
    inner.owner_epoch += 1;
    inner.owner_ready = false;
    invalidate(&mut inner);
    let _ = app.emit_to("sftp", "native-sftp-revoked", ());
}

pub fn child_hidden(app: &tauri::AppHandle) {
    let broker = app.state::<Broker>();
    let mut inner = broker.0.lock().unwrap();
    inner.client_epoch += 1;
    invalidate(&mut inner);
    let _ = app.emit_to("sftp", "native-sftp-revoked", ());
    let _ = app.emit_to("main", "native-sftp-client", ());
}

#[tauri::command]
pub fn native_sftp_owner_register(window: WebviewWindow, state: State<'_, Broker>) -> Result<u64, String> {
    label(&window, "main")?;
    let mut inner = state.0.lock().unwrap();
    inner.owner_epoch += 1;
    inner.owner_ready = true;
    invalidate(&mut inner);
    let epoch = inner.owner_epoch;
    drop(inner);
    let _ = window.app_handle().emit_to("sftp", "native-sftp-ready", ());
    Ok(epoch)
}

#[tauri::command]
pub fn native_sftp_owner_status(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64) -> Result<Session, String> {
    label(&window, "main")?;
    let inner = state.0.lock().unwrap();
    if !inner.owner_ready || inner.owner_epoch != owner_epoch { return Err(STALE.into()); }
    Ok(session(&inner))
}

#[tauri::command]
pub fn native_sftp_attach(window: WebviewWindow, state: State<'_, Broker>) -> Result<Session, String> {
    label(&window, "sftp")?;
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready { return Err("主窗口文件服务正在初始化，请稍后重新连接视图。".into()); }
    invalidate(&mut inner);
    inner.client_epoch += 1;
    let result = session(&inner);
    drop(inner);
    let _ = window.app_handle().emit_to("main", "native-sftp-client", ());
    Ok(result)
}

#[tauri::command]
pub fn native_sftp_client_ready(window: WebviewWindow, state: State<'_, Broker>, expected: Session) -> Result<(), String> {
    label(&window, "sftp")?;
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready || !same(session(&inner), expected) { return Err(STALE.into()); }
    inner.client_ready = true;
    Ok(())
}

#[tauri::command]
pub async fn native_sftp_request(window: WebviewWindow, state: State<'_, Broker>, expected: Session, command: Command) -> Result<Value, String> {
    label(&window, "sftp")?;
    if serde_json::to_vec(&command).map_err(|e|e.to_string())?.len() > COMMAND_BYTES { return Err("文件窗口请求过大，请缩小选择范围。".into()); }
    let (sender, receiver) = oneshot::channel();
    let id = {
        let mut inner = state.0.lock().unwrap();
        if !inner.owner_ready || !inner.client_ready || !same(session(&inner), expected) { return Err(STALE.into()); }
        if inner.pending.len() >= MAX_PENDING { return Err("文件窗口请求繁忙，请等待当前操作完成。".into()); }
        inner.next_request += 1;
        let id = inner.next_request;
        inner.pending.insert(id, Pending { session: expected, command, claimed: false, reply: sender });
        id
    };
    if let Err(error) = window.app_handle().emit_to("main", "native-sftp-request", id) {
        state.0.lock().unwrap().pending.remove(&id);
        return Err(error.to_string());
    }
    match tokio::time::timeout(WAIT, receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(STALE.into()),
        Err(_) => {
            state.0.lock().unwrap().pending.remove(&id);
            Err("等待文件操作结果已超时；操作可能仍在执行，请刷新核实，勿重复提交。".into())
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim { session: Session, command: Command }
#[tauri::command]
pub fn native_sftp_owner_claim(window: WebviewWindow, state: State<'_, Broker>, owner_epoch: u64, id: u64) -> Result<Option<Claim>, String> {
    label(&window, "main")?;
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready || inner.owner_epoch != owner_epoch { return Err(STALE.into()); }
    let expected = session(&inner);
    let Some(pending) = inner.pending.get_mut(&id) else { return Ok(None); };
    if pending.claimed || !same(pending.session, expected) { return Ok(None); }
    pending.claimed = true;
    Ok(Some(Claim { session: pending.session, command: pending.command.clone() }))
}

#[tauri::command]
pub fn native_sftp_owner_respond(window: WebviewWindow, state: State<'_, Broker>, expected: Session, id: u64, value: Option<Value>, error: Option<Value>) -> Result<(), String> {
    label(&window, "main")?;
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready || !same(session(&inner), expected) { return Ok(()); }
    if !inner.pending.get(&id).is_some_and(|p| p.claimed && same(p.session, expected)) { return Ok(()); }
    let pending = inner.pending.remove(&id).unwrap();
    let result = if let Some(error) = error {
        if serde_json::to_vec(&error).map_err(|e|e.to_string())?.len() > REPLY_BYTES { Err("文件资料错误响应过大。".into()) }
        else { Ok(serde_json::json!({"ok":false,"error":error})) }
    } else {
        let value = value.unwrap_or(Value::Null);
        if serde_json::to_vec(&value).map_err(|e|e.to_string())?.len() > REPLY_BYTES { Err("文件资料响应超过窗口传输上限，请缩小读取范围。".into()) } else { Ok(serde_json::json!({"ok":true,"value":value})) }
    };
    let _ = pending.reply.send(result);
    Ok(())
}

#[tauri::command]
pub fn native_sftp_owner_publish(window: WebviewWindow, state: State<'_, Broker>, expected: Session, frame: Value) -> Result<(), String> {
    label(&window, "main")?;
    if serde_json::to_vec(&frame).map_err(|e|e.to_string())?.len() > FRAME_BYTES { return Err("文件窗口更新分块过大。".into()); }
    let mut inner = state.0.lock().unwrap();
    if !inner.owner_ready || !same(session(&inner), expected) { return Err(STALE.into()); }
    inner.sequence += 1;
    window.app_handle().emit_to("sftp", "native-sftp-snapshot", serde_json::json!({"session":expected,"sequence":inner.sequence,"frame":frame})).map_err(|e|e.to_string())
}

#[tauri::command]
pub fn native_sftp_hide(window: WebviewWindow) -> Result<(), String> {
    label(&window, "sftp")?;
    window.hide().map_err(|e|e.to_string())?;
    child_hidden(window.app_handle());
    Ok(())
}

#[tauri::command]
pub async fn native_sftp_show(window: WebviewWindow) -> Result<(), String> {
    label(&window, "main")?;
    let app = window.app_handle().clone();
    let _creation = WINDOW_CREATION.lock().map_err(|_| "文件窗口创建状态不可用。")?;
    // Creating a WebView from a synchronous command can deadlock on Windows.
    let child = if let Some(child) = app.get_webview_window("sftp") {
        let _ = crate::startup::apply_caption_palette(&child, crate::startup::cached_caption_palette());
        child
    } else {
        let palette = crate::startup::cached_caption_palette();
        let mut builder = tauri::WebviewWindowBuilder::new(&app, "sftp", tauri::WebviewUrl::App("index.html?sftpWindow=1".into()))
            .background_color(crate::startup::cached_webview_bg_color())
            .general_autofill_enabled(false)
            .title("SuTerm · SFTP 文件管理").inner_size(1200.0, 820.0)
            .min_inner_size(920.0, 620.0).visible(false);
        #[cfg(windows)]
        {
            builder = builder.additional_browser_args(crate::startup::WEBVIEW_ADDITIONAL_BROWSER_ARGS);
        }
        if let Some(theme) = palette.theme {
            builder = builder.theme(Some(theme));
        }
        let child = builder.build().map_err(|e|e.to_string())?;
        let _ = crate::startup::apply_caption_palette(&child, palette);
        child
    };
    child.unminimize().map_err(|e|e.to_string())?;
    child.show().map_err(|e|e.to_string())?;
    child.set_focus().map_err(|e|e.to_string())?;
    if !app.state::<Broker>().0.lock().unwrap().client_ready {
        let _ = app.emit_to("sftp", "native-sftp-ready", ());
    }
    Ok(())
}

/// Only these commands can be called from the child webview. The custom-command
/// guard also covers commands which do not participate in Tauri's plugin ACL.
pub fn child_command_allowed(command: &str) -> bool {
    matches!(command, "native_sftp_attach" | "native_sftp_client_ready" | "native_sftp_request" | "native_sftp_hide")
}

/// Resolve ownership before moving the rfd builder to its blocking picker thread.
pub fn file_dialog(app: &tauri::AppHandle) -> rfd::FileDialog {
    crate::native_windows::file_dialog(app)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn child_cannot_bypass_owner_or_select_arbitrary_commands() {
        for command in ["ssh_connect", "tool_start", "tool_respond", "sftp_action", "sftp_history", "native_sftp_owner_claim", "native_sftp_owner_respond", "native_sftp_show"] {
            assert!(!child_command_allowed(command));
        }
        assert!(child_command_allowed("native_sftp_request"));
        assert!(serde_json::from_value::<Command>(serde_json::json!({"operation":"eval", "args":{}})).is_err());
    }
    #[test]
    fn epochs_are_independent_and_invalidation_rejects_pending() {
        let mut inner = Inner { owner_epoch: 7, client_epoch: 11, client_ready: true, ..Inner::default() };
        let (reply, mut receiver) = oneshot::channel();
        inner.pending.insert(1, Pending { session: session(&inner), command: Command { operation: Operation::Upload, args: Value::Null }, claimed: true, reply });
        inner.client_epoch += 1;
        invalidate(&mut inner);
        assert_eq!(inner.owner_epoch, 7);
        assert!(!inner.client_ready);
        assert!(receiver.try_recv().unwrap().is_err());
        assert!(inner.pending.is_empty());
    }
    #[test]
    fn command_budget_accepts_64_maximum_paths_with_json_escaping() {
        let path = format!("/{}", "\u{0001}".repeat(4095));
        let command = Command { operation: Operation::Download, args: serde_json::json!({"jobId":"job", "hostId":"host", "values":[vec![path; 64]]}) };
        let bytes = serde_json::to_vec(&command).unwrap().len();
        assert!(bytes > 512 * 1024);
        assert!(bytes < COMMAND_BYTES);
    }
}
