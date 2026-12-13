use portable_pty::{ChildKiller, PtySize};
#[cfg(any(test, not(windows)))]
use portable_pty::CommandBuilder;
#[cfg(not(windows))]
use portable_pty::{native_pty_system, Child, MasterPty};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;

#[path = "ssh_config.rs"]
pub(crate) mod config;
#[path = "ssh_egress_check.rs"]
pub(crate) mod egress;
pub(crate) use config::selected_file as selected_config_file;
#[cfg(windows)]
#[path = "ssh_config_editor.rs"]
mod config_editor;
#[path = "ssh_config_preview.rs"]
pub(crate) mod config_preview;
#[path = "ssh_known_hosts.rs"]
pub(crate) mod known_hosts;
#[cfg(windows)]
#[path = "ssh_engine.rs"]
pub(crate) mod engine;
#[path = "ssh_status.rs"]
mod trusted_status;
#[cfg(windows)]
#[path = "local_powershell.rs"]
mod local_powershell;
#[cfg(windows)]
#[path = "local_ssh.rs"]
mod local_ssh;

#[cfg(windows)]
type SessionPty = crate::tool_jobs::process::local_console::PseudoConsole;
#[cfg(not(windows))]
type SessionPty = Box<dyn MasterPty + Send>;

#[derive(Clone, Default)]
pub struct SshSessions {
    registry: Arc<Mutex<SessionRegistry>>,
    completion: Arc<Condvar>,
    previews: config_preview::Previews,
    #[cfg(windows)]
    warm_powershell: Arc<local_powershell::WarmPool>,
}

#[derive(Default)]
struct SessionRegistry {
    sessions: HashMap<String, Arc<SshSession>>,
    pending: HashMap<String, Arc<PendingLaunch>>,
    in_flight: usize,
    shutting_down: bool,
    generation: u64,
}

#[derive(Default)]
struct PendingLaunch {
    cancelled: AtomicBool,
}

struct LaunchReservation {
    state: SshSessions,
    id: String,
    generation: u64,
    pending: Arc<PendingLaunch>,
}

impl LaunchReservation {
    fn check_current(&self) -> Result<(), String> {
        let registry = self
            .state
            .registry
            .lock()
            .map_err(|_| "SSH 会话状态不可用".to_owned())?;
        registry.check_generation(self.generation)?;
        if self.pending.cancelled.load(Ordering::Acquire)
            || !registry
                .pending
                .get(&self.id)
                .is_some_and(|pending| Arc::ptr_eq(pending, &self.pending))
        {
            return Err("SSH 启动已取消".to_owned());
        }
        Ok(())
    }

    fn register(&self, session: &Arc<SshSession>) -> Result<(), String> {
        let mut registry = self
            .state
            .registry
            .lock()
            .map_err(|_| "SSH 会话状态不可用".to_owned())?;
        registry.check_generation(self.generation)?;
        if self.pending.cancelled.load(Ordering::Acquire)
            || !registry
                .pending
                .get(&self.id)
                .is_some_and(|pending| Arc::ptr_eq(pending, &self.pending))
            || registry.sessions.contains_key(&self.id)
        {
            return Err("SSH 启动已取消".to_owned());
        }
        registry.pending.remove(&self.id);
        registry.sessions.insert(self.id.clone(), session.clone());
        Ok(())
    }
}

impl Drop for LaunchReservation {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.state.registry.lock() {
            if registry
                .pending
                .get(&self.id)
                .is_some_and(|pending| Arc::ptr_eq(pending, &self.pending))
            {
                registry.pending.remove(&self.id);
            }
            registry.in_flight -= 1;
            self.state.completion.notify_all();
        }
    }
}

impl SessionRegistry {
    fn check_generation(&self, generation: u64) -> Result<(), String> {
        if self.shutting_down {
            return Err("SuTerm 正在退出，无法启动新 SSH 会话".to_owned());
        }
        if self.generation != generation {
            return Err("SSH 页面已重新加载，请重新连接".to_owned());
        }
        Ok(())
    }
}

struct SshSession {
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    master: Mutex<Option<SessionPty>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    #[cfg(windows)]
    shared: Option<Arc<crate::ssh_shared::SharedChannel>>,
    cancelled: AtomicBool,
    output: Mutex<OutputWindow>,
    emission: Mutex<()>,
    output_ready: Condvar,
}

#[cfg(not(windows))]
struct RunningSession {
    child: Option<Box<dyn Child + Send + Sync>>,
    session: Arc<SshSession>,
    output_thread: Option<thread::JoinHandle<()>>,
    launch: LaunchReservation,
}

#[cfg(not(windows))]
impl RunningSession {
    fn close_output(&mut self) {
        self.session.drain_output();
        self.session.close_terminal();
        if let Some(output) = self.output_thread.take() {
            let _ = output.join();
        }
    }
}

#[cfg(not(windows))]
impl Drop for RunningSession {
    fn drop(&mut self) {
        // This guard also owns cleanup if a watcher thread cannot be created
        // or the watcher unwinds before reaching its normal completion path.
        if let Some(child) = self.child.as_mut() {
            self.session.stop();
            let _ = child.wait();
        }
        self.close_output();
        self.launch
            .state
            .remove_active(&self.launch.id, &self.session);
        // LaunchReservation drops after native cleanup and wakes exit waiters.
    }
}

const OUTPUT_WINDOW_BYTES: usize = 256 * 1024;
const MAX_SAFE_SEQUENCE: u64 = 9_007_199_254_740_991;

#[derive(Default)]
struct OutputWindow {
    pending: VecDeque<(u64, usize)>,
    pending_bytes: usize,
    last_sent: u64,
    draining: bool,
}

impl OutputWindow {
    fn acknowledge(&mut self, sequence: u64) -> Result<(), String> {
        if sequence > self.last_sent {
            return Err("SSH 输出确认序号无效".to_owned());
        }
        while self
            .pending
            .front()
            .is_some_and(|(sent, _)| *sent <= sequence)
        {
            let (_, length) = self.pending.pop_front().unwrap();
            self.pending_bytes -= length;
        }
        Ok(())
    }
}

impl SshSession {
    fn write_local_command_input(&self, data: &[u8]) -> Result<(), String> {
        let writer = self.writer.lock().map_err(|_| "SSH 输入状态不可用".to_owned())?;
        if self.cancelled.load(Ordering::Acquire) || writer.is_none() { return Err("SSH 会话已关闭".into()); }
        #[cfg(windows)]
        if let Some(shared) = &self.shared { return shared.local_command_input(data); }
        let _ = data;
        Ok(())
    }

    fn write_input(&self, data: &[u8]) -> Result<(), String> {
        let mut writer = self
            .writer
            .lock()
            .map_err(|_| "SSH 输入状态不可用".to_owned())?;
        if self.cancelled.load(Ordering::Acquire) {
            return Err("SSH 会话已关闭".to_owned());
        }
        let writer = writer.as_mut().ok_or_else(|| "SSH 会话已关闭".to_owned())?;
        writer
            .write_all(data)
            .and_then(|()| writer.flush())
            .map_err(|error| format!("SSH 输入发送失败：{error}"))
    }

    fn stop(&self) {
        self.cancelled.store(true, Ordering::Release);
        // Hold the condition's mutex so a waiter cannot miss cancellation.
        if let Ok(_output) = self.output.lock() {
            self.output_ready.notify_all();
        }
        if let Ok(mut killer) = self.killer.lock() {
            let _ = killer.kill();
        }
    }

    fn reserve_output(&self, length: usize) -> Result<Option<u64>, String> {
        let mut output = self
            .output
            .lock()
            .map_err(|_| "SSH 输出状态不可用".to_owned())?;
        while !self.cancelled.load(Ordering::Acquire)
            && !output.draining
            && output.pending_bytes + length > OUTPUT_WINDOW_BYTES
        {
            output = self
                .output_ready
                .wait(output)
                .map_err(|_| "SSH 输出状态不可用".to_owned())?;
        }
        if self.cancelled.load(Ordering::Acquire) {
            return Ok(None);
        }
        if output.last_sent == MAX_SAFE_SEQUENCE {
            return Err("SSH 输出序号达到上限，请重新连接".to_owned());
        }
        output.last_sent += 1;
        let sequence = output.last_sent;
        output.pending.push_back((sequence, length));
        output.pending_bytes += length;
        Ok(Some(sequence))
    }

    fn drain_output(&self) {
        if let Ok(mut output) = self.output.lock() {
            // The child has exited. Drain its finite remaining OS pipe output
            // before closing ConPTY, including when its frontend has gone away.
            output.draining = true;
            self.output_ready.notify_all();
        }
    }

    #[cfg(not(windows))]
    fn close_terminal(&self) {
        if let Ok(mut master) = self.master.lock() {
            master.take();
        }
        if let Ok(mut writer) = self.writer.lock() {
            writer.take();
        }
    }
}

impl SshSessions {
    fn reserve(&self, id: &str, generation: u64) -> Result<LaunchReservation, String> {
        let mut registry = self
            .registry
            .lock()
            .map_err(|_| "SSH 会话状态不可用".to_owned())?;
        registry.check_generation(generation)?;
        if registry.sessions.contains_key(id) || registry.pending.contains_key(id) {
            return Err("此 SSH 会话标识已在使用".to_owned());
        }
        let pending = Arc::new(PendingLaunch::default());
        registry.pending.insert(id.to_owned(), pending.clone());
        registry.in_flight += 1;
        Ok(LaunchReservation {
            state: self.clone(),
            id: id.to_owned(),
            generation,
            pending,
        })
    }

    fn cancel_all(&self, shutdown: bool) {
        self.previews.cancel_all();
        #[cfg(windows)]
        if shutdown {
            local_powershell::WarmPool::shutdown(&self.warm_powershell);
        }
        let sessions = if let Ok(mut registry) = self.registry.lock() {
            registry.shutting_down |= shutdown;
            registry.generation = registry.generation.wrapping_add(1);
            for (_, pending) in registry.pending.drain() {
                pending.cancelled.store(true, Ordering::Release);
            }
            let sessions: Vec<_> = registry
                .sessions
                .drain()
                .map(|(_, session)| session)
                .collect();
            for session in &sessions {
                session.cancelled.store(true, Ordering::Release);
            }
            sessions
        } else {
            return;
        };
        if !sessions.is_empty() {
            // Native process termination can wait on Windows. Keep it outside
            // the registry lock and the WebView's event-loop thread.
            thread::spawn(move || {
                for session in sessions {
                    session.stop();
                }
            });
        }
    }

    pub fn reset_page(&self) {
        self.cancel_all(false);
    }

    pub fn shutdown(&self) {
        self.cancel_all(true);
    }

    #[cfg(windows)]
    pub fn enable_warm_powershell(&self) {
        if self.registry.lock().is_ok_and(|registry| !registry.shutting_down) {
            local_powershell::WarmPool::enable_and_warm(&self.warm_powershell);
        }
    }

    pub fn shutdown_and_wait(&self, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        self.shutdown();
        let sessions_done = {
            let Ok(registry) = self.registry.lock() else {
                return false;
            };
            self.completion
                .wait_timeout_while(registry, timeout, |registry| registry.in_flight != 0)
                .is_ok_and(|(registry, _)| registry.in_flight == 0)
        };
        #[cfg(windows)]
        let warm_done = self
            .warm_powershell
            .wait_idle(deadline.saturating_duration_since(std::time::Instant::now()));
        #[cfg(not(windows))]
        let warm_done = true;
        sessions_done && warm_done
    }

    fn remove_active(&self, id: &str, session: &Arc<SshSession>) {
        if let Ok(mut registry) = self.registry.lock() {
            if registry
                .sessions
                .get(id)
                .is_some_and(|current| Arc::ptr_eq(current, session))
            {
                registry.sessions.remove(id);
            }
        }
    }

    fn cancel(&self, id: &str) -> Option<Arc<SshSession>> {
        let mut registry = self.registry.lock().ok()?;
        if let Some(pending) = registry.pending.remove(id) {
            pending.cancelled.store(true, Ordering::Release);
        }
        let session = registry.sessions.remove(id);
        if let Some(session) = &session {
            session.cancelled.store(true, Ordering::Release);
        }
        session
    }

    fn get(&self, id: &str) -> Result<Arc<SshSession>, String> {
        self.registry
            .lock()
            .map_err(|_| "SSH 会话状态不可用".to_owned())?
            .sessions
            .get(id)
            .cloned()
            .ok_or_else(|| "SSH 会话已关闭".to_owned())
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SshEvent {
    LocalShellInfo {
        #[serde(rename = "shellVersion")]
        shell_version: String,
    },
    Transport {
        #[serde(rename = "transportId")] transport_id: String,
        epoch: String,
        #[serde(rename = "channelId")] channel_id: u32,
        pid: u32,
        backend: &'static str,
        #[serde(rename = "securityContext")] security_context: String,
        #[serde(rename = "effectiveConfig")] effective_config: std::collections::BTreeMap<String, Vec<String>>,
    },
    Data {
        #[serde(rename = "dataBase64")]
        data_base64: String,
        sequence: u64,
        origin: &'static str,
    },
    Status {
        status: String,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        phase: Option<String>,
        #[serde(rename = "windowsPty", skip_serializing_if = "Option::is_none")]
        windows_pty: Option<WindowsPty>,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsPty {
    backend: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    build_number: Option<u32>,
}

fn windows_pty() -> Option<WindowsPty> {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct OsVersionInfo {
            size: u32,
            major: u32,
            minor: u32,
            build: u32,
            platform: u32,
            service_pack: [u16; 128],
        }
        #[link(name = "ntdll")]
        extern "system" {
            fn RtlGetVersion(version: *mut OsVersionInfo) -> i32;
        }
        let mut version = OsVersionInfo {
            size: std::mem::size_of::<OsVersionInfo>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
        };
        let result = unsafe { RtlGetVersion(&mut version) };
        Some(WindowsPty {
            backend: "conpty",
            build_number: (result >= 0 && version.build > 0).then_some(version.build),
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn status(channel: &Channel<SshEvent>, state: &str, message: impl Into<String>) -> bool {
    channel
        .send(SshEvent::Status {
            status: state.to_owned(),
            message: message.into(),
            phase: None,
            windows_pty: None,
        })
        .is_ok()
}

#[cfg(windows)]
fn trusted_progress(channel: &Channel<SshEvent>, state: &str, phase: &str, message: &str) -> bool {
    channel
        .send(SshEvent::Status {
            status: state.into(),
            phase: Some(phase.into()),
            message: message.into(),
            windows_pty: None,
        })
        .is_ok()
}

#[cfg(any(test, not(windows)))]
fn process_started_status() -> (&'static str, &'static str) {
    #[cfg(windows)]
    {
        ("running", "SSH 进程已启动，请在终端完成认证")
    }
    #[cfg(not(windows))]
    {
        ("connecting", "正在连接，认证提示将显示在终端中。")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshEnvironment {
    available: bool,
    ssh_directory: Option<String>,
    keys: Vec<SshKey>,
    message: String,
    config_path: Option<String>,
    explicit_config_path: Option<String>,
    hosts: Vec<config::ConfigHost>,
    config_message: String,
    config_complete: bool,
    config_revision: String,
    config_target_revisions: std::collections::HashMap<String,String>,
    config_source_digests:std::collections::BTreeMap<String,String>,
}

#[derive(Serialize)]
pub struct SshKey {
    name: String,
    path: String,
}

pub(crate) fn home_directory() -> Option<PathBuf> {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(variable).map(PathBuf::from)
}

fn ssh_binary() -> Option<PathBuf> {
    #[cfg(windows)]
    if let Some(windows) = std::env::var_os("SystemRoot") {
        let binary = PathBuf::from(windows).join("System32/OpenSSH/ssh.exe");
        if binary.is_file() {
            return Some(binary);
        }
    }
    let executable = if cfg!(windows) { "ssh.exe" } else { "ssh" };
    std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .filter(|path| path.is_absolute())
            .map(|path| path.join(executable))
            .find(|path| path.is_file())
    })
}

fn is_private_key(path: &Path) -> bool {
    let mut header = [0; 64];
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let Ok(length) = file.read(&mut header) else {
        return false;
    };
    let text = String::from_utf8_lossy(&header[..length]);
    [
        "-----BEGIN OPENSSH PRIVATE KEY-----",
        "-----BEGIN RSA PRIVATE KEY-----",
        "-----BEGIN EC PRIVATE KEY-----",
        "-----BEGIN DSA PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----",
        "-----BEGIN ENCRYPTED PRIVATE KEY-----",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
}

fn discover_keys(directory: &Path) -> Result<Vec<SshKey>, std::io::Error> {
    let mut keys = Vec::new();
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_file() && is_private_key(&path) {
            keys.push(SshKey {
                name: entry.file_name().to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
            });
        }
    }
    keys.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(keys)
}

#[tauri::command]
pub async fn ssh_environment(targets: Option<Vec<String>>) -> Result<SshEnvironment, String> {
    tauri::async_runtime::spawn_blocking(move ||detect_environment(targets.as_deref().unwrap_or_default()))
        .await
        .map_err(|error| format!("SSH 环境检测失败：{error}"))
}

fn detect_environment(targets:&[String]) -> SshEnvironment {
    let available = cfg!(windows) || ssh_binary().is_some();
    let home = home_directory();
    let directory = home.as_ref().map(|home| home.join(".ssh"));
    let mut message = if cfg!(windows) {
        "内置 OpenSSH 客户端已就绪。".to_owned()
    } else if available {
        "OpenSSH 客户端已就绪。".to_owned()
    } else {
        "未找到 OpenSSH 客户端，请在 Windows 可选功能中安装 OpenSSH 客户端。".to_owned()
    };
    let keys = match directory.as_ref().map(|path| discover_keys(path)) {
        Some(Ok(keys)) => {
            message.push_str(&format!(
                " 已检测 .ssh 目录，发现 {} 个私钥文件。",
                keys.len()
            ));
            keys
        }
        Some(Err(error)) if error.kind() == std::io::ErrorKind::NotFound => {
            message.push_str(" 当前用户的 .ssh 目录尚不存在，可手动填写私钥路径。");
            Vec::new()
        }
        Some(Err(error)) => {
            message.push_str(&format!(" 无法读取 .ssh 目录：{error}"));
            Vec::new()
        }
        None => {
            message.push_str(" 无法确定当前用户目录，请填写密钥的绝对路径。");
            Vec::new()
        }
    };
    let config = config::discover_targets(home.as_deref(),targets);
    SshEnvironment {
        available,
        ssh_directory: directory.map(|path| path.to_string_lossy().into_owned()),
        keys,
        message,
        config_path: config.path,
        explicit_config_path:selected_config_file().ok().flatten().map(|path|path.display().to_string()),
        hosts: config.hosts,
        config_message: config.message,
        config_complete: config.complete,
        config_revision: config.revision,
        config_target_revisions:config.target_revisions,
        config_source_digests:config.source_digests,
    }
}

#[tauri::command]
pub async fn ssh_config_snapshot(targets: Option<Vec<String>>) -> Result<config::ConfigDiscovery, String> {
    tauri::async_runtime::spawn_blocking(move || config::discover_targets(home_directory().as_deref(),targets.as_deref().unwrap_or_default()))
        .await.map_err(|e|e.to_string())
}

#[tauri::command]
pub async fn ssh_config_write(app: tauri::AppHandle, edit: config::edit::Mutation) -> Result<config::ConfigDiscovery, String> {
    use tauri::Manager;
    let backup_dir=app.path().app_data_dir().map_err(|e|e.to_string())?.join("ssh-config-backups");
    tauri::async_runtime::spawn_blocking(move || config::edit::apply(edit, backup_dir)).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn ssh_config_prepare(edit: config::edit::Mutation) -> Result<config::edit::OverridePreview,String> {
    tauri::async_runtime::spawn_blocking(move || config::edit::preview(edit)).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn ssh_config_open_source(alias: Option<String>, source: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = config::discover(home_directory().as_deref());
        let allowed = config.path.as_ref() == Some(&source)
            || config.hosts.iter().any(|host| {
                Some(&host.alias) == alias.as_ref() && host.source_paths.contains(&source)
            });
        if !allowed {
            return Err("配置来源已变化，请重新检测。".into());
        }
        #[cfg(windows)]
        {
            config_editor::open(&source)
        }
        #[cfg(not(windows))]
        {
            Err(format!("请在文本编辑器打开 {source}"))
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn ssh_pick_identity(window: tauri::WebviewWindow) -> Result<Option<String>,String> {
    let picker = rfd::FileDialog::new().set_parent(&window).set_title("选择 SSH 私钥");
    tauri::async_runtime::spawn_blocking(move || picker.pick_file().map(|p|p.to_string_lossy().into_owned())).await.map_err(|e|e.to_string())
}

/// Static checks at the launch boundary also accept 0.1.5 whole-chain recovery tokens.
fn config_for_host(host: &SshHost) -> Result<(String,String),String> {
    let home = home_directory().ok_or("无法确定 SSH config 用户目录")?;
    let target = host.ssh_alias.as_ref().unwrap_or(&host.address);
    let config = config::discover_targets(Some(&home),std::slice::from_ref(target));
    let current = host.ssh_alias.as_ref().and_then(|alias|config.hosts.iter().find(|entry|&entry.alias == alias).map(|entry|entry.target_revision.clone()))
        .or_else(||config.target_revisions.get(target).cloned()).unwrap_or_else(||config.revision.clone());
    Ok((current,config.revision))
}

// Old SFTP checkpoints captured the whole config chain. Accept this representation
// only when both the legacy chain and this live host token match the same current read.
pub(crate) fn checkpoint_revision_matches(saved: &str, live: Option<&str>, target: &crate::sftp_journal::Target) -> bool {
    if live == Some(saved) {return true;}
    let Some(live)=live.filter(|revision|revision.starts_with("host-")) else {return false;};
    if saved.len()!=64 || !saved.bytes().all(|b|b.is_ascii_hexdigit()) {return false;}
    let Some(home)=home_directory() else {return false;};
    let name=target.ssh_alias.as_ref().unwrap_or(&target.address);
    let current=config::discover_targets(Some(&home),std::slice::from_ref(name));
    checkpoint_revisions_current(saved,live,&current,target.ssh_alias.as_deref(),name)
}

fn checkpoint_revisions_current(saved:&str,live:&str,config:&config::ConfigDiscovery,alias:Option<&str>,name:&str) -> bool {
    let scoped=alias.and_then(|alias|config.hosts.iter().find(|entry|entry.alias==alias).map(|entry|entry.target_revision.as_str()))
        .or_else(||config.target_revisions.get(name).map(String::as_str));
    saved == config.revision && scoped == Some(live)
}

pub(crate) fn checked_config_revision(host: &SshHost, expected: Option<&str>) -> Result<String, String> {
    let (current,legacy) = config_for_host(host)?;
    if expected.is_some_and(|expected| expected != current && expected != legacy) {
        return Err("[SUTERM_CONFIG_CHANGED] SSH config 已变化，请重新检测配置后开始此连接。".into());
    }
    Ok(current)
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SshRoute {
    Direct,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshHost {
    #[serde(default)]
    pub(crate) id: Option<String>,
    #[serde(default)]
    pub(crate) connection_generation: Option<String>,
    pub(crate) address: String,
    pub(crate) port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) use_config_port: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) use_config_user: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) ssh_route: Option<SshRoute>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub(crate) use_local_proxy: bool,
    #[serde(default,skip_serializing_if="is_false")]
    pub(crate) batch_probe: bool,
    pub(crate) user: String,
    #[serde(default)]
    auth: Option<String>,
    #[serde(default)]
    key_path: Option<String>,
    #[serde(default)]
    pub(crate) ssh_alias: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

impl SshHost {
    pub(crate) fn direct_route(&self) -> bool {
        self.ssh_route == Some(SshRoute::Direct)
    }

    pub(crate) fn uses_local_proxy(&self) -> bool {
        !self.direct_route() && self.use_local_proxy
    }

    pub(crate) fn quick_endpoint(&self) -> bool {
        self.id.as_deref().is_some_and(|id| id.starts_with("quick-ssh:"))
            && self.auth.as_deref().unwrap_or("default") == "default"
            && self.ssh_alias.is_none()
    }
}

fn validate_host(host: &SshHost) -> Result<(), String> {
    if host.auth.as_deref().unwrap_or("default") == "default" {
        if let Some(alias) = &host.ssh_alias {
            if alias.is_empty()
                || alias.starts_with(['-', '!'])
                || alias.contains(['*', '?', '/', '\\', '@'])
                || alias
                    .chars()
                    .any(|character| character.is_control() || character.is_whitespace())
            {
                return Err("SSH 配置别名无效，请重新检测 config。".to_owned());
            }
            return Ok(());
        }
    }
    if host.port == 0 {
        return Err("SSH 端口应为 1–65535".to_owned());
    }
    let use_default_user = host.user.is_empty() && host.quick_endpoint();
    for value in std::iter::once(&host.address).chain((!use_default_user).then_some(&host.user)) {
        if value.is_empty()
            || value.starts_with('-')
            || value
                .chars()
                .any(|character| character.is_control() || character.is_whitespace())
        {
            return Err("SSH 地址和用户名不能为空，不能包含空白、控制字符或以 - 开头".to_owned());
        }
    }
    if host.address.contains(['/', '\\', '@']) {
        return Err("请填写主机地址或 SSH 配置别名".to_owned());
    }
    Ok(())
}

pub(crate) fn identity_path(
    host: &SshHost,
    common_key_path: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let raw = match host.auth.as_deref().unwrap_or("default") {
        "default" => return Ok(None),
        "common" => common_key_path,
        "dedicated" => host.key_path.as_deref(),
        _ => return Err("不支持的 SSH 认证方式".to_owned()),
    }
    .map(str::trim)
    .filter(|path| !path.is_empty())
    .ok_or_else(|| "请先设置所选认证方式使用的私钥路径".to_owned())?;
    if raw.chars().any(char::is_control) {
        return Err("私钥路径包含无效字符".to_owned());
    }
    let path = if raw.starts_with("~/") || raw.starts_with("~\\") {
        home_directory()
            .ok_or_else(|| "无法确定用户目录，请填写私钥的绝对路径".to_owned())?
            .join(&raw[2..])
    } else {
        PathBuf::from(raw)
    };
    if !path.is_absolute() || !path.is_file() || !is_private_key(&path) {
        return Err("私钥不存在、不可读或格式不受支持，请选择 OpenSSH / PEM 私钥文件".to_owned());
    }
    Ok(Some(path))
}

pub(crate) fn connection_arguments(
    host: &SshHost,
    key: Option<&Path>,
) -> Result<Vec<std::ffi::OsString>, String> {
    validate_host(host)?;
    let mut arguments: Vec<std::ffi::OsString> = [
        "-o",
        "StrictHostKeyChecking=ask",
        "-o",
        "ConnectTimeout=20",
        "-o",
        "ServerAliveInterval=15",
        "-o",
        "ServerAliveCountMax=6",
        "-o",
        "TCPKeepAlive=yes",
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    if host.batch_probe {
        arguments[1]="StrictHostKeyChecking=yes".into();
        arguments.extend(["-o","BatchMode=yes","-o","UpdateHostKeys=no","-o","PermitLocalCommand=no","-o","ClearAllForwardings=yes","-o","ForkAfterAuthentication=no"].map(std::ffi::OsString::from));
    }
    if host.direct_route() {
        // A configured multiplexing socket may have connected through a proxy.
        arguments.extend(
            ["-o", "ProxyCommand=none", "-o", "ProxyJump=none", "-o", "ControlPath=none"]
                .map(std::ffi::OsString::from),
        );
    }
    if let Some(path) = key {
        arguments.extend(
            [
                "-F",
                "none",
                "-o",
                "IdentityAgent=none",
                "-o",
                "IdentitiesOnly=yes",
                "-o",
                "PreferredAuthentications=publickey",
                "-o",
                "PasswordAuthentication=no",
                "-o",
                "KbdInteractiveAuthentication=no",
            ]
            .into_iter()
            .map(std::ffi::OsString::from),
        );
        arguments.push("-o".into());
        arguments.push(
            format!(
                "IdentityFile=\"{}\"",
                path.to_string_lossy().replace('%', "%%")
            )
            .into(),
        );
    }
    if host.auth.as_deref().unwrap_or("default") == "default" && host.ssh_alias.is_some() {
        arguments.push(host.ssh_alias.as_ref().unwrap().into());
    } else {
        if host.use_config_port != Some(true) {
            arguments.extend(["-p".into(), host.port.to_string().into()]);
        }
        if !host.user.is_empty() && !(host.quick_endpoint() && host.use_config_user == Some(true)) {
            arguments.extend(["-l".into(), host.user.clone().into()]);
        }
        arguments.push(host.address.clone().into());
    }
    Ok(arguments)
}

fn connection_arguments_with_config(host: &SshHost, key: Option<&Path>) -> Result<Vec<std::ffi::OsString>, String> {
    let mut arguments = connection_arguments(host, key)?;
    if key.is_none() {
        if let Some(path) = selected_config_file()? {
            arguments.splice(0..0, ["-F".into(), path.into_os_string()]);
        }
    }
    Ok(arguments)
}

#[cfg(test)]
fn ssh_command(host: &SshHost, key: Option<&Path>, log: &Path) -> Result<CommandBuilder, String> {
    ssh_command_with_session(host, key, log, None)
}

#[cfg(any(test, not(windows)))]
fn ssh_command_with_session(
    host: &SshHost,
    key: Option<&Path>,
    log: &Path,
    managed: Option<&crate::session_recovery::ManagedSession>,
) -> Result<CommandBuilder, String> {
    #[cfg(not(windows))]
    if host.uses_local_proxy() {
        return Err("本地 SOCKS5 代理需要 Windows 受管 OpenSSH 客户端".into());
    }
    let arguments = connection_arguments_with_config(host, key)?;
    #[cfg(windows)]
    let binary = engine::prepare(
        log.parent()
            .ok_or_else(|| "SSH 临时目录不可用".to_owned())?,
    )?;
    #[cfg(not(windows))]
    let binary = ssh_binary().ok_or_else(|| "未找到 OpenSSH 客户端".to_owned())?;
    let mut command = CommandBuilder::new(binary);
    command.args(["-tt", "-v", "-E"]);
    command.arg(log);
    if let Some(managed) = managed {
        let remote_command = crate::session_recovery::managed_command(managed)?;
        command.args(["-o", "RemoteCommand=none", "-o", "SessionType=default"]);
        command.args(arguments);
        command.arg(remote_command);
    } else {
        command.args(arguments);
    }
    command.env("TERM", "xterm-256color");
    #[cfg(windows)]
    command.env("SUTERM_BYTE_INPUT", "1");
    // Prompts belong to this PTY, including private-key passphrases.
    command.env_remove("SSH_ASKPASS");
    command.env_remove("SSH_ASKPASS_REQUIRE");
    // Private tool modes belong only to explicit tool launches.
    command.env_remove("SUTERM_SFTP_MODE");
    for name in [
        "SUTERM_REPORT_PIPE",
        "SUTERM_REPORT_CAP",
        "SUTERM_REPORT_ATTEMPT",
    ] {
        command.env_remove(name);
    }
    for (name, _) in std::env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("SUTERM_FORWARD_")
        {
            command.env_remove(name);
        }
    }
    Ok(command)
}

fn terminal_size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(2..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return Err("终端尺寸无效".to_owned());
    }
    Ok(PtySize {
        cols,
        rows,
        pixel_width: 0,
        pixel_height: 0,
    })
}

struct Diagnostics {
    offset: u64,
    pending: String,
    authenticated: bool,
    errors: Vec<String>,
}

impl Diagnostics {
    fn new() -> Self {
        Self {
            offset: 0,
            pending: String::new(),
            authenticated: false,
            errors: Vec::new(),
        }
    }

    fn read(&mut self, path: &Path) {
        let Ok(mut file) = File::open(path) else {
            return;
        };
        if file.seek(SeekFrom::Start(self.offset)).is_err() {
            return;
        }
        let mut data = Vec::new();
        if file.read_to_end(&mut data).is_err() {
            return;
        }
        self.offset += data.len() as u64;
        self.push(&String::from_utf8_lossy(&data));
    }

    fn push(&mut self, text: &str) {
        self.pending.push_str(text);
        while let Some(end) = self.pending.find('\n') {
            let line = self.pending[..end].trim_end_matches('\r').to_owned();
            self.pending.drain(..=end);
            if line.starts_with("Authenticated to ")
                || line.starts_with("debug1: Authentication succeeded (")
            {
                self.authenticated = true;
            }
            if !line.starts_with("debug") && !line.trim().is_empty() {
                self.errors.push(line);
                if self.errors.len() > 12 {
                    self.errors.remove(0);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn local_powershell_connect(
    state: State<'_, SshSessions>, session_id: String, cols: u16, rows: u16,
    shell: Option<LocalSshShell>, on_event: Channel<SshEvent>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        if session_id.is_empty() || session_id.len() > 200 { return Err("终端会话标识无效".into()); }
        let size = terminal_size(cols, rows)?;
        let generation = state.registry.lock().map_err(|_| "终端会话状态不可用")?.generation;
        let launch = state.reserve(&session_id, generation)?;
        tauri::async_runtime::spawn_blocking(move || local_powershell::start(launch, size, shell, on_event))
            .await.map_err(|error| format!("本地终端启动任务失败：{error}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (state, session_id, cols, rows, shell, on_event);
        Err("本地终端需要 Windows 桌面应用。".into())
    }
}

#[tauri::command]
pub async fn ssh_connect(
    state: State<'_, SshSessions>,
    session_id: String,
    host: SshHost,
    common_key_path: Option<String>,
    managed_session: Option<crate::session_recovery::ManagedSession>,
    expected_config_revision: Option<String>,
    expected_security_context: Option<String>,
    local_shell: Option<LocalSshShell>,
    cols: u16,
    rows: u16,
    on_event: Channel<SshEvent>,
) -> Result<(), String> {
    let generation = state
        .registry
        .lock()
        .map_err(|_| "SSH 会话状态不可用".to_owned())?
        .generation;
    let sessions = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(shell) = local_shell {
            #[cfg(windows)]
            {
                if managed_session.is_some() || expected_security_context.is_some() {
                    return Err("本机 Shell 的 SSH 连接需要独立面板。".into());
                }
                if session_id.is_empty() || session_id.len() > 200 {
                    return Err("SSH 会话标识无效".into());
                }
                let launch = sessions.reserve(&session_id, generation)?;
                return local_ssh::start(launch, terminal_size(cols, rows)?, on_event, shell, host,
                    common_key_path.as_deref(), expected_config_revision.as_deref());
            }
            #[cfg(not(windows))]
            {
                let _ = shell;
                return Err("通过本机 Shell 建立 SSH 连接需要 Windows 桌面应用。".into());
            }
        }
        start_session(
            sessions,
            generation,
            session_id,
            host,
            common_key_path,
            managed_session,
            expected_config_revision,
            expected_security_context,
            cols,
            rows,
            on_event,
        )
    })
    .await
    .map_err(|error| format!("SSH 启动任务失败：{error}"))?
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LocalSshShell {
    PowerShell,
    WindowsPowerShell,
    PowerShell7,
    Cmd,
    GitBash,
}

#[derive(Serialize)]
pub struct LocalSshShellAvailability {
    id: LocalSshShell,
    available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    reason: Option<String>,
}

pub fn collect_local_shells() -> Vec<LocalSshShellAvailability> {
    let ids = [LocalSshShell::PowerShell7, LocalSshShell::WindowsPowerShell, LocalSshShell::Cmd, LocalSshShell::GitBash];
    #[cfg(windows)]
    {
        std::thread::scope(|scope| {
            let handles: Vec<_> = ids.into_iter().map(|id| {
                scope.spawn(move || match id.executable() {
                    Ok(executable) => {
                        let version = matches!(id, LocalSshShell::PowerShell7 | LocalSshShell::WindowsPowerShell)
                            .then(|| local_powershell::detect_powershell_version(id, &executable.path))
                            .flatten();
                        LocalSshShellAvailability { id, available: true, version, reason: None }
                    }
                    Err(reason) => LocalSshShellAvailability { id, available: false, version: None, reason: Some(reason) },
                })
            }).collect();
            handles.into_iter().map(|handle| handle.join().unwrap_or(LocalSshShellAvailability {
                id: LocalSshShell::PowerShell7,
                available: false,
                version: None,
                reason: Some("检测本机终端失败".into()),
            })).collect()
        })
    }
    #[cfg(not(windows))]
    {
        ids.into_iter().map(|id| LocalSshShellAvailability {
            id,
            available: false,
            version: None,
            reason: Some("需要 Windows 桌面应用".into()),
        }).collect()
    }
}

#[tauri::command]
pub async fn ssh_local_shells() -> Result<Vec<LocalSshShellAvailability>, String> {
    tauri::async_runtime::spawn_blocking(collect_local_shells)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(not(windows))]
fn start_session(
    sessions: SshSessions,
    generation: u64,
    session_id: String,
    host: SshHost,
    common_key_path: Option<String>,
    managed_session: Option<crate::session_recovery::ManagedSession>,
    expected_config_revision: Option<String>,
    _expected_security_context: Option<String>,
    cols: u16,
    rows: u16,
    on_event: Channel<SshEvent>,
) -> Result<(), String> {
    if session_id.is_empty() || session_id.len() > 200 {
        return Err("SSH 会话标识无效".to_owned());
    }
    let launch = sessions.reserve(&session_id, generation)?;
    let size = terminal_size(cols, rows)?;
    let identity = identity_path(&host, common_key_path.as_deref())?;
    let logs = tempfile::Builder::new()
        .prefix("suterm-ssh-")
        .tempdir()
        .map_err(|error| format!("无法创建 SSH 临时诊断目录：{error}"))?;
    let log = logs.path().join("connection.log");
    let mut command =
        ssh_command_with_session(&host, identity.as_deref(), &log, managed_session.as_ref())?;
    #[cfg(windows)]
    let report = trusted_status::Pipe::new()?;
    #[cfg(windows)]
    for (name, value) in report.environment() {
        command.env(name, value);
    }
    launch.check_current()?;
    // Native console/process creation can take seconds on Windows. The pending
    // reservation protects identity and cancellation without holding the map.
    let pair = native_pty_system()
        .openpty(size)
        .map_err(|error| format!("无法创建 SSH 终端：{error}"))?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;
    launch.check_current()?;
    if identity.is_none() {
        checked_config_revision(&host, expected_config_revision.as_deref())?;
    }
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| format!("无法启动 OpenSSH：{error}"))?;
    #[cfg(windows)]
    let root_pid = child
        .process_id()
        .ok_or_else(|| "SSH 根进程标识不可用".to_owned())?;
    drop(pair.slave);
    let session = Arc::new(SshSession {
        writer: Mutex::new(Some(writer)),
        master: Mutex::new(Some(pair.master)),
        killer: Mutex::new(child.clone_killer()),
        #[cfg(windows)]
        shared: None,
        cancelled: AtomicBool::new(false),
        output: Mutex::new(OutputWindow::default()),
        emission: Mutex::new(()),
        output_ready: Condvar::new(),
    });
    let mut running = RunningSession {
        child: Some(child),
        session: session.clone(),
        output_thread: None,
        launch,
    };
    let registration = running.launch.register(&session);
    let (started_status, started_message) = process_started_status();
    // xterm needs the native PTY resize behavior before any console output is parsed.
    let channel_failed = registration.is_ok()
        && on_event
            .send(SshEvent::Status {
                status: started_status.to_owned(),
                message: started_message.to_owned(),
                phase: Some("process".into()),
                windows_pty: windows_pty(),
            })
            .is_err();
    let must_stop = registration.is_err() || channel_failed;
    if must_stop {
        session.cancelled.store(true, Ordering::Release);
    }
    let output_session = session.clone();
    let output_channel = on_event.clone();
    running.output_thread = Some(
        thread::Builder::new()
            .name("suterm-ssh-output".to_owned())
            .spawn(move || forward_output(reader, output_session, output_channel))
            .map_err(|error| format!("无法启动 SSH 输出任务：{error}"))?,
    );
    // Start both cleanup paths even if refresh/exit cancelled this invocation
    // while CreateProcess was running. No newly created SSH child is detached.
    thread::Builder::new()
        .name("suterm-ssh-session".to_owned())
        .spawn(move || {
            watch_session(
                running,
                logs,
                log,
                on_event,
                #[cfg(windows)]
                report,
                #[cfg(windows)]
                root_pid,
            )
        })
        .map_err(|error| format!("无法启动 SSH 会话监控：{error}"))?;
    if must_stop {
        session.stop();
    }
    registration
}

#[cfg(windows)]
struct SharedKiller(Arc<crate::ssh_shared::SharedChannel>);
#[cfg(windows)]
impl std::fmt::Debug for SharedKiller {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.debug_tuple("SharedKiller").field(&self.0.consumer).finish() }
}
#[cfg(windows)]
impl ChildKiller for SharedKiller {
    fn kill(&mut self) -> std::io::Result<()> { self.0.close(); Ok(()) }
    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> { Box::new(Self(self.0.clone())) }
}

#[cfg(windows)]
struct SharedRunning {
    session: Arc<SshSession>,
    output: Vec<thread::JoinHandle<()>>,
    launch: LaunchReservation,
}
#[cfg(windows)]
impl Drop for SharedRunning {
    fn drop(&mut self) {
        self.session.drain_output();
        self.session.stop();
        for output in self.output.drain(..) { let _ = output.join(); }
        self.launch.state.remove_active(&self.launch.id, &self.session);
    }
}


#[cfg(windows)]
fn start_session(
    sessions: SshSessions, generation: u64, session_id: String, host: SshHost,
    common_key_path: Option<String>, managed_session: Option<crate::session_recovery::ManagedSession>,
    expected_config_revision: Option<String>, expected_security_context: Option<String>, cols: u16, rows: u16, on_event: Channel<SshEvent>,
) -> Result<(), String> {
    start_session_internal(sessions, generation, session_id, host, common_key_path, managed_session,
        expected_config_revision, expected_security_context, cols, rows, on_event, None)
}

#[cfg(windows)]
fn start_session_internal(
    sessions: SshSessions, generation: u64, session_id: String, host: SshHost,
    common_key_path: Option<String>, managed_session: Option<crate::session_recovery::ManagedSession>,
    expected_config_revision: Option<String>, expected_security_context: Option<String>, cols: u16, rows: u16, on_event: Channel<SshEvent>, files: Option<crate::tool_jobs::ConnectionFiles>,
) -> Result<(), String> {
    if session_id.is_empty() || session_id.len() > 200 { return Err("SSH 会话标识无效".into()); }
    let launch = sessions.reserve(&session_id, generation)?;
    terminal_size(cols, rows)?;
    let remote_command = managed_session.as_ref().map(crate::session_recovery::managed_command).transpose()?.unwrap_or_default();
    let opened = crate::ssh_shared::open_checked(&host, common_key_path.as_deref(), expected_config_revision.as_deref(), files.as_ref(),
        &format!("终端 {}", host.ssh_alias.as_deref().unwrap_or(&host.address)), None,
        1, &remote_command, 1, ((cols as u32) << 16) | rows as u32, expected_security_context.as_deref(), || launch.check_current().is_err())?;
    let shared = opened.channel;
    let session = Arc::new(SshSession {
        writer: Mutex::new(opened.input.map(|writer| Box::new(writer) as Box<dyn Write + Send>)),
        master: Mutex::new(None), killer: Mutex::new(Box::new(SharedKiller(shared.clone()))), shared: Some(shared.clone()),
        cancelled: AtomicBool::new(false), output: Mutex::new(OutputWindow::default()), emission: Mutex::new(()), output_ready: Condvar::new(),
    });
    let mut running = SharedRunning { session: session.clone(), output: Vec::new(), launch };
    running.launch.register(&session)?;
    let _ = on_event.send(SshEvent::Transport { transport_id: shared.transport_id().into(), epoch: shared.epoch().into(), channel_id: shared.consumer, pid: shared.pid(), backend: "raw", security_context: shared.security_context(), effective_config: shared.effective_config() });
    trusted_progress(&on_event, "running", "shared-channel", "已加入共享 SSH transport，等待远端会话确认");
    for (stream, reader) in [opened.output, opened.error].into_iter().enumerate().filter_map(|(stream, reader)| reader.map(|reader| (stream, reader))) {
        let output_session = session.clone(); let output_channel = on_event.clone();
        let output_shared = shared.clone();
        running.output.push(thread::Builder::new().name("suterm-raw-output".into()).spawn(move || {
            forward_output_with_sources(Box::new(reader), output_session, output_channel, |length| output_shared.output_sources(stream, length));
        }).map_err(|e| e.to_string())?);
    }
    thread::Builder::new().name("suterm-shared-terminal".into()).spawn(move || {
        let mut final_state = "disconnected";
        let mut message = "SSH channel 已关闭".to_owned();
        loop {
            if running.session.cancelled.load(Ordering::Acquire) { message = "SSH channel 已停止".into(); break; }
            match shared.event() {
                Ok(Some(event)) => match event.op {
                    114 => { trusted_progress(&on_event, "running", "local-command", "正在执行本终端的 LocalCommand"); },
                    112 => { if event.value != 0 { status(&on_event, "running", format!("LocalCommand 退出码 {}，继续远端会话", event.value)); } },
                    102 => { if !trusted_progress(&on_event, "connected", "session-ready", "共享 SSH 会话已就绪") { running.session.stop(); } },
                    103 => { if event.value != 0 && event.value != u32::MAX { message = format!("SSH channel 已结束，退出码 {}", event.value); } break; },
                    105 => { final_state = "error"; message = format!("远端拒绝 SSH channel 请求：{}", event.text); break; },
                    _ => {},
                },
                Ok(None) => thread::sleep(Duration::from_millis(10)),
                Err(error) => {
                    final_state = if error.starts_with("[SUTERM_CONSUMER_CANCELLED]") { "disconnected" } else { "error" };
                    if final_state == "error" { trusted_progress(&on_event, "error", "transport-lost", &error); }
                    message = error; break;
                },
            }
        }
        running.session.drain_output();
        if final_state == "error" || running.session.cancelled.load(Ordering::Acquire) { shared.close(); }
        for output in running.output.drain(..) { let _ = output.join(); }
        drop(running);
        status(&on_event, final_state, message);
    }).map_err(|e| format!("无法启动共享 SSH channel 监控：{e}"))?;
    Ok(())
}

#[cfg(any(test, not(windows)))]
fn forward_output(
    reader: Box<dyn Read + Send>,
    session: Arc<SshSession>,
    channel: Channel<SshEvent>,
) {
    forward_output_with_sources(reader, session, channel, |length| Ok(vec![(length, "remote")]));
}

const OUTPUT_READ_BUFFER_BYTES: usize = 65536;
const OUTPUT_COALESCE_MAX_BYTES: usize = 65536;
const OUTPUT_COALESCE_WINDOW: Duration = Duration::from_millis(4);

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    if bytes.is_empty() {
        return String::new();
    }
    let mut out = Vec::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut chunks = bytes.chunks_exact(3);
    for chunk in &mut chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(TABLE[((n >> 18) & 0x3f) as usize]);
        out.push(TABLE[((n >> 12) & 0x3f) as usize]);
        out.push(TABLE[((n >> 6) & 0x3f) as usize]);
        out.push(TABLE[(n & 0x3f) as usize]);
    }
    match chunks.remainder() {
        [b0] => {
            let n = (*b0 as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3f) as usize]);
            out.push(TABLE[((n >> 12) & 0x3f) as usize]);
            out.push(b'=');
            out.push(b'=');
        }
        [b0, b1] => {
            let n = ((*b0 as u32) << 16) | ((*b1 as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3f) as usize]);
            out.push(TABLE[((n >> 12) & 0x3f) as usize]);
            out.push(TABLE[((n >> 6) & 0x3f) as usize]);
            out.push(b'=');
        }
        _ => {}
    }
    // SAFETY: all bytes pushed into `out` are ASCII characters from `TABLE` or `'='`.
    unsafe { String::from_utf8_unchecked(out) }
}

enum ReaderSegment {
    Data { bytes: Vec<u8>, origin: &'static str },
    Error(String),
}

fn emit_output_batch(
    session: &Arc<SshSession>,
    channel: &Channel<SshEvent>,
    bytes: &[u8],
    origin: &'static str,
) {
    if bytes.is_empty() || session.cancelled.load(Ordering::Acquire) {
        return;
    }
    let Ok(_emission) = session.emission.lock() else {
        session.stop();
        return;
    };
    let sequence = match session.reserve_output(bytes.len()) {
        Ok(Some(sequence)) => sequence,
        // Keep draining after cancellation so ConPTY can close.
        Ok(None) => return,
        Err(error) => {
            status(channel, "error", error);
            session.stop();
            return;
        }
    };
    if channel
        .send(SshEvent::Data {
            data_base64: encode_base64(bytes),
            sequence,
            origin,
        })
        .is_err()
    {
        session.stop();
    }
}

fn emit_coalesced_output(
    rx: std::sync::mpsc::Receiver<ReaderSegment>,
    session: Arc<SshSession>,
    channel: Channel<SshEvent>,
) {
    use std::sync::mpsc::{RecvTimeoutError, TryRecvError};
    use std::time::Instant;

    let mut warm_until: Option<Instant> = None;
    let mut pending: Option<ReaderSegment> = None;

    loop {
        if session.cancelled.load(Ordering::Acquire) {
            drop(pending.take());
            while rx.recv().is_ok() {}
            break;
        }

        if let Some(deadline) = warm_until {
            if pending.is_none() {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    warm_until = None;
                    continue;
                }
                match rx.recv_timeout(remaining) {
                    Ok(segment) => pending = Some(segment),
                    Err(RecvTimeoutError::Timeout) => {
                        warm_until = None;
                        continue;
                    }
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }

            match pending.take().unwrap() {
                ReaderSegment::Error(error) => {
                    if !session.cancelled.load(Ordering::Acquire) {
                        status(&channel, "error", error);
                        session.stop();
                    }
                    while rx.recv().is_ok() {}
                    break;
                }
                ReaderSegment::Data { mut bytes, origin } => {
                    if bytes.len() >= OUTPUT_COALESCE_MAX_BYTES {
                        emit_output_batch(&session, &channel, &bytes, origin);
                        warm_until = Some(Instant::now() + OUTPUT_COALESCE_WINDOW);
                        continue;
                    }
                    let batch_deadline = Instant::now() + OUTPUT_COALESCE_WINDOW;
                    loop {
                        if session.cancelled.load(Ordering::Acquire) {
                            break;
                        }
                        let remaining = batch_deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            break;
                        }
                        match rx.recv_timeout(remaining) {
                            Ok(ReaderSegment::Data { bytes: next, origin: next_origin }) => {
                                if next_origin != origin || bytes.len() + next.len() > OUTPUT_COALESCE_MAX_BYTES {
                                    pending = Some(ReaderSegment::Data { bytes: next, origin: next_origin });
                                    break;
                                }
                                bytes.extend_from_slice(&next);
                                if bytes.len() >= OUTPUT_COALESCE_MAX_BYTES {
                                    break;
                                }
                            }
                            Ok(ReaderSegment::Error(error)) => {
                                pending = Some(ReaderSegment::Error(error));
                                break;
                            }
                            Err(RecvTimeoutError::Timeout) => break,
                            Err(RecvTimeoutError::Disconnected) => {
                                emit_output_batch(&session, &channel, &bytes, origin);
                                return;
                            }
                        }
                    }
                    emit_output_batch(&session, &channel, &bytes, origin);
                    warm_until = Some(Instant::now() + OUTPUT_COALESCE_WINDOW);
                }
            }
        } else {
            let first = match pending.take() {
                Some(segment) => segment,
                None => match rx.recv() {
                    Ok(segment) => segment,
                    Err(_) => break,
                },
            };
            match first {
                ReaderSegment::Error(error) => {
                    if !session.cancelled.load(Ordering::Acquire) {
                        status(&channel, "error", error);
                        session.stop();
                    }
                    while rx.recv().is_ok() {}
                    break;
                }
                ReaderSegment::Data { mut bytes, origin } => {
                    while bytes.len() < OUTPUT_COALESCE_MAX_BYTES {
                        match rx.try_recv() {
                            Ok(ReaderSegment::Data { bytes: next, origin: next_origin }) => {
                                if next_origin != origin || bytes.len() + next.len() > OUTPUT_COALESCE_MAX_BYTES {
                                    pending = Some(ReaderSegment::Data { bytes: next, origin: next_origin });
                                    break;
                                }
                                bytes.extend_from_slice(&next);
                            }
                            Ok(ReaderSegment::Error(error)) => {
                                pending = Some(ReaderSegment::Error(error));
                                break;
                            }
                            Err(TryRecvError::Empty) => break,
                            Err(TryRecvError::Disconnected) => {
                                emit_output_batch(&session, &channel, &bytes, origin);
                                return;
                            }
                        }
                    }
                    emit_output_batch(&session, &channel, &bytes, origin);
                    warm_until = Some(Instant::now() + OUTPUT_COALESCE_WINDOW);
                }
            }
        }
    }
}

fn forward_output_with_sources(
    mut reader: Box<dyn Read + Send>,
    session: Arc<SshSession>,
    channel: Channel<SshEvent>,
    mut sources: impl FnMut(usize) -> Result<Vec<(usize, &'static str)>, String>,
) {
    let (tx, rx) = std::sync::mpsc::sync_channel::<ReaderSegment>(8);
    thread::scope(|scope| {
        let sender_session = session.clone();
        let sender_channel = channel.clone();
        scope.spawn(move || {
            emit_coalesced_output(rx, sender_session, sender_channel);
        });

        let mut buffer = vec![0u8; OUTPUT_READ_BUFFER_BYTES];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Err(error) => {
                    if !session.cancelled.load(Ordering::Acquire) {
                        let _ = tx.send(ReaderSegment::Error(format!("SSH 输出读取失败：{error}")));
                    }
                    break;
                }
                Ok(length) => {
                    let parts = match sources(length) {
                        Ok(parts) => parts,
                        Err(error) => {
                            if !session.cancelled.load(Ordering::Acquire) {
                                let _ = tx.send(ReaderSegment::Error(error));
                            }
                            break;
                        }
                    };
                    let mut offset = 0usize;
                    let mut merged_origin: Option<&'static str> = None;
                    let mut merged_start = 0usize;
                    let mut merged_len = 0usize;
                    let mut disconnected = false;
                    for (part_len, origin) in parts {
                        if part_len == 0 {
                            continue;
                        }
                        if merged_origin == Some(origin) {
                            merged_len += part_len;
                        } else {
                            if let Some(prev_origin) = merged_origin {
                                let slice = buffer[merged_start..merged_start + merged_len].to_vec();
                                if tx.send(ReaderSegment::Data { bytes: slice, origin: prev_origin }).is_err() {
                                    disconnected = true;
                                    break;
                                }
                            }
                            merged_origin = Some(origin);
                            merged_start = offset;
                            merged_len = part_len;
                        }
                        offset += part_len;
                    }
                    if disconnected {
                        break;
                    }
                    if let Some(prev_origin) = merged_origin {
                        let slice = buffer[merged_start..merged_start + merged_len].to_vec();
                        if tx.send(ReaderSegment::Data { bytes: slice, origin: prev_origin }).is_err() {
                            break;
                        }
                    }
                }
            }
        }
        drop(tx);
    });
}

#[cfg(not(windows))]
fn watch_session(
    mut running: RunningSession,
    logs: tempfile::TempDir,
    log: PathBuf,
    on_event: Channel<SshEvent>,
    #[cfg(windows)] mut report: trusted_status::Pipe,
    #[cfg(windows)] root_pid: u32,
) {
    let mut diagnostics = Diagnostics::new();
    #[cfg(not(windows))]
    let mut authenticated = false;
    #[cfg(windows)]
    let mut report_error = None;
    let result = loop {
        // Windows OpenSSH holds an exclusive handle to -E while running.
        // Read its trusted diagnostics after exit and represent the live
        // process explicitly without claiming authentication completion.
        #[cfg(not(windows))]
        {
            diagnostics.read(&log);
            if diagnostics.authenticated
                && !authenticated
                && !running.session.cancelled.load(Ordering::Acquire)
            {
                authenticated = true;
                if !status(&on_event, "connected", "SSH 认证成功") {
                    running.session.stop();
                }
            }
        }
        #[cfg(windows)]
        if !running.session.cancelled.load(Ordering::Acquire) {
            match report.poll(root_pid) {
                Ok(records) => {
                    for record in records {
                        if running.session.cancelled.load(Ordering::Acquire) {
                            break;
                        }
                        let sent = match record.kind.as_str() {
                            "auth" => trusted_progress(
                                &on_event,
                                "running",
                                "authenticated",
                                if record.detail == "control-master" {
                                    "SSH 已复用认证连接，等待主会话请求确认"
                                } else {
                                    "SSH 认证成功，等待主会话请求确认"
                                },
                            ),
                            "ready" => trusted_progress(
                                &on_event,
                                "connected",
                                "session-ready",
                                match record.detail.as_str() {
                                    "none" => "SSH 认证成功，SessionType none 已就绪",
                                    "exec" => "SSH 认证成功，远端命令请求已获准",
                                    "subsystem" => "SSH 认证成功，子系统请求已获准",
                                    _ => "SSH 认证成功，远端 Shell 请求已获准",
                                },
                            ),
                            _ => true,
                        };
                        if !sent {
                            running.session.stop();
                        }
                    }
                }
                Err(error) => {
                    report_error = Some(error);
                    running.session.stop();
                }
            }
        }
        match running.child.as_mut().unwrap().try_wait() {
            Ok(Some(exit)) => break Ok(exit),
            Err(error) => {
                running.session.stop();
                let _ = running.child.as_mut().unwrap().wait();
                break Err(error);
            }
            Ok(None) => thread::sleep(Duration::from_millis(40)),
        }
    };
    running.child.take();
    diagnostics.read(&log);
    running.close_output();
    let cancelled = running.session.cancelled.load(Ordering::Acquire);
    #[cfg(not(windows))]
    let report_error: Option<String> = None;
    let (state, message) = if let Some(error) = report_error {
        ("error", error)
    } else if cancelled {
        ("disconnected", "SSH 会话已断开".to_owned())
    } else {
        match result {
            Ok(exit) if exit.success() => ("disconnected", "远端 SSH 会话已结束".to_owned()),
            Ok(exit) => {
                let details = diagnostics.errors.join("\r\n");
                (
                    "error",
                    if details.is_empty() {
                        format!("SSH 连接结束，退出码 {}", exit.exit_code())
                    } else {
                        details
                    },
                )
            }
            Err(error) => ("error", format!("SSH 进程状态读取失败：{error}")),
        }
    };
    drop(logs);
    drop(running);
    status(&on_event, state, message);
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum SshInput {
    Text(String),
    Bytes(Vec<u8>),
}

impl SshInput {
    fn byte_len(&self) -> usize {
        match self {
            Self::Text(text) => text.len(),
            Self::Bytes(bytes) => bytes.len(),
        }
    }

    fn into_terminal_bytes(self) -> Vec<u8> {
        match self {
            Self::Text(text) => text.into_bytes(),
            Self::Bytes(bytes) => bytes,
        }
    }
}

#[tauri::command]
pub async fn ssh_write(
    state: State<'_, SshSessions>,
    session_id: String,
    data: SshInput,
    local_command_only: Option<bool>,
) -> Result<(), String> {
    if data.byte_len() > 1024 * 1024 {
        return Err("单次终端输入超过 1 MiB，请分批粘贴".to_owned());
    }
    let session = state.get(&session_id)?;
    let data = data.into_terminal_bytes();
    tauri::async_runtime::spawn_blocking(move || {
        if local_command_only.unwrap_or(false) { session.write_local_command_input(&data) }
        else { session.write_input(&data) }
    })
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn ssh_resize(
    state: State<'_, SshSessions>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let size = terminal_size(cols, rows)?;
    let session = state.get(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some(shared) = &session.shared { return shared.resize(cols, rows); }
        let master = session
            .master
            .lock()
            .map_err(|_| "SSH 终端状态不可用".to_owned())?;
        let master = master.as_ref().ok_or_else(|| "终端会话已关闭".to_owned())?;
        #[cfg(windows)]
        let result = master.resize(size.cols, size.rows);
        #[cfg(not(windows))]
        let result = master.resize(size);
        result.map_err(|error| format!("终端尺寸更新失败：{error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn ssh_signal(state: State<'_, SshSessions>, session_id: String, signal: String) -> Result<(), String> {
    let session = state.get(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some(channel) = &session.shared { return channel.signal(&signal); }
        let _ = (session, signal);
        Err("此终端引擎没有提供 SSH channel signal 能力".into())
    }).await.map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn ssh_break(state: State<'_, SshSessions>, session_id: String, duration_ms: u32) -> Result<(), String> {
    let session = state.get(&session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        if let Some(channel) = &session.shared { return channel.send_break(duration_ms); }
        let _ = (session, duration_ms);
        Err("此终端引擎没有提供 SSH channel break 能力".into())
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn ssh_disconnect(
    state: State<'_, SshSessions>,
    session_id: String,
) -> Result<(), String> {
    if let Some(session) = state.cancel(&session_id) {
        tauri::async_runtime::spawn_blocking(move || session.stop())
            .await
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_ack(
    state: State<'_, SshSessions>,
    session_id: String,
    sequence: u64,
) -> Result<(), String> {
    let Ok(session) = state.get(&session_id) else {
        // A final xterm callback can arrive after normal session cleanup.
        return Ok(());
    };
    let mut output = session
        .output
        .lock()
        .map_err(|_| "SSH 输出状态不可用".to_owned())?;
    output.acknowledge(sequence)?;
    session.output_ready.notify_all();
    Ok(())
}

#[cfg(test)]
pub(crate) fn decode_test_event_data(event: &serde_json::Value) -> Vec<u8> {
    if let Some(encoded) = event.get("dataBase64").and_then(|value| value.as_str()) {
        use base64::Engine as _;
        return base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("valid base64 in SshEvent::Data");
    }
    serde_json::from_value(event["data"].clone()).expect("valid byte array in event")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> SshHost {
        SshHost {
            id: None,
            connection_generation: None,
            address: "example.test".into(),
            port: 22,
            use_config_port: None,
            use_config_user: None,
            ssh_route: None,
            use_local_proxy: false,
            batch_probe: false,
            user: "test".into(),
            auth: None,
            key_path: None,
            ssh_alias: None,
        }
    }

    #[test]
    fn live_windows_status_reports_process_activity_explicitly() {
        let (state, message) = process_started_status();
        #[cfg(windows)]
        {
            assert_eq!(state, "running");
            assert!(message.contains("终端完成认证"));
        }
        #[cfg(not(windows))]
        assert_eq!(state, "connecting");
        assert_ne!(state, "connected");
    }

    #[test]
    fn native_pty_metadata_identifies_conpty_and_uses_the_channel_field_name() {
        let pty = windows_pty();
        #[cfg(windows)]
        {
            let native = pty.as_ref().unwrap();
            assert_eq!(native.backend, "conpty");
            assert!(native.build_number.is_some_and(|build| build >= 17763));
        }
        #[cfg(not(windows))]
        assert!(pty.is_none());

        let event = SshEvent::Status {
            status: "running".to_owned(),
            message: String::new(),
            phase: None,
            windows_pty: pty,
        };
        let tauri::ipc::InvokeResponseBody::Json(json) =
            tauri::ipc::IpcResponse::body(event).unwrap()
        else {
            panic!("status metadata must be serialized as JSON");
        };
        assert_eq!(json.contains("\"windowsPty\""), cfg!(windows));
        assert!(!json.contains("windows_pty"));
        if cfg!(windows) {
            assert!(json.contains("\"buildNumber\""));
        }
    }

    #[test]
    fn connection_arguments_configure_keepalives_for_background_stability() {
        let args: Vec<String> = connection_arguments(&host(), None)
            .unwrap()
            .into_iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"ServerAliveInterval=15".to_owned()));
        assert!(args.contains(&"ServerAliveCountMax=6".to_owned()));
        assert!(args.contains(&"TCPKeepAlive=yes".to_owned()));
    }

    #[test]
    fn builtin_batch_probe_disables_forwarding_and_local_commands() {
        let mut input=host();input.batch_probe=true;
        let args=connection_arguments(&input,None).unwrap();
        for value in ["ClearAllForwardings=yes","PermitLocalCommand=no","BatchMode=yes","StrictHostKeyChecking=yes","UpdateHostKeys=no","ForkAfterAuthentication=no"] {
            assert!(args.iter().any(|arg|arg==value),"Missing {value}");
        }
    }

    #[test]
    fn quick_ssh_can_defer_login_user_to_openssh_for_shell_and_sftp() {
        let mut host = host();
        host.user.clear();
        assert!(connection_arguments(&host, None).is_err());
        host.id = Some("quick-ssh:fixture".into());
        host.port = 2244;
        let args = connection_arguments(&host, None).unwrap();
        assert!(!args.iter().any(|arg| arg == "-l"));
        assert!(args.ends_with(&["-p".into(), "2244".into(), "example.test".into()]));
        host.use_config_port = Some(true);
        let args = connection_arguments(&host, None).unwrap();
        assert!(!args.iter().any(|arg| arg == "-p" || arg == "-l"));
        assert_eq!(args.last().unwrap(), "example.test");
        host.user = "chosen".into();
        let args = connection_arguments(&host, None).unwrap();
        assert!(!args.iter().any(|arg| arg == "-p"));
        assert!(args.ends_with(&["-l".into(), "chosen".into(), "example.test".into()]));
        host.use_config_user = Some(true);
        let args = connection_arguments(&host, None).unwrap();
        assert!(!args.iter().any(|arg| arg == "-l"));
        host.id = Some("regular-host".into());
        assert!(connection_arguments(&host, None).unwrap().iter().any(|arg| arg == "-l"));
        host.id = Some("quick-ssh:fixture".into());
        host.use_config_user = None;
        host.port = 22;
        host.use_config_port = None;
        let args = connection_arguments(&host, None).unwrap();
        assert!(args.ends_with(&["-p".into(), "22".into(), "-l".into(), "chosen".into(), "example.test".into()]));
        host.user.clear();
        host.auth = Some("dedicated".into());
        assert!(connection_arguments(&host, None).is_err());
    }

    #[test]
    fn config_alias_preserves_openssh_user_port_and_proxy_rules() {
        let mut input = host();
        input.ssh_alias = Some("configured-host".to_owned());
        input.user.clear();
        input.address.clear();
        assert!(validate_host(&input).is_ok());
        if ssh_binary().is_none() {
            return;
        }
        let directory = tempfile::tempdir().unwrap();
        let command = ssh_command(&input, None, &directory.path().join("log")).unwrap();
        let arguments: Vec<_> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(arguments.last().unwrap(), "configured-host");
        assert!(!arguments
            .iter()
            .any(|argument| argument == "-p" || argument == "-l"));
        assert!(!arguments.iter().any(|argument| argument.starts_with("Proxy")));
        input.ssh_route = Some(SshRoute::Direct);
        input.use_local_proxy = true;
        assert!(!input.uses_local_proxy());
        let direct = connection_arguments(&input, None).unwrap();
        assert!(direct.ends_with(&[
            "-o".into(), "ProxyCommand=none".into(), "-o".into(), "ProxyJump=none".into(),
            "-o".into(), "ControlPath=none".into(), "configured-host".into(),
        ]));
        for alias in ["-bad", "!bad", "bad host", "bad\noption", "user@host", "*"] {
            input.ssh_alias = Some(alias.to_owned());
            assert!(validate_host(&input).is_err());
        }
    }

    #[test]
    fn explicit_identity_mode_uses_the_form_destination_even_for_saved_config_hosts() {
        if ssh_binary().is_none() {
            return;
        }
        let mut input = host();
        input.auth = Some("dedicated".to_owned());
        input.ssh_alias = Some("configured-host".to_owned());
        let directory = tempfile::tempdir().unwrap();
        let key = directory.path().join("selected-key");
        let command = ssh_command(&input, Some(&key), &directory.path().join("log")).unwrap();
        let arguments: Vec<_> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy())
            .collect();
        assert_eq!(arguments.last().unwrap(), "example.test");
        assert!(arguments.iter().any(|argument| argument == "-p"));
        assert!(arguments.iter().any(|argument| argument == "-l"));
        assert!(!arguments
            .iter()
            .any(|argument| argument == "configured-host"));
    }

    #[test]
    fn invalid_hosts_cannot_become_options() {
        for address in [
            "-oProxyCommand=bad",
            "bad host",
            "user@host",
            "host\ncommand",
            "ssh://host",
        ] {
            let mut input = host();
            input.address = address.into();
            assert!(validate_host(&input).is_err());
        }
        let mut ipv6 = host();
        ipv6.address = "2001:db8::1".into();
        assert!(validate_host(&ipv6).is_ok());
    }

    #[test]
    fn discovery_returns_only_private_key_paths() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join("custom key"),
            "-----BEGIN OPENSSH PRIVATE KEY-----\nSYNTHETIC",
        )
        .unwrap();
        fs::write(
            directory.path().join("id_ed25519.pub"),
            "ssh-ed25519 synthetic",
        )
        .unwrap();
        fs::write(directory.path().join("config"), "Host synthetic").unwrap();
        let keys = discover_keys(directory.path()).unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].name, "custom key");
        assert!(keys[0].path.ends_with("custom key"));
    }

    #[test]
    fn selected_keys_are_required_and_isolated() {
        let mut input = host();
        input.auth = Some("dedicated".into());
        assert!(identity_path(&input, Some("unused")).is_err());
        let directory = tempfile::tempdir().unwrap();
        let key = directory.path().join("private key");
        fs::write(&key, "-----BEGIN OPENSSH PRIVATE KEY-----\nSYNTHETIC").unwrap();
        input.key_path = Some(key.to_string_lossy().into_owned());
        let selected = identity_path(&input, None).unwrap().unwrap();
        assert_eq!(selected, key);
        if ssh_binary().is_none() {
            return;
        }
        let command = ssh_command(&input, Some(&key), &directory.path().join("log")).unwrap();
        let arguments: Vec<_> = command
            .get_argv()
            .iter()
            .map(|arg| arg.to_string_lossy())
            .collect();
        for option in [
            "none",
            "IdentityAgent=none",
            "IdentitiesOnly=yes",
            "PasswordAuthentication=no",
            "KbdInteractiveAuthentication=no",
            "StrictHostKeyChecking=ask",
        ] {
            assert!(arguments.iter().any(|argument| argument == option));
        }
        assert_eq!(arguments.last().unwrap(), "example.test");
        assert!(arguments
            .iter()
            .any(|argument| argument == &format!("IdentityFile=\"{}\"", key.to_string_lossy())));
    }

    #[test]
    fn connected_requires_complete_authentication_diagnostic() {
        let mut diagnostics = Diagnostics::new();
        diagnostics.push("debug1: Connecting to test\r\nAuthenticated ");
        assert!(!diagnostics.authenticated);
        diagnostics.push("to example.test using publickey.\r\n");
        assert!(diagnostics.authenticated);
        diagnostics.push("Permission denied (publickey).\r\n");
        assert_eq!(
            diagnostics.errors.last().unwrap(),
            "Permission denied (publickey)."
        );
    }

    #[test]
    fn invalid_terminal_sizes_are_rejected() {
        assert!(terminal_size(80, 24).is_ok());
        assert!(terminal_size(0, 24).is_err());
        assert!(terminal_size(80, u16::MAX).is_err());
    }

    #[test]
    fn output_acknowledgements_are_cumulative_and_bounded() {
        let mut output = OutputWindow {
            pending: VecDeque::from([(1, 100), (2, 200), (3, 300)]),
            pending_bytes: 600,
            last_sent: 3,
            draining: false,
        };
        assert!(output.acknowledge(4).is_err());
        assert_eq!(output.pending_bytes, 600);
        output.acknowledge(2).unwrap();
        assert_eq!(output.pending_bytes, 300);
        output.acknowledge(1).unwrap();
        output.acknowledge(2).unwrap();
        assert_eq!(output.pending_bytes, 300);
        output.acknowledge(3).unwrap();
        assert_eq!(output.pending_bytes, 0);
    }

    #[derive(Debug)]
    struct TestKiller;

    impl ChildKiller for TestKiller {
        fn kill(&mut self) -> std::io::Result<()> {
            Ok(())
        }
        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
            Box::new(Self)
        }
    }

    #[test]
    fn terminal_input_accepts_utf8_text_and_preserves_all_binary_bytes() {
        use serde::de::value::{Error, SeqDeserializer, StringDeserializer};

        let text = "中文\x1b[A\x03";
        let input =
            SshInput::deserialize(StringDeserializer::<Error>::new(text.to_owned())).unwrap();
        let SshInput::Text(decoded) = input else {
            panic!("expected text input")
        };
        assert_eq!(decoded, text);

        let bytes: Vec<u8> = (0..=255).collect();
        let input =
            SshInput::deserialize(SeqDeserializer::<_, Error>::new(bytes.iter().copied())).unwrap();
        let SshInput::Bytes(decoded) = input else {
            panic!("expected binary input")
        };
        assert_eq!(decoded, bytes);
        assert!(
            SshInput::deserialize(SeqDeserializer::<_, Error>::new([256u16].into_iter())).is_err()
        );
    }

    struct CapturedInput(Arc<Mutex<Vec<u8>>>);

    impl Write for CapturedInput {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn pty_input_preserves_binary_reports_and_rejects_cancelled_sessions() {
        let session = full_output_session();
        let received = Arc::new(Mutex::new(Vec::new()));
        *session.writer.lock().unwrap() = Some(Box::new(CapturedInput(received.clone())));
        let report = [0x1b, b'[', b'M', 32, 160, 255];
        session.write_input(&report).unwrap();
        assert_eq!(*received.lock().unwrap(), report);
        session.stop();
        assert!(session.write_input(b"obsolete").is_err());
        assert_eq!(*received.lock().unwrap(), report);
    }

    #[test]
    fn local_only_input_without_local_route_never_uses_raw_writer() {
        let session = full_output_session();
        let received = Arc::new(Mutex::new(Vec::new()));
        *session.writer.lock().unwrap() = Some(Box::new(CapturedInput(received.clone())));
        session.write_local_command_input(b"\x1b[12;34R\0\xff").unwrap();
        assert!(received.lock().unwrap().is_empty());
        session.stop();
        assert!(session.write_local_command_input(b"obsolete").is_err());
    }

    fn full_output_session() -> Arc<SshSession> {
        let session = Arc::new(SshSession {
            writer: Mutex::new(None),
            master: Mutex::new(None),
            killer: Mutex::new(Box::new(TestKiller)),
            #[cfg(windows)]
            shared: None,
            cancelled: AtomicBool::new(false),
            output: Mutex::new(OutputWindow::default()),
            emission: Mutex::new(()),
            output_ready: Condvar::new(),
        });
        assert_eq!(
            session.reserve_output(OUTPUT_WINDOW_BYTES).unwrap(),
            Some(1)
        );
        session
    }

    #[test]
    fn output_waits_for_consumption_and_resumes_after_ack() {
        let session = full_output_session();
        let waiting = session.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        let task = thread::spawn(move || sender.send(waiting.reserve_output(1)).unwrap());
        assert!(receiver.recv_timeout(Duration::from_millis(30)).is_err());
        {
            let mut output = session.output.lock().unwrap();
            output.acknowledge(1).unwrap();
            session.output_ready.notify_all();
        }
        assert_eq!(
            receiver
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap(),
            Some(2)
        );
        task.join().unwrap();
    }

    #[test]
    fn cancellation_unblocks_output_without_sending_more_data() {
        let session = full_output_session();
        let waiting = session.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        let task = thread::spawn(move || sender.send(waiting.reserve_output(1)).unwrap());
        session.stop();
        assert_eq!(
            receiver
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap(),
            None
        );
        task.join().unwrap();
    }

    #[test]
    fn normal_process_exit_unblocks_final_output_without_marking_cancelled() {
        let session = full_output_session();
        let waiting = session.clone();
        let (sender, receiver) = std::sync::mpsc::channel();
        let task = thread::spawn(move || sender.send(waiting.reserve_output(1)).unwrap());
        session.drain_output();
        assert_eq!(
            receiver
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap(),
            Some(2)
        );
        assert!(!session.cancelled.load(Ordering::Acquire));
        task.join().unwrap();
    }

    #[test]
    fn shutdown_closes_the_session_registry() {
        let sessions = SshSessions::default();
        sessions
            .registry
            .lock()
            .unwrap()
            .sessions
            .insert("synthetic".into(), full_output_session());
        sessions.shutdown();
        let registry = sessions.registry.lock().unwrap();
        assert!(registry.shutting_down);
        assert!(registry.sessions.is_empty());
    }

    #[test]
    fn page_reload_cancels_old_sessions_and_allows_new_generation() {
        let sessions = SshSessions::default();
        let old_session = full_output_session();
        let old_generation = {
            let mut registry = sessions.registry.lock().unwrap();
            registry
                .sessions
                .insert("synthetic".into(), old_session.clone());
            registry.generation
        };
        sessions.reset_page();
        let registry = sessions.registry.lock().unwrap();
        assert!(registry.sessions.is_empty());
        assert!(old_session.cancelled.load(Ordering::Acquire));
        assert!(registry.check_generation(old_generation).is_err());
        assert!(registry.check_generation(registry.generation).is_ok());
    }

    #[test]
    fn page_reload_cannot_reopen_a_shutting_down_application() {
        let sessions = SshSessions::default();
        sessions.shutdown();
        sessions.reset_page();
        let registry = sessions.registry.lock().unwrap();
        assert!(registry.check_generation(registry.generation).is_err());
        assert!(registry.shutting_down);
    }

    #[test]
    fn pending_launch_reserves_its_id_before_native_process_creation() {
        let sessions = SshSessions::default();
        let generation = sessions.registry.lock().unwrap().generation;
        let launch = sessions.reserve("pending", generation).unwrap();
        assert!(sessions.reserve("pending", generation).is_err());
        assert_eq!(sessions.registry.lock().unwrap().in_flight, 1);
        drop(launch);
        assert_eq!(sessions.registry.lock().unwrap().in_flight, 0);
        let replacement = sessions.reserve("pending", generation).unwrap();
        drop(replacement);
    }

    #[test]
    fn reload_cancels_pending_launch_and_old_guard_cannot_remove_its_replacement() {
        let sessions = SshSessions::default();
        let generation = sessions.registry.lock().unwrap().generation;
        let old = sessions.reserve("same-id", generation).unwrap();
        sessions.reset_page();
        let current_generation = sessions.registry.lock().unwrap().generation;
        let current = sessions.reserve("same-id", current_generation).unwrap();
        assert!(old.check_current().is_err());
        assert!(old.register(&full_output_session()).is_err());
        drop(old);
        assert!(current.check_current().is_ok());
        assert_eq!(sessions.registry.lock().unwrap().in_flight, 1);
        drop(current);
        assert_eq!(sessions.registry.lock().unwrap().in_flight, 0);
    }

    #[test]
    fn disconnect_cancels_a_launch_that_has_not_registered_yet() {
        let sessions = SshSessions::default();
        let generation = sessions.registry.lock().unwrap().generation;
        let launch = sessions.reserve("pending", generation).unwrap();
        assert!(sessions.cancel("pending").is_none());
        assert!(launch.check_current().is_err());
        assert!(launch.register(&full_output_session()).is_err());
        drop(launch);
        assert!(sessions.shutdown_and_wait(Duration::from_millis(20)));
    }

    #[test]
    fn late_session_cleanup_cannot_remove_a_new_session_with_the_same_id() {
        let sessions = SshSessions::default();
        let old_generation = sessions.registry.lock().unwrap().generation;
        let old_launch = sessions.reserve("same-id", old_generation).unwrap();
        let old_session = full_output_session();
        old_launch.register(&old_session).unwrap();
        sessions.reset_page();
        let current_generation = sessions.registry.lock().unwrap().generation;
        let current_launch = sessions.reserve("same-id", current_generation).unwrap();
        let current_session = full_output_session();
        current_launch.register(&current_session).unwrap();
        sessions.remove_active("same-id", &old_session);
        assert!(Arc::ptr_eq(
            &sessions.get("same-id").unwrap(),
            &current_session
        ));
        drop(old_launch);
        sessions.remove_active("same-id", &current_session);
        drop(current_launch);
        assert!(sessions.shutdown_and_wait(Duration::from_millis(20)));
    }

    #[test]
    fn shutdown_does_not_wait_for_a_pending_native_launch_registry_lock() {
        let sessions = SshSessions::default();
        let generation = sessions.registry.lock().unwrap().generation;
        let launch = sessions.reserve("slow-native-launch", generation).unwrap();
        let (ready_sender, ready_receiver) = std::sync::mpsc::channel();
        let (release_sender, release_receiver) = std::sync::mpsc::channel();
        let worker = thread::spawn(move || {
            ready_sender.send(()).unwrap();
            // Model a delayed CreateProcess with the reservation alive.
            release_receiver.recv().unwrap();
            assert!(launch.register(&full_output_session()).is_err());
        });
        ready_receiver.recv().unwrap();
        let before = std::time::Instant::now();
        assert!(!sessions.shutdown_and_wait(Duration::from_millis(30)));
        assert!(before.elapsed() < Duration::from_secs(1));
        release_sender.send(()).unwrap();
        worker.join().unwrap();
        assert!(sessions.shutdown_and_wait(Duration::from_secs(1)));
    }

    #[test]
    fn cleanup_completion_waits_for_active_session_ownership() {
        let sessions = SshSessions::default();
        let generation = sessions.registry.lock().unwrap().generation;
        let launch = sessions.reserve("active", generation).unwrap();
        let session = full_output_session();
        launch.register(&session).unwrap();
        assert!(!sessions.shutdown_and_wait(Duration::from_millis(20)));
        assert!(session.cancelled.load(Ordering::Acquire));
        drop(launch);
        assert!(sessions.shutdown_and_wait(Duration::from_secs(1)));
    }

    #[test]
    fn literal_percent_and_spaces_in_identity_path_use_config_quoting() {
        if ssh_binary().is_none() {
            return;
        }
        let directory = tempfile::tempdir().unwrap();
        let key = directory.path().join("private %literal with spaces");
        let command = ssh_command(&host(), Some(&key), &directory.path().join("log")).unwrap();
        assert!(command
            .get_argv()
            .iter()
            .any(|argument| argument.to_string_lossy()
                == format!(
                    "IdentityFile=\"{}\"",
                    key.to_string_lossy().replace('%', "%%")
                )));
    }
    #[test]
    fn concurrent_raw_readers_emit_monotonic_sequences() {
        let session = full_output_session();
        *session.output.lock().unwrap() = OutputWindow::default();
        let (sender, receiver) = std::sync::mpsc::channel();
        let channel = Channel::new(move |body| { sender.send(body.deserialize::<serde_json::Value>().unwrap()).unwrap(); Ok(()) });
        let mut workers = Vec::new();
        for byte in [b'a', b'b'] {
            let session = session.clone(); let channel = channel.clone();
            workers.push(thread::spawn(move || forward_output(Box::new(std::io::Cursor::new(vec![byte; 1024 * 1024])), session, channel)));
        }
        drop(channel);
        let mut count = [0usize; 2];
        let mut expected_sequence = 0u64;
        while count[0] + count[1] < 2 * 1024 * 1024 {
            let event = receiver.recv_timeout(Duration::from_secs(3)).unwrap();
            expected_sequence += 1;
            assert_eq!(event["sequence"].as_u64(), Some(expected_sequence));
            assert_eq!(event["origin"], "remote");
            assert!(event.get("dataBase64").is_some());
            assert!(event.get("data").is_none());
            let data = decode_test_event_data(&event);
            assert!(data.len() <= OUTPUT_COALESCE_MAX_BYTES);
            for byte in data { count[usize::from(byte == b'b')] += 1; }
            session.output.lock().unwrap().acknowledge(expected_sequence).unwrap();
            session.output_ready.notify_all();
        }
        for worker in workers { worker.join().unwrap(); }
        assert_eq!(expected_sequence, 32);
        assert_eq!(count, [1024 * 1024, 1024 * 1024]);
    }

    #[test]
    fn trusted_output_source_segments_keep_ipc_bytes_and_sequence() {
        let session = full_output_session();
        *session.output.lock().unwrap() = OutputWindow::default();
        let (sender, receiver) = std::sync::mpsc::channel();
        let channel = Channel::new(move |body| { sender.send(body.deserialize::<serde_json::Value>().unwrap()).unwrap(); Ok(()) });
        let bytes = b"\x1bP1000p\x1bP1000pLOCAL_TAIL".to_vec();
        let expected = bytes.clone();
        forward_output_with_sources(Box::new(std::io::Cursor::new(bytes)), session, channel, |length| {
            assert_eq!(length, expected.len());
            Ok(vec![(7, "localCommand"), (7, "remote"), (length - 14, "localCommand")])
        });
        let mut actual = Vec::new();
        for (sequence, origin) in [(1, "localCommand"), (2, "remote"), (3, "localCommand")] {
            let event = receiver.recv_timeout(Duration::from_secs(1)).unwrap();
            assert_eq!(event["sequence"].as_u64(), Some(sequence));
            assert_eq!(event["origin"], origin);
            actual.extend(decode_test_event_data(&event));
        }
        assert_eq!(actual, expected);
    }

    #[test]
    fn base64_encoder_round_trips_all_byte_values_and_padding_boundaries() {
        use base64::Engine as _;

        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foob"), "Zm9vYg==");
        assert_eq!(encode_base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");

        let all_bytes: Vec<u8> = (0..=255).collect();
        let encoded_all = encode_base64(&all_bytes);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&encoded_all)
                .unwrap(),
            all_bytes
        );

        for len in [0, 1, 2, 3, 4, 5, 63, 64, 65, 4095, 4096, 4097, 65535, 65536] {
            let payload: Vec<u8> = (0..len)
                .map(|index| ((index * 131 + 17) & 0xff) as u8)
                .collect();
            let encoded = encode_base64(&payload);
            assert_eq!(encoded.len(), payload.len().div_ceil(3) * 4);
            assert_eq!(
                base64::engine::general_purpose::STANDARD
                    .decode(&encoded)
                    .unwrap(),
                payload,
                "length {len}"
            );
        }
    }

    #[test]
    fn forward_output_emits_first_packet_immediately_coalesces_burst_and_isolates_origins() {
        use std::collections::VecDeque;
        use std::sync::mpsc;

        struct ScriptedRead {
            rx: mpsc::Receiver<Option<(Vec<u8>, Vec<(usize, &'static str)>)>>,
            spans: Arc<Mutex<VecDeque<Vec<(usize, &'static str)>>>>,
        }

        impl Read for ScriptedRead {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                match self.rx.recv() {
                    Ok(Some((bytes, read_spans))) => {
                        assert!(bytes.len() <= buf.len());
                        buf[..bytes.len()].copy_from_slice(&bytes);
                        self.spans.lock().unwrap().push_back(read_spans);
                        Ok(bytes.len())
                    }
                    Ok(None) | Err(_) => Ok(0),
                }
            }
        }

        let session = full_output_session();
        *session.output.lock().unwrap() = OutputWindow::default();
        let ack_session = session.clone();
        let (event_tx, event_rx) = mpsc::channel();
        let channel = Channel::new(move |body| {
            let value = body.deserialize::<serde_json::Value>().unwrap();
            if value["type"] == "data" {
                let seq = value["sequence"].as_u64().unwrap();
                ack_session.output.lock().unwrap().acknowledge(seq).unwrap();
                ack_session.output_ready.notify_all();
            }
            event_tx.send(value).unwrap();
            Ok(())
        });

        let (read_tx, read_rx) = mpsc::channel();
        let spans = Arc::new(Mutex::new(VecDeque::new()));
        let reader_spans = spans.clone();
        let worker_session = session.clone();
        let worker = thread::spawn(move || {
            forward_output_with_sources(
                Box::new(ScriptedRead {
                    rx: read_rx,
                    spans: reader_spans,
                }),
                worker_session,
                channel,
                move |length| {
                    let next = spans.lock().unwrap().pop_front().unwrap();
                    let sum: usize = next.iter().map(|(len, _)| *len).sum();
                    assert_eq!(sum, length);
                    Ok(next)
                },
            );
        });

        // 1) Idle first packet is emitted immediately while ScriptedRead is still blocked waiting for more reads.
        read_tx
            .send(Some((b"KEYSTROKE".to_vec(), vec![(9, "remote")])))
            .unwrap();
        let first = event_rx.recv_timeout(Duration::from_millis(500)).unwrap();
        assert_eq!(first["type"], "data");
        assert_eq!(first["sequence"].as_u64(), Some(1));
        assert_eq!(first["origin"], "remote");
        assert_eq!(decode_test_event_data(&first), b"KEYSTROKE");

        // Let the 4ms warm window expire so we cleanly re-enter idle -> warm burst transition.
        thread::sleep(Duration::from_millis(12));

        // 2) Continuous same-origin burst coalesces multiple reads into fewer IPC events without losing a byte.
        let mut expected_burst = Vec::new();
        for index in 0..16u8 {
            let chunk = vec![b'A' + (index % 26); 512];
            expected_burst.extend_from_slice(&chunk);
            read_tx
                .send(Some((chunk, vec![(512, "remote")])))
                .unwrap();
        }
        let mut received_burst = Vec::new();
        let mut burst_events = 0usize;
        while received_burst.len() < expected_burst.len() {
            let event = event_rx.recv_timeout(Duration::from_secs(1)).unwrap();
            assert_eq!(event["type"], "data");
            assert_eq!(event["origin"], "remote");
            received_burst.extend_from_slice(&decode_test_event_data(&event));
            burst_events += 1;
        }
        assert_eq!(received_burst, expected_burst);
        assert!(
            burst_events < 16,
            "expected burst coalescing across 16 chunks, got {burst_events} events"
        );

        thread::sleep(Duration::from_millis(12));

        // 3) Intra-read adjacent identical origins merge, while localCommand <-> remote switches never cross-mix.
        read_tx
            .send(Some((
                b"LOC1LOC2REM1REM2LOC3".to_vec(),
                vec![
                    (4, "localCommand"),
                    (4, "localCommand"),
                    (4, "remote"),
                    (4, "remote"),
                    (4, "localCommand"),
                ],
            )))
            .unwrap();
        read_tx
            .send(Some((b"LOC4".to_vec(), vec![(4, "localCommand")])))
            .unwrap();
        read_tx
            .send(Some((b"REM3".to_vec(), vec![(4, "remote")])))
            .unwrap();
        read_tx.send(None).unwrap();

        let mut tail_segments: Vec<(String, Vec<u8>)> = Vec::new();
        while let Ok(event) = event_rx.recv_timeout(Duration::from_secs(1)) {
            if event["type"] == "data" {
                let origin = event["origin"].as_str().unwrap().to_owned();
                let data = decode_test_event_data(&event);
                if let Some((prev_origin, prev_bytes)) = tail_segments.last_mut() {
                    if *prev_origin == origin {
                        prev_bytes.extend_from_slice(&data);
                        continue;
                    }
                }
                tail_segments.push((origin, data));
            }
        }
        worker.join().unwrap();

        assert_eq!(
            tail_segments,
            vec![
                ("localCommand".to_owned(), b"LOC1LOC2".to_vec()),
                ("remote".to_owned(), b"REM1REM2".to_vec()),
                ("localCommand".to_owned(), b"LOC3LOC4".to_vec()),
                ("remote".to_owned(), b"REM3".to_vec()),
            ]
        );
    }

    #[test]
    #[ignore = "Requires the task-owned shared fixture"]
    #[cfg(windows)]
    fn shared_native_production_ipc_drains_large_tail() {
        use crate::tool_jobs::{ToolJobs, ToolRequest};
        let path = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
        let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let home = std::path::PathBuf::from(plan["environment"]["USERPROFILE"].as_str().unwrap());
        let config_path = home.join(".ssh/config");
        let original = std::fs::read(&config_path).unwrap();
        struct Restore(std::path::PathBuf, Vec<u8>);
        impl Drop for Restore { fn drop(&mut self) { let _ = std::fs::write(&self.0, &self.1); } }
        let _restore = Restore(config_path.clone(), original.clone());
        let command = "python3 -u -c 'import tty,os;tty.setraw(0);os.write(1,bytes(range(256))*8192+b\"SSH_FINAL_TAIL\");os._exit(0)'";
        let known = home.join(".ssh/known_hosts").to_string_lossy().replace('\\', "/");
        let key = plan["identity"].as_str().unwrap().replace('\\', "/");
        let block = format!("\nHost shared-production-tail\n HostName 127.0.0.1\n Port {}\n User {}\n IdentityFile \"{key}\"\n IdentitiesOnly yes\n UserKnownHostsFile \"{known}\"\n RemoteCommand {command}\n", plan["host"]["port"].as_u64().unwrap(), plan["host"]["user"].as_str().unwrap());
        let mut bytes = original; bytes.extend_from_slice(block.as_bytes()); std::fs::write(&config_path, bytes).unwrap();
        let mut host_json = plan["host"].clone();
        host_json["id"] = "shared-production-tail".into(); host_json["auth"] = "default".into();
        host_json["keyPath"] = serde_json::Value::Null; host_json["sshAlias"] = "shared-production-tail".into();
        let host: SshHost = serde_json::from_value(host_json).unwrap();
        let files = || crate::tool_jobs::ConnectionFiles { config: config_path.clone(), known_hosts: Some(home.join(".ssh/known_hosts")), fail_after_spawn: false };
        let held = crate::ssh_shared::open_checked(&host, None, None, Some(&files()), "tail-holder", None, 2, "sleep 60", 2, 0, None, || false).unwrap();
        let sessions = SshSessions::default();
        let (sender, receiver) = std::sync::mpsc::channel();
        let ssh_sender = sender.clone();
        let channel = Channel::new(move |body| { ssh_sender.send((true, body.deserialize::<serde_json::Value>().unwrap())).unwrap(); Ok(()) });
        start_session_internal(sessions.clone(), 0, "production-tail".into(), host.clone(), None, None, None, None, 80, 24, channel, Some(files())).unwrap();
        let tools = ToolJobs::default();
        let tool_command = "python3 -u -c 'import os,threading;p=bytes(range(256))*4096;q=bytes(reversed(range(256)))*4096;a=threading.Thread(target=os.write,args=(1,p+b\"STDOUT_FINAL\"));b=threading.Thread(target=os.write,args=(2,q+b\"STDERR_FINAL\"));a.start();b.start();a.join();b.join()'";
        tools.start_internal(ToolRequest { job_id: "production-tool-tail".into(), host, common_key_path: None, expected_config_revision: None, expected_security_context: None,
            forward: None, command: tool_command.into(), timeout_ms: Some(60_000), output_budget: 1024 * 1024, sftp: false, sftp_target: None },
            Arc::new(move |event| sender.send((false, serde_json::to_value(event).unwrap())).is_ok()), Some(files())).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let (mut ssh_bytes, mut stdout, mut stderr) = (Vec::new(), Vec::new(), Vec::new());
        let (mut ssh_sequence, mut tool_sequence) = (0, 0);
        let (mut ssh_done, mut tool_done) = (false, false);
        let mut paused = false;
        while !ssh_done || !tool_done {
            assert!(std::time::Instant::now() < deadline, "production IPC tail timed out");
            let (ssh_event, event) = receiver.recv_timeout(Duration::from_secs(3)).unwrap();
            if event["type"] == "transport" { assert_eq!(event["pid"].as_u64(), Some(held.channel.pid() as u64)); }
            if event["type"] == "data" || event["type"] == "output" {
                if !paused { paused = true; thread::sleep(Duration::from_millis(250)); }
                let sequence = event["sequence"].as_u64().unwrap();
                let expected = if ssh_event { &mut ssh_sequence } else { &mut tool_sequence };
                *expected += 1; assert_eq!(sequence, *expected);
                let data = decode_test_event_data(&event);
                if ssh_event {
                    assert_eq!(event["origin"], "remote");
                    ssh_bytes.extend_from_slice(&data);
                    if let Ok(session) = sessions.get("production-tail") { session.output.lock().unwrap().acknowledge(sequence).unwrap(); session.output_ready.notify_all(); }
                } else {
                    if event["stream"] == "stdout" { stdout.extend_from_slice(&data); } else { stderr.extend_from_slice(&data); }
                    tools.ack("production-tool-tail", sequence).unwrap();
                }
            }
            if ssh_event && event["type"] == "status" {
                assert_ne!(event["status"], "error", "{event}");
                if event["status"] == "disconnected" { ssh_done = true; }
            }
            if !ssh_event && event["type"] == "finished" { assert_eq!(event["reason"], "completed"); assert_eq!(event["exitCode"], 0); tool_done = true; }
        }
        let pattern: Vec<u8> = (0..=255).collect();
        let mut expected_ssh = pattern.repeat(8192); expected_ssh.extend_from_slice(b"SSH_FINAL_TAIL");
        let mut expected_out = pattern.repeat(4096); expected_out.extend_from_slice(b"STDOUT_FINAL");
        let mut expected_err = pattern.into_iter().rev().collect::<Vec<_>>().repeat(4096); expected_err.extend_from_slice(b"STDERR_FINAL");
        assert_eq!(ssh_bytes, expected_ssh); assert_eq!(stdout, expected_out); assert_eq!(stderr, expected_err);
        assert!(sessions.shutdown_and_wait(Duration::from_secs(5))); assert!(tools.shutdown_and_wait(Duration::from_secs(5)));
        drop(held);
        println!("production ssh_connect/tool_start IPC preserved 4 MiB plus final tails with delayed ACK and monotonic per-channel sequences");
    }

}

#[cfg(all(test,windows))]
#[path="ssh_jump_native.rs"]
mod jump_native;
