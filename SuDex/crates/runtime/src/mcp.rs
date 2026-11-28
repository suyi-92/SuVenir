use crate::credentials::{sanitize_url_for_display, validate_endpoint, SecretStore};
use crate::extensions::McpServerRecord;
use crate::sse::SseParser;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use crate::tools::{ToolExecutionOutput, ToolSpec};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use sudex_protocol::{
    McpApprovalPolicy, McpServerTestResult, McpToolInfo, McpTransportKind, OperationState,
};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{watch, Mutex as AsyncMutex};
use zeroize::Zeroizing;

pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
pub const MAX_MCP_MESSAGE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_MCP_TOOL_OUTPUT_BYTES: usize = 32 * 1024;
pub(crate) const MCP_DIRECT_TOOL_LIMIT: usize = 16;
pub(crate) type McpCatalog = BTreeMap<String, (Arc<McpServerRecord>, McpToolInfo)>;

pub(crate) fn mcp_search_spec() -> ToolSpec {
    ToolSpec {
        name: "mcp_tool_search".into(),
        description: "检索可用外部 MCP 工具，返回名称、只读属性及前八项参数定义。".into(),
        input_schema: json!({"type":"object","properties":{"query":{"type":"string"},"server_id":{"type":"string"}}}),
    }
}

pub(crate) fn mcp_call_spec() -> ToolSpec {
    ToolSpec {
        name: "mcp_tool_call".into(),
        description: "使用检索到的 MCP 工具名称及其参数调用外部工具。".into(),
        input_schema: json!({"type":"object","properties":{"tool":{"type":"string"},"arguments":{"type":"object"}},"required":["tool","arguments"]}),
    }
}

pub(crate) fn append_mcp_tool_specs(specs: &mut Vec<ToolSpec>, catalog: &McpCatalog) {
    if catalog.len() > MCP_DIRECT_TOOL_LIMIT {
        specs.extend([mcp_search_spec(), mcp_call_spec()]);
    } else {
        specs.extend(catalog.iter().map(|(name, (server, tool))| ToolSpec {
            name: name.clone(),
            description: if tool.description.trim().is_empty() {
                format!("外部 MCP Server「{}」工具 {}", server.name, tool.name)
            } else {
                format!("[MCP: {}] {}", server.name, tool.description.trim())
            },
            input_schema: tool.input_schema.clone(),
        }));
    }
}

pub(crate) fn search_mcp_tools(
    catalog: &McpCatalog,
    args: &Value,
) -> Result<ToolExecutionOutput, String> {
    let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    let server_id = args["server_id"].as_str().unwrap_or("").trim();
    let namespace = format!("mcp__{}__", sanitize_mcp_server_id(server_id));
    // Prefer a configured namespace over a legacy underscore-to-hyphen alias.
    let use_alias = server_id.contains('-') && !catalog.range(namespace.clone()..).next()
        .is_some_and(|(name, _)| name.starts_with(&namespace));
    let mut matches = Vec::new();
    for (name, (server, tool)) in catalog {
        if !server_id.is_empty() && server_id != server.id && !name.starts_with(&namespace)
            && !(use_alias && server.id.replace('_', "-") == server_id)
        {
            continue;
        }
        let searchable =
            format!("{name} {} {} {}", server.name, tool.name, tool.description).to_lowercase();
        if !query
            .split_whitespace()
            .all(|word| searchable.contains(word))
        {
            continue;
        }
        let mut entry = json!({"qualified_name":name,"server_id":server.id,"description":tool.description,
                               "read_only": tool.read_only_hint && !tool.destructive_hint});
        if matches.len() < 8 {
            entry["input_schema"] = tool.input_schema.clone();
        }
        matches.push(entry);
        if query.is_empty() && matches.len() == 20 {
            break;
        }
    }
    Ok(ToolExecutionOutput {
        operation_id: None,
        state: OperationState::Succeeded,
        output_text: json!(matches).to_string(),
        detail: Some(format!("匹配 {} 个 MCP 工具", matches.len())),
        diff_preview: None,
        exit_code: None,
        artifact_ref: None,
    })
}

pub const MAX_MCP_LIST_PAGES: usize = 10;
pub const MAX_MCP_TOOLS_PER_SERVER: usize = 200;
const MCP_INIT_TIMEOUT: Duration = Duration::from_secs(15);
const MCP_CALL_TIMEOUT: Duration = Duration::from_secs(60);
#[cfg(windows)]
const CREATE_NO_WINDOW_FLAG: u32 = 0x0800_0000;

struct AbortOnDrop(tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    pub(super) struct WinJobGuard {
        raw_handle: isize,
        attached: bool,
    }

    unsafe impl Send for WinJobGuard {}
    unsafe impl Sync for WinJobGuard {}

    impl WinJobGuard {
        pub(super) fn create_and_attach(pid: u32) -> Option<Self> {
            unsafe {
                let job = CreateJobObjectW(None, PCWSTR::null()).ok()?;
                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let limit_ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
                .is_ok();
                let mut attached = false;
                if limit_ok {
                    if let Ok(proc_handle) =
                        OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
                    {
                        attached = AssignProcessToJobObject(job, proc_handle).is_ok();
                        let _ = CloseHandle(proc_handle);
                    }
                }
                Some(Self {
                    raw_handle: job.0 as isize,
                    attached,
                })
            }
        }

        pub(super) fn terminate_now(&mut self) -> bool {
            if self.raw_handle != 0 && self.attached {
                unsafe {
                    return TerminateJobObject(HANDLE(self.raw_handle as *mut c_void), 1).is_ok();
                }
            }
            false
        }
    }

    pub(super) fn terminate_pid_fallback(pid: u32) {
        use windows::Win32::System::Threading::TerminateProcess;
        unsafe {
            if let Ok(proc_handle) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                let _ = TerminateProcess(proc_handle, 1);
                let _ = CloseHandle(proc_handle);
            }
        }
    }

    impl Drop for WinJobGuard {
        fn drop(&mut self) {
            if self.raw_handle != 0 {
                unsafe {
                    let h = HANDLE(self.raw_handle as *mut c_void);
                    if self.attached {
                        let _ = TerminateJobObject(h, 1);
                    }
                    let _ = CloseHandle(h);
                }
                self.raw_handle = 0;
            }
        }
    }
}

#[cfg(windows)]
fn resolve_windows_stdio_command_with_path(
    raw_cmd: &str,
    path_env: Option<&std::ffi::OsStr>,
) -> PathBuf {
    let raw_path = Path::new(raw_cmd);
    let has_sep = raw_cmd.contains('\\') || raw_cmd.contains('/');
    let has_ext = raw_path.extension().is_some();

    if !has_sep && !has_ext {
        if let Some(paths) = path_env {
            for dir in std::env::split_paths(paths) {
                for ext in ["exe", "cmd", "bat"] {
                    let candidate = dir.join(format!("{raw_cmd}.{ext}"));
                    if std::fs::metadata(&candidate)
                        .map(|m| m.is_file())
                        .unwrap_or(false)
                    {
                        return candidate;
                    }
                }
            }
        }
        return PathBuf::from(raw_cmd);
    }

    if has_sep && !has_ext {
        if std::fs::metadata(raw_path)
            .map(|m| m.is_file())
            .unwrap_or(false)
        {
            return raw_path.to_path_buf();
        }
        for ext in ["exe", "cmd", "bat"] {
            let mut os = raw_path.as_os_str().to_os_string();
            os.push(".");
            os.push(ext);
            let candidate = PathBuf::from(os);
            if std::fs::metadata(&candidate)
                .map(|m| m.is_file())
                .unwrap_or(false)
            {
                return candidate;
            }
        }
    }

    raw_path.to_path_buf()
}

#[cfg(windows)]
pub(crate) fn resolve_windows_stdio_command(raw_cmd: &str) -> PathBuf {
    let path_env = std::env::var_os("PATH");
    resolve_windows_stdio_command_with_path(raw_cmd, path_env.as_deref())
}

/// Sanitizes an MCP server identifier strictly into `[a-z0-9-]` with NO underscores (`_`),
/// eliminating `__` namespace boundary collisions between `<server_id>` and `<tool_name>`
/// in `mcp__<sanitized_server_id>__<tool_name>`.
pub fn sanitize_mcp_server_id(raw: &str) -> String {
    let trimmed = raw.trim();
    let is_clean = !trimmed.is_empty()
        && trimmed.len() <= 24
        && trimmed
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !trimmed.starts_with('-')
        && !trimmed.ends_with('-')
        && !trimmed.contains("--");
    if is_clean {
        return trimmed.to_string();
    }
    let mut cleaned = String::with_capacity(trimmed.len());
    let mut prev_dash = false;
    for c in trimmed.chars() {
        if c.is_ascii_alphanumeric() {
            cleaned.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            cleaned.push('-');
            prev_dash = true;
        }
    }
    let trimmed_base = cleaned.trim_matches('-');
    let hash = short_hash_6(trimmed);
    let prefix: String = if trimmed_base.is_empty() {
        "mcp".to_string()
    } else {
        trimmed_base.chars().take(16).collect()
    };
    let prefix = prefix.trim_end_matches('-');
    let final_prefix = if prefix.is_empty() { "mcp" } else { prefix };
    format!("{final_prefix}-{hash}")
}

/// Builds a collision-resistant, cross-protocol-safe MCP function name:
/// `mcp__<sanitized_server_id>__<clean_tool_name>` with guaranteed length <= 64
/// and characters strictly within `[A-Za-z0-9_-]`.
pub fn qualify_mcp_tool_name(server_id: &str, tool_name: &str) -> String {
    let sid = sanitize_mcp_server_id(server_id);
    let mut clean_tool = String::with_capacity(tool_name.len());
    let mut modified = false;
    for ch in tool_name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            clean_tool.push(ch);
        } else {
            clean_tool.push('_');
            modified = true;
        }
    }
    if clean_tool.is_empty() {
        clean_tool = "tool".into();
        modified = true;
    }

    let prefix = format!("mcp__{sid}__");
    let candidate = format!("{prefix}{clean_tool}");
    if !modified && candidate.len() <= 64 {
        return candidate;
    }

    let hash = short_hash_6(&format!("{sid}::{tool_name}"));
    let max_tool_len = 64usize.saturating_sub(prefix.len() + 1 + hash.len());
    let clipped: String = clean_tool.chars().take(max_tool_len).collect();
    let clipped = clipped.trim_end_matches('_');
    if clipped.is_empty() {
        format!("{prefix}{hash}")
    } else {
        format!("{prefix}{clipped}_{hash}")
    }
}

pub fn validate_mcp_server_record(record: &McpServerRecord) -> Result<(), String> {
    if record.name.trim().is_empty() {
        return Err("MCP Server 名称不能为空".into());
    }
    if record.id.trim().is_empty()
        || !record
            .id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
    {
        return Err("MCP Server 标识格式无效".into());
    }

    match record.transport {
        McpTransportKind::Stdio => {
            let cmd = record
                .command
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Stdio MCP Server 必须填写可执行命令 command".to_string())?;
            if cmd.contains(['\0', '\r', '\n']) {
                return Err("MCP 启动命令不能包含控制字符".into());
            }
            for arg in &record.args {
                if arg.contains(['\0', '\r', '\n']) {
                    return Err("MCP 启动参数不能包含换行或空字节".into());
                }
            }
            for (k, v) in &record.env {
                let kt = k.trim();
                if kt.is_empty() || kt.contains(['\0', '\r', '\n', '=']) {
                    return Err(format!("MCP 环境变量名无效：{k}"));
                }
                if v.contains(['\0', '\r', '\n']) {
                    return Err(format!("MCP 环境变量值包含非法控制字符：{k}"));
                }
            }
        }
        McpTransportKind::StreamableHttp => {
            let ep = record
                .endpoint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Streamable HTTP MCP Server 必须填写服务地址 endpoint".to_string())?;
            validate_endpoint(ep)?;
        }
    }
    Ok(())
}

pub fn server_config_fingerprint(record: &McpServerRecord) -> String {
    let payload = json!({
        "transport": record.transport,
        "command": record.command,
        "args": record.args,
        "env": record.env,
        "endpoint": record.endpoint,
    });
    let bytes = serde_json::to_vec(&payload).unwrap_or_default();
    let digest = Sha256::digest(&bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn describe_mcp_target_sanitized(record: &McpServerRecord) -> String {
    match record.transport {
        McpTransportKind::Stdio => {
            let cmd = record.command.as_deref().unwrap_or("");
            if record.args.is_empty() {
                format!("stdio: {cmd}")
            } else {
                let args_preview: String = record.args.join(" ").chars().take(120).collect();
                format!("stdio: {cmd} {args_preview}")
            }
        }
        McpTransportKind::StreamableHttp => {
            let ep = record
                .endpoint
                .as_deref()
                .map(sanitize_url_for_display)
                .unwrap_or_default();
            format!("Streamable HTTP: {ep}")
        }
    }
}

pub(crate) fn is_approval_free_readonly(server: &McpServerRecord, tool: &McpToolInfo) -> bool {
    tool.read_only_hint && !tool.destructive_hint && !mcp_tool_requires_approval(server, tool)
}

pub fn mcp_tool_requires_approval(server: &McpServerRecord, tool: &McpToolInfo) -> bool {
    match server.approval_policy {
        McpApprovalPolicy::AlwaysAsk => true,
        McpApprovalPolicy::ReadOnlyHintAuto => !(tool.read_only_hint && !tool.destructive_hint),
    }
}

struct ProcessKillHandle {
    #[cfg(windows)]
    job: Option<win_job::WinJobGuard>,
    #[cfg(windows)]
    pid: Option<u32>,
    terminated: bool,
}

impl ProcessKillHandle {
    fn terminate_now(&mut self) {
        if self.terminated {
            return;
        }
        self.terminated = true;
        #[cfg(windows)]
        {
            let killed_via_job = self
                .job
                .as_mut()
                .map(|j| j.terminate_now())
                .unwrap_or(false);
            if !killed_via_job {
                if let Some(pid) = self.pid {
                    win_job::terminate_pid_fallback(pid);
                }
            }
        }
    }
}

impl Drop for ProcessKillHandle {
    fn drop(&mut self) {
        self.terminate_now();
    }
}

type ActiveProcessRegistry =
    Arc<StdMutex<HashMap<u64, (String, Arc<StdMutex<ProcessKillHandle>>)>>>;

struct ActiveStdioSession {
    fingerprint: String,
    proc_id: u64,
    kill_handle: Arc<StdMutex<ProcessKillHandle>>,
    registry: ActiveProcessRegistry,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    _stderr_drain: Option<AbortOnDrop>,
    stderr_tail: Arc<StdMutex<String>>,
    next_req_id: u64,
    server_info: Option<String>,
}

impl ActiveStdioSession {
    fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    fn terminate_now(&mut self) {
        if let Ok(mut kh) = self.kill_handle.lock() {
            kh.terminate_now();
        }
        let _ = self.child.start_kill();
        if let Ok(mut reg) = self.registry.lock() {
            reg.remove(&self.proc_id);
        }
    }

    fn stderr_hint(&self) -> String {
        self.stderr_tail
            .lock()
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_default()
    }
}

impl Drop for ActiveStdioSession {
    fn drop(&mut self) {
        self.terminate_now();
    }
}

struct StdioSlot {
    session: Arc<AsyncMutex<Option<ActiveStdioSession>>>,
    force_disconnect_tx: watch::Sender<bool>,
}

#[derive(Debug)]
pub struct McpCallOutput {
    pub state: OperationState,
    pub output_text: String,
    pub detail: Option<String>,
}

pub struct McpManager {
    stdio_slots: StdMutex<HashMap<String, StdioSlot>>,
    http_sessions: StdMutex<HashMap<String, (String, String)>>,
    http_initialized: StdMutex<HashMap<String, String>>,
    active_processes: ActiveProcessRegistry,
    next_proc_id: Arc<AtomicU64>,
}

impl Default for McpManager {
    fn default() -> Self {
        Self::new()
    }
}

impl McpManager {
    pub fn new() -> Self {
        Self {
            stdio_slots: StdMutex::new(HashMap::new()),
            http_sessions: StdMutex::new(HashMap::new()),
            http_initialized: StdMutex::new(HashMap::new()),
            active_processes: Arc::new(StdMutex::new(HashMap::new())),
            next_proc_id: Arc::new(AtomicU64::new(1)),
        }
    }

    /// Synchronously terminates every active Stdio child process tree (pooled or ephemeral)
    /// belonging to `server_id` and resets HTTP session state without waiting on async locks.
    pub fn disconnect_server(&self, server_id: &str) {
        if let Ok(mut http_map) = self.http_sessions.lock() {
            http_map.remove(server_id);
        }
        if let Ok(mut init_map) = self.http_initialized.lock() {
            init_map.remove(server_id);
        }
        let removed_slot = self
            .stdio_slots
            .lock()
            .ok()
            .and_then(|mut map| map.remove(server_id));
        if let Some(ref slot) = removed_slot {
            let _ = slot.force_disconnect_tx.send(true);
        }

        // Synchronously kill ALL tracked processes for this server_id even if the async slot lock is held
        let to_kill: Vec<Arc<StdMutex<ProcessKillHandle>>> = self
            .active_processes
            .lock()
            .ok()
            .map(|mut reg| {
                let ids: Vec<u64> = reg
                    .iter()
                    .filter(|(_, (sid, _))| sid == server_id)
                    .map(|(k, _)| *k)
                    .collect();
                ids.into_iter()
                    .filter_map(|k| reg.remove(&k).map(|(_, h)| h))
                    .collect()
            })
            .unwrap_or_default();
        for handle in to_kill {
            if let Ok(mut kh) = handle.lock() {
                kh.terminate_now();
            }
        }

        if let Some(slot) = removed_slot {
            if let Ok(mut guard) = slot.session.try_lock() {
                if let Some(mut sess) = guard.take() {
                    sess.terminate_now();
                }
            }
        }
    }

    /// Synchronously terminates every live MCP Stdio process tree (pooled or ephemeral)
    /// and clears all session state without awaiting async locks.
    pub fn shutdown_all(&self) {
        if let Ok(mut http_map) = self.http_sessions.lock() {
            http_map.clear();
        }
        if let Ok(mut init_map) = self.http_initialized.lock() {
            init_map.clear();
        }
        let all_slots: Vec<StdioSlot> = self
            .stdio_slots
            .lock()
            .ok()
            .map(|mut map| map.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        for slot in &all_slots {
            let _ = slot.force_disconnect_tx.send(true);
        }

        let all_handles: Vec<Arc<StdMutex<ProcessKillHandle>>> = self
            .active_processes
            .lock()
            .ok()
            .map(|mut reg| reg.drain().map(|(_, (_, h))| h).collect())
            .unwrap_or_default();
        for handle in all_handles {
            if let Ok(mut kh) = handle.lock() {
                kh.terminate_now();
            }
        }

        for slot in all_slots {
            if let Ok(mut guard) = slot.session.try_lock() {
                if let Some(mut sess) = guard.take() {
                    sess.terminate_now();
                }
            }
        }
    }

    fn get_or_create_stdio_slot(
        &self,
        server_id: &str,
    ) -> Result<(Arc<AsyncMutex<Option<ActiveStdioSession>>>, watch::Receiver<bool>), String> {
        let mut map = self
            .stdio_slots
            .lock()
            .map_err(|_| "MCP 连接池锁异常".to_string())?;
        let slot = map.entry(server_id.to_string()).or_insert_with(|| {
            let (tx, _rx) = watch::channel(false);
            StdioSlot {
                session: Arc::new(AsyncMutex::new(None)),
                force_disconnect_tx: tx,
            }
        });
        Ok((Arc::clone(&slot.session), slot.force_disconnect_tx.subscribe()))
    }

    /// Probes an MCP server (initialize + tools/list with pagination bounds) and returns discovered tools.
    pub async fn test_and_list_tools(
        &self,
        record: &McpServerRecord,
        secrets: &dyn SecretStore,
        http: &reqwest::Client,
        http_loopback: &reqwest::Client,
    ) -> McpServerTestResult {
        let started = Instant::now();
        if let Err(err) = validate_mcp_server_record(record) {
            return McpServerTestResult {
                ok: false,
                server_id: record.id.clone(),
                latency_ms: 0,
                message: err,
                server_info: None,
                tools: Vec::new(),
                checked_at: None,
            };
        }

        let (_tx, mut cancel_rx) = watch::channel(false);
        let outcome = match record.transport {
            McpTransportKind::Stdio => {
                self.test_stdio_server(record, &mut cancel_rx).await
            }
            McpTransportKind::StreamableHttp => {
                self.test_http_server(record, secrets, http, http_loopback, &mut cancel_rx)
                    .await
            }
        };

        let latency_ms = started.elapsed().as_millis() as u64;
        match outcome {
            Ok((server_info, mut tools)) => {
                let disabled_set: HashSet<&str> =
                    record.disabled_tools.iter().map(String::as_str).collect();
                for t in &mut tools {
                    t.disabled = disabled_set.contains(t.name.as_str());
                }
                let info_suffix = server_info
                    .as_deref()
                    .map(|s| format!("（{s}）"))
                    .unwrap_or_default();
                McpServerTestResult {
                    ok: true,
                    server_id: record.id.clone(),
                    latency_ms,
                    message: format!(
                        "连接成功{info_suffix}，发现 {} 个可用工具（耗时 {latency_ms} ms）",
                        tools.len()
                    ),
                    server_info,
                    tools,
                    checked_at: None,
                }
            }
            Err(err) => McpServerTestResult {
                ok: false,
                server_id: record.id.clone(),
                latency_ms,
                message: err,
                server_info: None,
                tools: Vec::new(),
                checked_at: None,
            },
        }
    }

    pub async fn call_tool(
        &self,
        record: &McpServerRecord,
        tool_name: &str,
        arguments: &Value,
        secrets: &dyn SecretStore,
        http: &reqwest::Client,
        http_loopback: &reqwest::Client,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<McpCallOutput, String> {
        validate_mcp_server_record(record)?;
        if *cancel_rx.borrow() {
            return Ok(McpCallOutput {
                state: OperationState::Cancelled,
                output_text: "MCP 工具调用已取消".into(),
                detail: Some("用户已停止操作".into()),
            });
        }
        match record.transport {
            McpTransportKind::Stdio => {
                self.call_stdio_tool(record, tool_name, arguments, cancel_rx)
                    .await
            }
            McpTransportKind::StreamableHttp => {
                self.call_http_tool(
                    record,
                    tool_name,
                    arguments,
                    secrets,
                    http,
                    http_loopback,
                    cancel_rx,
                )
                .await
            }
        }
    }

    async fn test_stdio_server(
        &self,
        record: &McpServerRecord,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<(Option<String>, Vec<McpToolInfo>), String> {
        // Test uses an isolated connection if server is disabled (so disabled server leaves zero idle process),
        // yet still registers its child process in `active_processes` for immediate kill on shutdown/delete.
        if !record.enabled {
            let (_tx, mut dummy_rx) = watch::channel(false);
            let mut session = spawn_and_init_stdio_with_disconnect(
                record,
                &self.active_processes,
                &self.next_proc_id,
                cancel_rx,
                &mut dummy_rx,
            )
            .await?;
            let info = session.server_info.clone();
            let tools =
                list_stdio_tools_with_disconnect(&mut session, &record.id, cancel_rx, &mut dummy_rx)
                    .await;
            session.terminate_now();
            return tools.map(|list| (info, list));
        }

        let (slot_arc, mut force_rx) = self.get_or_create_stdio_slot(&record.id)?;
        let mut guard = match acquire_stdio_slot_lock(
            &slot_arc,
            MCP_INIT_TIMEOUT,
            cancel_rx,
            &mut force_rx,
        )
        .await?
        {
            SlotLockOutcome::Acquired(g) => g,
            SlotLockOutcome::UserCancelled => return Err("用户已停止操作".into()),
            SlotLockOutcome::ForceDisconnected => {
                return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
            }
        };
        if let Some(mut old) = guard.take() {
            old.terminate_now();
        }
        let mut session = spawn_and_init_stdio_with_disconnect(
            record,
            &self.active_processes,
            &self.next_proc_id,
            cancel_rx,
            &mut force_rx,
        )
        .await?;
        let info = session.server_info.clone();
        match list_stdio_tools_with_disconnect(&mut session, &record.id, cancel_rx, &mut force_rx)
            .await
        {
            Ok(tools) => {
                *guard = Some(session);
                Ok((info, tools))
            }
            Err(err) => {
                session.terminate_now();
                Err(err)
            }
        }
    }

    async fn call_stdio_tool(
        &self,
        record: &McpServerRecord,
        tool_name: &str,
        arguments: &Value,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<McpCallOutput, String> {
        let (slot_arc, mut force_rx) = self.get_or_create_stdio_slot(&record.id)?;
        let mut guard = match acquire_stdio_slot_lock(
            &slot_arc,
            MCP_CALL_TIMEOUT,
            cancel_rx,
            &mut force_rx,
        )
        .await?
        {
            SlotLockOutcome::Acquired(g) => g,
            SlotLockOutcome::UserCancelled => {
                return Ok(McpCallOutput {
                    state: OperationState::Cancelled,
                    output_text: "用户已停止操作".into(),
                    detail: Some("用户已停止操作".into()),
                });
            }
            SlotLockOutcome::ForceDisconnected => {
                return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
            }
        };
        let expected_fp = server_config_fingerprint(record);

        let needs_reconnect = match guard.as_mut() {
            Some(sess) => sess.fingerprint != expected_fp || !sess.is_alive(),
            None => true,
        };
        if needs_reconnect {
            if let Some(mut old) = guard.take() {
                old.terminate_now();
            }
            let fresh = spawn_and_init_stdio_with_disconnect(
                record,
                &self.active_processes,
                &self.next_proc_id,
                cancel_rx,
                &mut force_rx,
            )
            .await?;
            *guard = Some(fresh);
        }

        let mut attempt = 0u8;
        loop {
            let sess = guard
                .as_mut()
                .ok_or_else(|| "MCP Stdio 会话初始化失败".to_string())?;
            let req_id = sess.next_req_id;
            sess.next_req_id = sess.next_req_id.saturating_add(1);
            let req_body = json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "method": "tools/call",
                "params": {
                    "name": tool_name,
                    "arguments": if arguments.is_object() { arguments.clone() } else { json!({}) },
                }
            });

            match send_stdio_request_line(
                &mut sess.stdin,
                &req_body,
                MCP_CALL_TIMEOUT,
                cancel_rx,
                &mut force_rx,
            )
            .await
            {
                Ok(WriteRpcOutcome::Sent) => {}
                Ok(WriteRpcOutcome::UserCancelled) => {
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    return Ok(McpCallOutput {
                        state: OperationState::Cancelled,
                        output_text: "用户已停止操作，MCP 子进程已终止".into(),
                        detail: Some("用户已停止操作，MCP 子进程树已清理".into()),
                    });
                }
                Ok(WriteRpcOutcome::ForceDisconnected) => {
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
                }
                Err(write_err) if attempt == 0 && !write_err.contains("超时") => {
                    // Broken pipe before server received request: tear down and reconnect once
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    let fresh = spawn_and_init_stdio_with_disconnect(
                        record,
                        &self.active_processes,
                        &self.next_proc_id,
                        cancel_rx,
                        &mut force_rx,
                    )
                    .await
                    .map_err(|re| format!("{write_err}；重连失败：{re}"))?;
                    *guard = Some(fresh);
                    attempt += 1;
                    continue;
                }
                Err(write_err) => {
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    return Err(write_err);
                }
            }

            match read_stdio_response(
                &mut sess.stdin,
                &mut sess.stdout,
                req_id,
                MCP_CALL_TIMEOUT,
                cancel_rx,
                &mut force_rx,
            )
            .await
            {
                Ok(ReadRpcOutcome::Response(resp_val)) => {
                    return parse_mcp_call_result(resp_val);
                }
                Ok(ReadRpcOutcome::UserCancelled) => {
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    return Ok(McpCallOutput {
                        state: OperationState::Cancelled,
                        output_text: "用户已停止操作，MCP 子进程已终止".into(),
                        detail: Some("用户已停止操作，MCP 子进程树已清理".into()),
                    });
                }
                Ok(ReadRpcOutcome::ForceDisconnected) => {
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
                }
                Err(err) => {
                    let stderr_hint = sess.stderr_hint();
                    if let Some(mut old) = guard.take() {
                        old.terminate_now();
                    }
                    let detail = if stderr_hint.is_empty() {
                        err
                    } else {
                        format!("{err} (stderr: {stderr_hint})")
                    };
                    return Err(detail);
                }
            }
        }
    }

    async fn test_http_server(
        &self,
        record: &McpServerRecord,
        secrets: &dyn SecretStore,
        http: &reqwest::Client,
        http_loopback: &reqwest::Client,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<(Option<String>, Vec<McpToolInfo>), String> {
        let ep = record
            .endpoint
            .as_deref()
            .ok_or_else(|| "缺少 Streamable HTTP 地址".to_string())?;
        let validated = validate_endpoint(ep)?;
        let client = if validated.is_local_loopback {
            http_loopback
        } else {
            http
        };
        let auth_token = secrets.get_mcp_secret(&record.id)?;

        let (session_id, server_info) =
            http_initialize(client, &validated.normalized, auth_token.as_ref(), cancel_rx).await?;
        let (tools, latest_sid) = http_list_tools(
            client,
            &validated.normalized,
            &record.id,
            auth_token.as_ref(),
            session_id.as_deref(),
            cancel_rx,
        )
        .await?;

        if record.enabled {
            let fp = server_config_fingerprint(record);
            if let Ok(mut init_map) = self.http_initialized.lock() {
                init_map.insert(record.id.clone(), fp.clone());
            }
            if let Some(sid) = latest_sid.or(session_id) {
                if let Ok(mut map) = self.http_sessions.lock() {
                    map.insert(record.id.clone(), (fp, sid));
                }
            }
        }
        Ok((server_info, tools))
    }

    #[allow(clippy::too_many_arguments)]
    async fn call_http_tool(
        &self,
        record: &McpServerRecord,
        tool_name: &str,
        arguments: &Value,
        secrets: &dyn SecretStore,
        http: &reqwest::Client,
        http_loopback: &reqwest::Client,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<McpCallOutput, String> {
        let ep = record
            .endpoint
            .as_deref()
            .ok_or_else(|| "缺少 Streamable HTTP 地址".to_string())?;
        let validated = validate_endpoint(ep)?;
        let client = if validated.is_local_loopback {
            http_loopback
        } else {
            http
        };
        let auth_token = secrets.get_mcp_secret(&record.id)?;
        let fp = server_config_fingerprint(record);

        let mut session_id = self
            .http_sessions
            .lock()
            .ok()
            .and_then(|map| {
                map.get(&record.id)
                    .filter(|(stored_fp, _)| *stored_fp == fp)
                    .map(|(_, sid)| sid.clone())
            });
        let already_initialized = session_id.is_some()
            || self
                .http_initialized
                .lock()
                .ok()
                .is_some_and(|map| map.get(&record.id) == Some(&fp));

        if !already_initialized {
            let (new_sid, _) =
                http_initialize(client, &validated.normalized, auth_token.as_ref(), cancel_rx)
                    .await?;
            if let Ok(mut init_map) = self.http_initialized.lock() {
                init_map.insert(record.id.clone(), fp.clone());
            }
            if let Some(ref sid) = new_sid {
                if let Ok(mut map) = self.http_sessions.lock() {
                    map.insert(record.id.clone(), (fp.clone(), sid.clone()));
                }
            }
            session_id = new_sid;
        }

        let call_body = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": tool_name,
                "arguments": if arguments.is_object() { arguments.clone() } else { json!({}) },
            }
        });

        match http_rpc_post(
            client,
            &validated.normalized,
            auth_token.as_ref(),
            session_id.as_deref(),
            &call_body,
            Some(2),
            MCP_CALL_TIMEOUT,
            cancel_rx,
        )
        .await
        {
            Ok(HttpRpcOutcome::Cancelled) => Ok(McpCallOutput {
                state: OperationState::Cancelled,
                output_text: "用户已停止 MCP HTTP 调用".into(),
                detail: Some("用户已停止操作".into()),
            }),
            Ok(HttpRpcOutcome::Response { payload, session_id: updated_sid }) => {
                if let Some(sid) = updated_sid {
                    if let Ok(mut map) = self.http_sessions.lock() {
                        map.insert(record.id.clone(), (fp, sid));
                    }
                }
                let val = payload.ok_or_else(|| "MCP HTTP 服务端返回空响应".to_string())?;
                parse_mcp_call_result(val)
            }
            Ok(HttpRpcOutcome::SessionExpired) => {
                // Re-initialize once if the server invalidated the cached Mcp-Session-Id (HTTP 404/410)
                if let Ok(mut map) = self.http_sessions.lock() {
                    map.remove(&record.id);
                }
                if let Ok(mut init_map) = self.http_initialized.lock() {
                    init_map.remove(&record.id);
                }
                let (fresh_sid, _) =
                    http_initialize(client, &validated.normalized, auth_token.as_ref(), cancel_rx)
                        .await?;
                if let Ok(mut init_map) = self.http_initialized.lock() {
                    init_map.insert(record.id.clone(), fp.clone());
                }
                if let Some(ref sid) = fresh_sid {
                    if let Ok(mut map) = self.http_sessions.lock() {
                        map.insert(record.id.clone(), (fp.clone(), sid.clone()));
                    }
                }
                match http_rpc_post(
                    client,
                    &validated.normalized,
                    auth_token.as_ref(),
                    fresh_sid.as_deref(),
                    &call_body,
                    Some(2),
                    MCP_CALL_TIMEOUT,
                    cancel_rx,
                )
                .await?
                {
                    HttpRpcOutcome::Cancelled => Ok(McpCallOutput {
                        state: OperationState::Cancelled,
                        output_text: "用户已停止 MCP HTTP 调用".into(),
                        detail: Some("用户已停止操作".into()),
                    }),
                    HttpRpcOutcome::Response {
                        payload,
                        session_id: updated_sid,
                    } => {
                        if let Some(sid) = updated_sid {
                            if let Ok(mut map) = self.http_sessions.lock() {
                                map.insert(record.id.clone(), (fp, sid));
                            }
                        }
                        let val =
                            payload.ok_or_else(|| "MCP HTTP 服务端返回空响应".to_string())?;
                        parse_mcp_call_result(val)
                    }
                    HttpRpcOutcome::SessionExpired => {
                        Err("MCP HTTP 会话已失效，重新初始化后仍返回 404/410".into())
                    }
                }
            }
            Err(err) => Err(err),
        }
    }
}

impl Drop for McpManager {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

enum SlotLockOutcome<'a> {
    Acquired(tokio::sync::MutexGuard<'a, Option<ActiveStdioSession>>),
    UserCancelled,
    ForceDisconnected,
}

async fn acquire_stdio_slot_lock<'a>(
    slot: &'a AsyncMutex<Option<ActiveStdioSession>>,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
    force_rx: &mut watch::Receiver<bool>,
) -> Result<SlotLockOutcome<'a>, String> {
    if *cancel_rx.borrow() {
        return Ok(SlotLockOutcome::UserCancelled);
    }
    if *force_rx.borrow() {
        return Ok(SlotLockOutcome::ForceDisconnected);
    }
    tokio::select! {
        _ = wait_signal(cancel_rx) => Ok(SlotLockOutcome::UserCancelled),
        _ = wait_signal(force_rx) => Ok(SlotLockOutcome::ForceDisconnected),
        _ = tokio::time::sleep(timeout) => {
            Err(format!("等待 MCP Stdio 连接锁超时（> {}s）", timeout.as_secs()))
        }
        guard = slot.lock() => Ok(SlotLockOutcome::Acquired(guard)),
    }
}

enum WriteRpcOutcome {
    Sent,
    UserCancelled,
    ForceDisconnected,
}

enum ReadRpcOutcome {
    Response(Value),
    UserCancelled,
    ForceDisconnected,
}

async fn wait_signal(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

async fn spawn_and_init_stdio_with_disconnect(
    record: &McpServerRecord,
    registry: &ActiveProcessRegistry,
    next_proc_id: &Arc<AtomicU64>,
    cancel_rx: &mut watch::Receiver<bool>,
    force_rx: &mut watch::Receiver<bool>,
) -> Result<ActiveStdioSession, String> {
    if *cancel_rx.borrow() {
        return Err("用户已停止操作".into());
    }
    if *force_rx.borrow() {
        return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
    }

    let cmd_str = record
        .command
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Stdio MCP Server 缺少命令 command".to_string())?;

    #[cfg(windows)]
    let resolved_cmd = resolve_windows_stdio_command(cmd_str);
    #[cfg(not(windows))]
    let resolved_cmd = PathBuf::from(cmd_str);

    let mut cmd = Command::new(&resolved_cmd);
    cmd.args(&record.args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    for (k, v) in &record.env {
        cmd.env(k, v);
    }
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 MCP 子进程 `{cmd_str}`：{e}"))?;

    #[cfg(windows)]
    let pid = child.id();
    #[cfg(windows)]
    let job = pid.and_then(win_job::WinJobGuard::create_and_attach);

    let proc_id = next_proc_id.fetch_add(1, Ordering::Relaxed);
    let kill_handle = Arc::new(StdMutex::new(ProcessKillHandle {
        #[cfg(windows)]
        job,
        #[cfg(windows)]
        pid,
        terminated: false,
    }));
    if let Ok(mut reg) = registry.lock() {
        reg.insert(proc_id, (record.id.clone(), Arc::clone(&kill_handle)));
    }

    let stdin = match child.stdin.take() {
        Some(s) => s,
        None => {
            if let Ok(mut kh) = kill_handle.lock() {
                kh.terminate_now();
            }
            if let Ok(mut reg) = registry.lock() {
                reg.remove(&proc_id);
            }
            return Err("无法打开 MCP 子进程 stdin 管道".into());
        }
    };
    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            if let Ok(mut kh) = kill_handle.lock() {
                kh.terminate_now();
            }
            if let Ok(mut reg) = registry.lock() {
                reg.remove(&proc_id);
            }
            return Err("无法打开 MCP 子进程 stdout 管道".into());
        }
    };
    let stderr_tail = Arc::new(StdMutex::new(String::new()));
    let stderr_drain = child.stderr.take().map(|mut err_pipe| {
        let tail_ref = Arc::clone(&stderr_tail);
        let handle = tokio::spawn(async move {
            let mut buf = [0u8; 1024];
            while let Ok(n) = err_pipe.read(&mut buf).await {
                if n == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&buf[..n]);
                if let Ok(mut guard) = tail_ref.lock() {
                    guard.push_str(&text);
                    if guard.len() > 2048 {
                        let drop_to = guard.len() - 2048;
                        let mut boundary = drop_to;
                        while boundary < guard.len() && !guard.is_char_boundary(boundary) {
                            boundary += 1;
                        }
                        guard.drain(..boundary);
                    }
                }
            }
        });
        AbortOnDrop(handle.abort_handle())
    });

    let mut session = ActiveStdioSession {
        fingerprint: server_config_fingerprint(record),
        proc_id,
        kill_handle,
        registry: Arc::clone(registry),
        child,
        stdin,
        stdout: BufReader::new(stdout),
        _stderr_drain: stderr_drain,
        stderr_tail,
        next_req_id: 2,
        server_info: None,
    };

    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {
                "name": "SuDex",
                "version": env!("CARGO_PKG_VERSION"),
            }
        }
    });
    match send_stdio_request_line(
        &mut session.stdin,
        &init_req,
        MCP_INIT_TIMEOUT,
        cancel_rx,
        force_rx,
    )
    .await
    {
        Ok(WriteRpcOutcome::Sent) => {}
        Ok(WriteRpcOutcome::UserCancelled) => {
            session.terminate_now();
            return Err("用户已停止操作".into());
        }
        Ok(WriteRpcOutcome::ForceDisconnected) => {
            session.terminate_now();
            return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
        }
        Err(err) => {
            session.terminate_now();
            return Err(err);
        }
    }

    let init_resp = match read_stdio_response(
        &mut session.stdin,
        &mut session.stdout,
        1,
        MCP_INIT_TIMEOUT,
        cancel_rx,
        force_rx,
    )
    .await
    {
        Ok(ReadRpcOutcome::Response(v)) => v,
        Ok(ReadRpcOutcome::UserCancelled) => {
            session.terminate_now();
            return Err("用户已停止操作".into());
        }
        Ok(ReadRpcOutcome::ForceDisconnected) => {
            session.terminate_now();
            return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
        }
        Err(err) => {
            let hint = session.stderr_hint();
            session.terminate_now();
            return Err(if hint.is_empty() {
                err
            } else {
                format!("{err} (stderr: {hint})")
            });
        }
    };

    let result = extract_jsonrpc_result(&init_resp)?;
    session.server_info = parse_server_info(result);

    let initialized_note = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    match send_stdio_request_line(
        &mut session.stdin,
        &initialized_note,
        MCP_INIT_TIMEOUT,
        cancel_rx,
        force_rx,
    )
    .await
    {
        Ok(WriteRpcOutcome::Sent) => {}
        Ok(WriteRpcOutcome::UserCancelled) => {
            session.terminate_now();
            return Err("用户已停止操作".into());
        }
        Ok(WriteRpcOutcome::ForceDisconnected) => {
            session.terminate_now();
            return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
        }
        Err(err) => {
            session.terminate_now();
            return Err(err);
        }
    }

    Ok(session)
}

async fn list_stdio_tools_with_disconnect(
    session: &mut ActiveStdioSession,
    server_id: &str,
    cancel_rx: &mut watch::Receiver<bool>,
    force_rx: &mut watch::Receiver<bool>,
) -> Result<Vec<McpToolInfo>, String> {
    let mut all_tools: Vec<McpToolInfo> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();
    let mut cursor: Option<String> = None;

    for _page in 0..MAX_MCP_LIST_PAGES {
        let req_id = session.next_req_id;
        session.next_req_id = session.next_req_id.saturating_add(1);
        let params = match cursor.as_deref() {
            Some(c) => json!({ "cursor": c }),
            None => json!({}),
        };
        let req = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/list",
            "params": params,
        });
        match send_stdio_request_line(
            &mut session.stdin,
            &req,
            MCP_INIT_TIMEOUT,
            cancel_rx,
            force_rx,
        )
        .await?
        {
            WriteRpcOutcome::Sent => {}
            WriteRpcOutcome::UserCancelled => return Err("用户已停止操作".into()),
            WriteRpcOutcome::ForceDisconnected => {
                return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
            }
        }
        let resp_val = match read_stdio_response(
            &mut session.stdin,
            &mut session.stdout,
            req_id,
            MCP_INIT_TIMEOUT,
            cancel_rx,
            force_rx,
        )
        .await?
        {
            ReadRpcOutcome::Response(v) => v,
            ReadRpcOutcome::UserCancelled => return Err("用户已停止操作".into()),
            ReadRpcOutcome::ForceDisconnected => {
                return Err("MCP Server 已禁用或配置已变更，连接已重置".into());
            }
        };
        let result = extract_jsonrpc_result(&resp_val)?;
        let (page_tools, next_cursor) = parse_tools_list_page(result, server_id);
        for t in page_tools {
            if all_tools.len() >= MAX_MCP_TOOLS_PER_SERVER {
                return Ok(all_tools);
            }
            if seen_names.insert(t.name.clone()) {
                all_tools.push(t);
            }
        }
        match next_cursor {
            Some(nc) if !nc.trim().is_empty() && Some(nc.as_str()) != cursor.as_deref() => {
                cursor = Some(nc);
            }
            _ => break,
        }
    }

    Ok(all_tools)
}

async fn send_stdio_request_line(
    stdin: &mut ChildStdin,
    payload: &Value,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
    force_rx: &mut watch::Receiver<bool>,
) -> Result<WriteRpcOutcome, String> {
    if *cancel_rx.borrow() {
        return Ok(WriteRpcOutcome::UserCancelled);
    }
    if *force_rx.borrow() {
        return Ok(WriteRpcOutcome::ForceDisconnected);
    }
    let mut encoded =
        serde_json::to_string(payload).map_err(|e| format!("序列化 MCP JSON-RPC 请求失败：{e}"))?;
    encoded.push('\n');
    let write_fut = async {
        stdin
            .write_all(encoded.as_bytes())
            .await
            .map_err(|e| format!("向 MCP 子进程发送请求失败：{e}"))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("刷新 MCP 子进程输入管道失败：{e}"))?;
        Ok::<(), String>(())
    };
    tokio::select! {
        _ = wait_signal(cancel_rx) => Ok(WriteRpcOutcome::UserCancelled),
        _ = wait_signal(force_rx) => Ok(WriteRpcOutcome::ForceDisconnected),
        _ = tokio::time::sleep(timeout) => {
            Err(format!("向 MCP 子进程写入请求超时（> {}s）", timeout.as_secs()))
        }
        res = write_fut => res.map(|()| WriteRpcOutcome::Sent),
    }
}

async fn read_bounded_line(
    reader: &mut BufReader<ChildStdout>,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, String> {
    let mut line = Vec::with_capacity(256);
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|e| format!("读取 MCP 子进程输出失败：{e}"))?;
        if available.is_empty() {
            if line.is_empty() {
                return Ok(None);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if line.len().saturating_add(pos) > max_bytes {
                return Err(format!(
                    "MCP Stdio 单行消息超出安全上限 ({max_bytes} bytes)"
                ));
            }
            line.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            break;
        } else {
            if line.len().saturating_add(available.len()) > max_bytes {
                return Err(format!(
                    "MCP Stdio 单行消息超出安全上限 ({max_bytes} bytes)"
                ));
            }
            let len = available.len();
            line.extend_from_slice(available);
            reader.consume(len);
        }
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    Ok(Some(line))
}

fn trim_ascii_whitespace_bytes(mut slice: &[u8]) -> &[u8] {
    while let Some((first, rest)) = slice.split_first() {
        if first.is_ascii_whitespace() {
            slice = rest;
        } else {
            break;
        }
    }
    while let Some((last, rest)) = slice.split_last() {
        if last.is_ascii_whitespace() {
            slice = rest;
        } else {
            break;
        }
    }
    slice
}

async fn read_stdio_response(
    stdin: &mut ChildStdin,
    stdout: &mut BufReader<ChildStdout>,
    expected_id: u64,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
    force_rx: &mut watch::Receiver<bool>,
) -> Result<ReadRpcOutcome, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if *cancel_rx.borrow() {
            return Ok(ReadRpcOutcome::UserCancelled);
        }
        if *force_rx.borrow() {
            return Ok(ReadRpcOutcome::ForceDisconnected);
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Err(format!(
                "等待 MCP Stdio 响应超时（> {}s）",
                timeout.as_secs()
            ));
        }
        let remain = deadline - now;
        let line_opt = tokio::select! {
            _ = wait_signal(cancel_rx) => return Ok(ReadRpcOutcome::UserCancelled),
            _ = wait_signal(force_rx) => return Ok(ReadRpcOutcome::ForceDisconnected),
            _ = tokio::time::sleep(remain) => {
                return Err(format!("等待 MCP Stdio 响应超时（> {}s）", timeout.as_secs()));
            }
            res = read_bounded_line(stdout, MAX_MCP_MESSAGE_BYTES) => res?,
        };
        let Some(raw_bytes) = line_opt else {
            return Err("MCP Stdio 子进程在返回响应前提前退出".into());
        };
        let clean_bytes = raw_bytes
            .strip_prefix(&[0xEF, 0xBB, 0xBF])
            .unwrap_or(&raw_bytes);
        let trimmed_bytes = trim_ascii_whitespace_bytes(clean_bytes);
        if trimmed_bytes.is_empty()
            || (trimmed_bytes[0] != b'{' && trimmed_bytes[0] != b'[')
        {
            // Skip stray non-JSON diagnostic log lines (including Windows GBK / non-UTF-8 logs)
            continue;
        }
        let Ok(trimmed) = std::str::from_utf8(trimmed_bytes) else {
            continue;
        };
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        // Respond to server-initiated JSON-RPC requests (`ping` -> `{}`, unknown -> `-32601`)
        if let (Some(method), Some(req_id)) = (
            val.get("method").and_then(Value::as_str),
            val.get("id").filter(|id| !id.is_null()),
        ) {
            let reply = if method == "ping" {
                json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {}
                })
            } else {
                json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32601,
                        "message": format!("Method not found: {method}")
                    }
                })
            };
            let reply_remain = deadline.saturating_duration_since(tokio::time::Instant::now());
            let reply_timeout = reply_remain.max(Duration::from_millis(500));
            match send_stdio_request_line(stdin, &reply, reply_timeout, cancel_rx, force_rx)
                .await?
            {
                WriteRpcOutcome::Sent => continue,
                WriteRpcOutcome::UserCancelled => return Ok(ReadRpcOutcome::UserCancelled),
                WriteRpcOutcome::ForceDisconnected => {
                    return Ok(ReadRpcOutcome::ForceDisconnected);
                }
            }
        }

        if let Some(matched) = find_matching_jsonrpc_message(&val, expected_id) {
            return Ok(ReadRpcOutcome::Response(matched));
        }
    }
}

enum HttpRpcOutcome {
    Response {
        payload: Option<Value>,
        session_id: Option<String>,
    },
    SessionExpired,
    Cancelled,
}

fn validate_mcp_session_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || !trimmed.bytes().all(|b| (0x21..=0x7E).contains(&b))
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn redact_secret(text: &str, secret: Option<&Zeroizing<String>>) -> String {
    let Some(tok) = secret else {
        return text.to_string();
    };
    let needle = tok.as_str().trim();
    if needle.is_empty() {
        return text.to_string();
    }
    text.replace(needle, "<redacted>")
}

async fn http_initialize(
    client: &reqwest::Client,
    endpoint: &str,
    auth_token: Option<&Zeroizing<String>>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<(Option<String>, Option<String>), String> {
    let init_body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {
                "name": "SuDex",
                "version": env!("CARGO_PKG_VERSION"),
            }
        }
    });
    let outcome = http_rpc_post(
        client,
        endpoint,
        auth_token,
        None,
        &init_body,
        Some(1),
        MCP_INIT_TIMEOUT,
        cancel_rx,
    )
    .await?;

    let (payload, session_id) = match outcome {
        HttpRpcOutcome::Response {
            payload,
            session_id,
        } => (payload, session_id),
        HttpRpcOutcome::SessionExpired => {
            return Err("MCP HTTP initialize 返回 404/410，请核对服务地址".into());
        }
        HttpRpcOutcome::Cancelled => return Err("MCP HTTP 初始化已取消".into()),
    };
    let val = payload.ok_or_else(|| "MCP HTTP initialize 返回空响应".to_string())?;
    let result = extract_jsonrpc_result(&val)?;
    let server_info = parse_server_info(result);

    // Best-effort `notifications/initialized` per Streamable HTTP spec (202 Accepted or empty 200)
    let note_body = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let _ = http_rpc_post(
        client,
        endpoint,
        auth_token,
        session_id.as_deref(),
        &note_body,
        None,
        Duration::from_secs(5),
        cancel_rx,
    )
    .await;

    Ok((session_id, server_info))
}

async fn http_list_tools(
    client: &reqwest::Client,
    endpoint: &str,
    server_id: &str,
    auth_token: Option<&Zeroizing<String>>,
    session_id: Option<&str>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<(Vec<McpToolInfo>, Option<String>), String> {
    let mut all_tools: Vec<McpToolInfo> = Vec::new();
    let mut seen_names: HashSet<String> = HashSet::new();
    let mut cursor: Option<String> = None;
    let mut active_sid = session_id.map(str::to_string);

    for page in 0..MAX_MCP_LIST_PAGES {
        let req_id = 10u64 + page as u64;
        let params = match cursor.as_deref() {
            Some(c) => json!({ "cursor": c }),
            None => json!({}),
        };
        let body = json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/list",
            "params": params,
        });
        let resp = match http_rpc_post(
            client,
            endpoint,
            auth_token,
            active_sid.as_deref(),
            &body,
            Some(req_id),
            MCP_INIT_TIMEOUT,
            cancel_rx,
        )
        .await?
        {
            HttpRpcOutcome::Response {
                payload,
                session_id: next_sid,
            } => {
                if let Some(ns) = next_sid {
                    active_sid = Some(ns);
                }
                payload.ok_or_else(|| "MCP HTTP tools/list 返回空响应".to_string())?
            }
            HttpRpcOutcome::SessionExpired => {
                return Err("MCP HTTP 会话在拉取工具列表时失效".into());
            }
            HttpRpcOutcome::Cancelled => return Err("拉取 MCP 工具列表已取消".into()),
        };

        let result = extract_jsonrpc_result(&resp)?;
        let (page_tools, next_cursor) = parse_tools_list_page(result, server_id);
        for t in page_tools {
            if all_tools.len() >= MAX_MCP_TOOLS_PER_SERVER {
                return Ok((all_tools, active_sid));
            }
            if seen_names.insert(t.name.clone()) {
                all_tools.push(t);
            }
        }
        match next_cursor {
            Some(nc) if !nc.trim().is_empty() && Some(nc.as_str()) != cursor.as_deref() => {
                cursor = Some(nc);
            }
            _ => break,
        }
    }
    Ok((all_tools, active_sid))
}

#[allow(clippy::too_many_arguments)]
async fn http_rpc_post(
    client: &reqwest::Client,
    endpoint: &str,
    auth_token: Option<&Zeroizing<String>>,
    session_id: Option<&str>,
    body: &Value,
    expected_id: Option<u64>,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<HttpRpcOutcome, String> {
    if *cancel_rx.borrow() {
        return Ok(HttpRpcOutcome::Cancelled);
    }

    let safe_url = sanitize_url_for_display(endpoint);
    let body_bytes =
        serde_json::to_vec(body).map_err(|e| format!("序列化 MCP HTTP 请求失败：{e}"))?;

    let mut req = client
        .post(endpoint)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", MCP_PROTOCOL_VERSION)
        .body(body_bytes);
    if let Some(sid) = session_id {
        req = req.header("Mcp-Session-Id", sid);
    }
    if let Some(tok) = auth_token {
        req = req.header("Authorization", format!("Bearer {}", tok.as_str()));
    }

    let deadline = tokio::time::Instant::now() + timeout;
    let mut resp = tokio::select! {
        _ = wait_signal(cancel_rx) => return Ok(HttpRpcOutcome::Cancelled),
        _ = tokio::time::sleep_until(deadline) => {
            return Err(format!("请求 MCP 服务 {safe_url} 超时（> {}s）", timeout.as_secs()));
        }
        res = req.send() => {
            res.map_err(|e| format!("连接 MCP 服务 {safe_url} 失败：{}", e.without_url()))?
        }
    };

    let status = resp.status();
    let returned_sid = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .and_then(validate_mcp_session_id);
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if (status.as_u16() == 404 || status.as_u16() == 410) && session_id.is_some() {
        return Ok(HttpRpcOutcome::SessionExpired);
    }

    // Immediate return for notification requests or HTTP 202 Accepted without waiting for body EOF
    if status.is_success() && (expected_id.is_none() || status.as_u16() == 202) {
        return Ok(HttpRpcOutcome::Response {
            payload: None,
            session_id: returned_sid,
        });
    }

    // True streaming chunk-by-chunk SSE parsing: return immediately upon matching JSON-RPC id
    if status.is_success() && content_type.contains("text/event-stream") {
        let target_id = expected_id.unwrap();
        let mut parser = SseParser::with_limits(MAX_MCP_MESSAGE_BYTES, MAX_MCP_MESSAGE_BYTES);
        let mut total_bytes = 0usize;
        let mut last_error_json: Option<Value> = None;

        loop {
            if *cancel_rx.borrow() {
                return Ok(HttpRpcOutcome::Cancelled);
            }
            let chunk_opt = tokio::select! {
                _ = wait_signal(cancel_rx) => return Ok(HttpRpcOutcome::Cancelled),
                _ = tokio::time::sleep_until(deadline) => {
                    return Err(format!("读取 MCP 服务 {safe_url} SSE 响应超时（> {}s）", timeout.as_secs()));
                }
                c = resp.chunk() => {
                    c.map_err(|e| format!("读取 MCP 服务 {safe_url} SSE 响应流失败：{}", e.without_url()))?
                }
            };
            let Some(chunk) = chunk_opt else {
                break;
            };
            total_bytes = total_bytes.saturating_add(chunk.len());
            if total_bytes > MAX_MCP_MESSAGE_BYTES {
                return Err(format!(
                    "MCP HTTP SSE 响应流超出安全上限 ({MAX_MCP_MESSAGE_BYTES} bytes)"
                ));
            }
            let events = parser.push_bytes(&chunk)?;
            for ev in events {
                let trimmed = ev.data.trim();
                if trimmed.is_empty() || trimmed == "[DONE]" {
                    continue;
                }
                if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                    if let Some(matched) = find_matching_jsonrpc_message(&val, target_id) {
                        return Ok(HttpRpcOutcome::Response {
                            payload: Some(matched),
                            session_id: returned_sid,
                        });
                    }
                    if val.get("error").is_some() {
                        last_error_json = Some(val);
                    }
                }
            }
        }

        for ev in parser.finish()? {
            let trimmed = ev.data.trim();
            if trimmed.is_empty() || trimmed == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                if let Some(matched) = find_matching_jsonrpc_message(&val, target_id) {
                    return Ok(HttpRpcOutcome::Response {
                        payload: Some(matched),
                        session_id: returned_sid,
                    });
                }
                if val.get("error").is_some() {
                    last_error_json = Some(val);
                }
            }
        }

        if let Some(fallback) = last_error_json {
            return Ok(HttpRpcOutcome::Response {
                payload: Some(fallback),
                session_id: returned_sid,
            });
        }
        return Err(format!(
            "MCP SSE 响应中未找到匹配 id={target_id} 的 JSON-RPC 消息"
        ));
    }

    let mut collected = Vec::new();
    loop {
        if *cancel_rx.borrow() {
            return Ok(HttpRpcOutcome::Cancelled);
        }
        let chunk_opt = tokio::select! {
            _ = wait_signal(cancel_rx) => return Ok(HttpRpcOutcome::Cancelled),
            _ = tokio::time::sleep_until(deadline) => {
                return Err(format!("读取 MCP 服务 {safe_url} 响应超时（> {}s）", timeout.as_secs()));
            }
            c = resp.chunk() => {
                c.map_err(|e| format!("读取 MCP 服务 {safe_url} 响应流失败：{}", e.without_url()))?
            }
        };
        let Some(chunk) = chunk_opt else {
            break;
        };
        if collected.len().saturating_add(chunk.len()) > MAX_MCP_MESSAGE_BYTES {
            return Err(format!(
                "MCP HTTP 响应体超出安全上限 ({MAX_MCP_MESSAGE_BYTES} bytes)"
            ));
        }
        collected.extend_from_slice(&chunk);
    }

    if !status.is_success() {
        if status.as_u16() == 401 || status.as_u16() == 403 {
            return Err(format!(
                "MCP 服务 {safe_url} 鉴权失败（HTTP {}），请检查 Bearer Token 配置",
                status.as_u16()
            ));
        }
        let raw_preview = String::from_utf8_lossy(&collected);
        let redacted = redact_secret(raw_preview.trim(), auth_token);
        let snippet: String = redacted.chars().take(240).collect();
        let detail = if snippet.is_empty() {
            format!("HTTP {}", status.as_u16())
        } else {
            format!("HTTP {}：{snippet}", status.as_u16())
        };
        return Err(format!("MCP 服务 {safe_url} 返回错误（{detail}）"));
    }

    if collected.is_empty() {
        return Ok(HttpRpcOutcome::Response {
            payload: None,
            session_id: returned_sid,
        });
    }

    let target_id = expected_id.unwrap();
    let parsed: Value = serde_json::from_slice(&collected)
        .map_err(|e| format!("解析 MCP JSON 响应失败：{e}"))?;
    let matched = find_matching_jsonrpc_message(&parsed, target_id)
        .or_else(|| parsed.get("error").map(|_| parsed.clone()))
        .ok_or_else(|| format!("MCP JSON 响应中未找到匹配 id={target_id} 的消息"))?;
    Ok(HttpRpcOutcome::Response {
        payload: Some(matched),
        session_id: returned_sid,
    })
}

fn jsonrpc_id_matches(val: &Value, expected_id: u64) -> bool {
    match val.get("id") {
        Some(Value::Number(n)) => n.as_u64() == Some(expected_id),
        Some(Value::String(s)) => s.parse::<u64>().ok() == Some(expected_id),
        _ => false,
    }
}

fn find_matching_jsonrpc_message(val: &Value, expected_id: u64) -> Option<Value> {
    if val.is_object() {
        if jsonrpc_id_matches(val, expected_id)
            && (val.get("result").is_some() || val.get("error").is_some())
        {
            return Some(val.clone());
        }
        return None;
    }
    if let Some(arr) = val.as_array() {
        for item in arr {
            if item.is_object()
                && jsonrpc_id_matches(item, expected_id)
                && (item.get("result").is_some() || item.get("error").is_some())
            {
                return Some(item.clone());
            }
        }
    }
    None
}

fn extract_jsonrpc_result(resp: &Value) -> Result<&Value, String> {
    if let Some(err) = resp.get("error") {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(-1);
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("未知 MCP JSON-RPC 错误");
        return Err(format!("MCP 服务端报错 (code={code})：{msg}"));
    }
    resp.get("result")
        .ok_or_else(|| "MCP JSON-RPC 响应缺少 result 字段".to_string())
}

fn parse_server_info(result: &Value) -> Option<String> {
    let info = result.get("serverInfo")?;
    let name = info.get("name").and_then(Value::as_str)?.trim();
    if name.is_empty() {
        return None;
    }
    let version = info
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    Some(match version {
        Some(v) => format!("{name} {v}"),
        None => name.to_string(),
    })
}

pub fn normalize_mcp_input_schema(raw: Option<&Value>) -> Value {
    let mut map = match raw {
        Some(Value::Object(obj)) => obj.clone(),
        _ => serde_json::Map::new(),
    };
    if map.get("type").and_then(Value::as_str) != Some("object") {
        map.insert("type".into(), json!("object"));
    }
    if !map.get("properties").is_some_and(Value::is_object) {
        map.insert("properties".into(), json!({}));
    }
    let mut schema = Value::Object(map);
    schema.sort_all_objects();
    schema
}

fn parse_tools_list_page(result: &Value, server_id: &str) -> (Vec<McpToolInfo>, Option<String>) {
    let mut out = Vec::new();
    if let Some(arr) = result.get("tools").and_then(Value::as_array) {
        for raw in arr {
            let Some(name) = raw
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let description = raw
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let input_schema = normalize_mcp_input_schema(
                raw.get("inputSchema").or_else(|| raw.get("input_schema")),
            );
            let annotations = raw.get("annotations");
            let read_only_hint = annotations
                .and_then(|a| a.get("readOnlyHint").or_else(|| a.get("read_only_hint")))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let destructive_hint = annotations
                .and_then(|a| {
                    a.get("destructiveHint")
                        .or_else(|| a.get("destructive_hint"))
                })
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let qualified_name = qualify_mcp_tool_name(server_id, name);
            out.push(McpToolInfo {
                name: name.to_string(),
                qualified_name,
                description,
                input_schema,
                read_only_hint,
                destructive_hint,
                disabled: false,
            });
        }
    }
    let next_cursor = result
        .get("nextCursor")
        .or_else(|| result.get("next_cursor"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    (out, next_cursor)
}

fn parse_mcp_call_result(resp: Value) -> Result<McpCallOutput, String> {
    let result = extract_jsonrpc_result(&resp)?;
    let is_error = result
        .get("isError")
        .or_else(|| result.get("is_error"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let mut parts: Vec<String> = Vec::new();
    if let Some(content_arr) = result.get("content").and_then(Value::as_array) {
        for block in content_arr {
            let btype = block.get("type").and_then(Value::as_str).unwrap_or("");
            match btype {
                "text" => {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        parts.push(t.to_string());
                    }
                }
                "resource" => {
                    if let Some(res) = block.get("resource") {
                        let uri = res.get("uri").and_then(Value::as_str).unwrap_or("resource");
                        if let Some(txt) = res.get("text").and_then(Value::as_str) {
                            parts.push(format!("[资源 {uri}]\n{txt}"));
                        } else {
                            parts.push(format!("[资源 {uri}]"));
                        }
                    }
                }
                "image" => {
                    let mime = block
                        .get("mimeType")
                        .and_then(Value::as_str)
                        .unwrap_or("image/*");
                    parts.push(format!("[MCP 返回图片内容: {mime}]"));
                }
                _ => {
                    if let Ok(serialized) = serde_json::to_string(block) {
                        parts.push(serialized);
                    }
                }
            }
        }
    }

    let raw_text = if !parts.is_empty() {
        parts.join("\n")
    } else if let Some(structured) = result.get("structuredContent") {
        serde_json::to_string_pretty(structured).unwrap_or_default()
    } else {
        serde_json::to_string_pretty(result).unwrap_or_default()
    };

    let clipped = truncate_utf8_bytes(
        &raw_text,
        MAX_MCP_TOOL_OUTPUT_BYTES,
        "\n...[MCP 工具输出超过 32 KiB 上限，已截断]",
    );
    let preview: String = clipped.chars().take(160).collect();
    let detail = if preview.trim().is_empty() {
        Some(if is_error {
            "MCP 工具返回错误".into()
        } else {
            "执行成功".into()
        })
    } else {
        Some(preview)
    };

    Ok(McpCallOutput {
        state: if is_error {
            OperationState::Failed
        } else {
            OperationState::Succeeded
        },
        output_text: clipped,
        detail,
    })
}

fn short_hash_6(raw: &str) -> String {
    let digest = Sha256::digest(raw.as_bytes());
    format!("{:02x}{:02x}{:02x}", digest[0], digest[1], digest[2])
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize, suffix: &str) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::MemorySecretStore;
    use std::collections::BTreeMap;
    use tempfile::TempDir;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    #[test]
    fn mcp_approval_policy_only_auto_allows_readonly_non_destructive_when_opted_in() {
        let mut srv = McpServerRecord {
            id: "demo".into(),
            name: "Demo".into(),
            transport: McpTransportKind::Stdio,
            enabled: true,
            command: Some("node".into()),
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: None,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };
        let ro_safe = McpToolInfo {
            name: "read".into(),
            qualified_name: "mcp__demo__read".into(),
            description: "".into(),
            input_schema: json!({"type":"object"}),
            read_only_hint: true,
            destructive_hint: false,
            disabled: false,
        };
        let ro_destructive = McpToolInfo {
            read_only_hint: true,
            destructive_hint: true,
            ..ro_safe.clone()
        };
        let unknown_tool = McpToolInfo {
            read_only_hint: false,
            destructive_hint: false,
            ..ro_safe.clone()
        };

        // AlwaysAsk requires approval for every tool
        assert!(mcp_tool_requires_approval(&srv, &ro_safe));
        assert!(mcp_tool_requires_approval(&srv, &ro_destructive));
        assert!(mcp_tool_requires_approval(&srv, &unknown_tool));

        // ReadOnlyHintAuto ONLY skips prompt when read_only_hint && !destructive_hint
        srv.approval_policy = McpApprovalPolicy::ReadOnlyHintAuto;
        assert!(!mcp_tool_requires_approval(&srv, &ro_safe));
        assert!(mcp_tool_requires_approval(&srv, &ro_destructive));
        assert!(mcp_tool_requires_approval(&srv, &unknown_tool));
    }

    #[test]
    fn qualify_mcp_tool_name_enforces_namespace_charset_and_64_char_limit() {
        let q1 = qualify_mcp_tool_name("docs-local", "search_docs");
        assert_eq!(q1, "mcp__docs-local__search_docs");
        assert!(q1.len() <= 64);

        let long_tool = "very_long_tool_name_exceeding_sixty_four_characters_total_when_combined";
        let q2 = qualify_mcp_tool_name("my-very-long-mcp-server-identifier-here", long_tool);
        assert!(q2.starts_with("mcp__"));
        assert!(q2.len() <= 64);
        assert!(q2
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));

        let q_space = qualify_mcp_tool_name("srv", "tool with space");
        assert!(q_space.starts_with("mcp__srv__"));
        assert!(q_space
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));

        // Prevent `__` boundary collision between server_id and tool_name
        assert_ne!(
            qualify_mcp_tool_name("foo", "bar__baz"),
            qualify_mcp_tool_name("foo__bar", "baz")
        );
        assert_ne!(
            qualify_mcp_tool_name("foo_bar", "baz"),
            qualify_mcp_tool_name("foo-bar", "baz")
        );
        assert!(!sanitize_mcp_server_id("foo__bar_baz").contains('_'));

        // Empty or non-object inputSchema is normalized with `type: "object"` and `properties: {}`
        let norm_empty = normalize_mcp_input_schema(Some(&json!({})));
        assert_eq!(norm_empty["type"], "object");
        assert!(norm_empty["properties"].is_object());
        let norm_null = normalize_mcp_input_schema(None);
        assert_eq!(norm_null["type"], "object");
        assert!(norm_null["properties"].is_object());
    }

    #[tokio::test]
    async fn stdio_mcp_mock_server_handles_init_list_call_and_cancel_kill() {
        let dir = TempDir::new().unwrap();
        let script_path = dir.path().join("mock_mcp.mjs");
        let script = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write('non-json diagnostic line to ignore\n');
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'MockStdioMcp', version: '1.0.0' },
        capabilities: { tools: {} }
      }
    }) + '\n');
  } else if (msg.method === 'tools/list') {
    if (!msg.params?.cursor) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [{
            name: 'echo_ro',
            description: 'Read-only echo tool',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
            annotations: { readOnlyHint: true, destructiveHint: false }
          }],
          nextCursor: 'page-2'
        }
      }) + '\n');
    } else {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [{
            name: 'slow_op',
            description: 'Sleeps until killed',
            inputSchema: { type: 'object', properties: {} },
            annotations: { readOnlyHint: false, destructiveHint: true }
          }]
        }
      }) + '\n');
    }
  } else if (msg.method === 'tools/call') {
    if (msg.params?.name === 'echo_ro') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: 'ECHO:' + (msg.params.arguments?.text ?? '') }],
          isError: false
        }
      }) + '\n');
    } else if (msg.params?.name === 'slow_op') {
      setTimeout(() => {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { content: [{ type: 'text', text: 'late' }], isError: false }
        }) + '\n');
      }, 30000);
    }
  }
});
"#;
        std::fs::write(&script_path, script).unwrap();

        let record = McpServerRecord {
            id: "mock-stdio".into(),
            name: "Mock Stdio".into(),
            transport: McpTransportKind::Stdio,
            enabled: true,
            command: Some("node".into()),
            args: vec![script_path.to_string_lossy().to_string()],
            env: BTreeMap::new(),
            endpoint: None,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };

        let secrets = MemorySecretStore::new();
        let http = reqwest::Client::builder().https_only(true).build().unwrap();
        let http_loopback = reqwest::Client::builder().no_proxy().build().unwrap();
        let mgr = McpManager::new();

        // 1. Test & paginated tools/list
        let test_res = mgr
            .test_and_list_tools(&record, &secrets, &http, &http_loopback)
            .await;
        assert!(test_res.ok, "expected ok, got: {}", test_res.message);
        assert_eq!(test_res.server_info.as_deref(), Some("MockStdioMcp 1.0.0"));
        assert_eq!(test_res.tools.len(), 2);
        assert_eq!(test_res.tools[0].name, "echo_ro");
        assert!(test_res.tools[0].read_only_hint);
        assert!(!test_res.tools[0].destructive_hint);
        assert_eq!(test_res.tools[1].name, "slow_op");
        assert!(test_res.tools[1].destructive_hint);

        // 2. Call echo_ro reusing pooled session
        let (_cancel_tx, mut cancel_rx) = watch::channel(false);
        let call_res = mgr
            .call_tool(
                &record,
                "echo_ro",
                &json!({ "text": "hello-mcp" }),
                &secrets,
                &http,
                &http_loopback,
                &mut cancel_rx,
            )
            .await
            .unwrap();
        assert_eq!(call_res.state, OperationState::Succeeded);
        assert_eq!(call_res.output_text, "ECHO:hello-mcp");

        // 3. Call slow_op and cancel mid-flight -> returns Cancelled rapidly and tears down session
        let (slow_tx, mut slow_rx) = watch::channel(false);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(120)).await;
            let _ = slow_tx.send(true);
        });
        let started = Instant::now();
        let cancelled = mgr
            .call_tool(
                &record,
                "slow_op",
                &json!({}),
                &secrets,
                &http,
                &http_loopback,
                &mut slow_rx,
            )
            .await
            .unwrap();
        assert_eq!(cancelled.state, OperationState::Cancelled);
        assert!(started.elapsed() < Duration::from_secs(3));

        mgr.shutdown_all();
    }

    #[tokio::test]
    async fn streamable_http_mock_handles_bearer_token_session_id_json_and_sse_responses() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let header_end;
                loop {
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        header_end = None;
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        break;
                    }
                }
                let Some(h_end) = header_end else {
                    continue;
                };
                let header_str = String::from_utf8_lossy(&raw[..h_end]).to_string();
                let content_len: usize = header_str
                    .lines()
                    .find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            v.trim().parse().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                while raw.len() < h_end + content_len {
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }

                // Require Bearer token
                let has_auth = header_str
                    .lines()
                    .any(|l| l.to_ascii_lowercase().contains("authorization: bearer tok-secret-42"));
                if !has_auth {
                    let resp = "HTTP/1.1 401 Unauthorized\r\nContent-Length: 12\r\nConnection: close\r\n\r\nunauthorized";
                    let _ = stream.write_all(resp.as_bytes()).await;
                    continue;
                }

                let body_val: Value =
                    serde_json::from_slice(&raw[h_end..h_end + content_len]).unwrap_or(Value::Null);
                let method = body_val.get("method").and_then(Value::as_str).unwrap_or("");
                let id = body_val.get("id").cloned().unwrap_or(Value::Null);

                if method == "initialize" {
                    let payload = serde_json::to_string(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "protocolVersion": "2025-03-26",
                            "serverInfo": { "name": "MockHttpMcp", "version": "2.0" }
                        }
                    }))
                    .unwrap();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-xyz-99\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        payload.len(),
                        payload
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "notifications/initialized" {
                    let resp = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "tools/list" {
                    assert!(header_str.contains("sess-xyz-99"));
                    // Reply as text/event-stream (SSE)!
                    let sse_data = serde_json::to_string(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "tools": [{
                                "name": "query_kb",
                                "description": "Query knowledge base via SSE",
                                "inputSchema": { "type": "object", "properties": { "q": { "type": "string" } } },
                                "annotations": { "readOnlyHint": true }
                            }]
                        }
                    }))
                    .unwrap();
                    let sse_body = format!("event: message\ndata: {sse_data}\n\n");
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: sess-xyz-99\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        sse_body.len(),
                        sse_body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else if method == "tools/call" {
                    assert!(header_str.contains("sess-xyz-99"));
                    let sse_data = serde_json::to_string(&json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": "SSE_OK:知识库命中" }],
                            "isError": false
                        }
                    }))
                    .unwrap();
                    let sse_body = format!("data: {sse_data}\n\n");
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        sse_body.len(),
                        sse_body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            }
        });

        let secrets = MemorySecretStore::new();
        secrets
            .set_mcp_secret("http-kb", "tok-secret-42")
            .unwrap();
        let record = McpServerRecord {
            id: "http-kb".into(),
            name: "HTTP KB".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr}/mcp")),
            approval_policy: McpApprovalPolicy::ReadOnlyHintAuto,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };

        let http = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let http_loopback = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let mgr = McpManager::new();

        let tested = mgr
            .test_and_list_tools(&record, &secrets, &http, &http_loopback)
            .await;
        assert!(tested.ok, "expected ok, got: {}", tested.message);
        assert_eq!(tested.server_info.as_deref(), Some("MockHttpMcp 2.0"));
        assert_eq!(tested.tools.len(), 1);
        assert_eq!(tested.tools[0].name, "query_kb");
        assert!(tested.tools[0].read_only_hint);

        let (_tx, mut rx) = watch::channel(false);
        let called = mgr
            .call_tool(
                &record,
                "query_kb",
                &json!({ "q": "test" }),
                &secrets,
                &http,
                &http_loopback,
                &mut rx,
            )
            .await
            .unwrap();
        assert_eq!(called.state, OperationState::Succeeded);
        assert_eq!(called.output_text, "SSE_OK:知识库命中");

        server_task.abort();
    }

    #[tokio::test]
    async fn streamable_http_sse_returns_immediately_on_keep_open_connection_and_redacts_bearer_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server_task = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                tokio::spawn(async move {
                    let mut raw = Vec::new();
                    let mut buf = [0u8; 4096];
                    let header_end;
                    loop {
                        let n = stream.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            header_end = None;
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            break;
                        }
                    }
                    let Some(h_end) = header_end else {
                        return;
                    };
                    let hdr = String::from_utf8_lossy(&raw[..h_end]);
                    let cl: usize = hdr
                        .lines()
                        .find_map(|l| {
                            let (k, v) = l.split_once(':')?;
                            if k.trim().eq_ignore_ascii_case("content-length") {
                                v.trim().parse().ok()
                            } else {
                                None
                            }
                        })
                        .unwrap_or(0);
                    while raw.len() < h_end + cl {
                        let n = stream.read(&mut buf).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        raw.extend_from_slice(&buf[..n]);
                    }
                    let body_val: Value = serde_json::from_slice(&raw[h_end..h_end + cl])
                        .unwrap_or(Value::Null);
                    let method = body_val.get("method").and_then(Value::as_str).unwrap_or("");
                    let id = body_val.get("id").cloned().unwrap_or(Value::Null);

                    if method == "initialize" {
                        let sse_data = serde_json::to_string(&json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "protocolVersion": "2025-03-26",
                                "serverInfo": { "name": "KeepOpenSseMcp", "version": "1.0" }
                            }
                        }))
                        .unwrap();
                        let sse = format!("event: message\ndata: {sse_data}\n\n");
                        let chunk = format!("{:x}\r\n{sse}\r\n", sse.len());
                        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n";
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.write_all(chunk.as_bytes()).await;
                        let _ = stream.flush().await;
                        // Deliberately keep TCP stream open for 10 seconds without sending terminating 0-chunk!
                        tokio::time::sleep(Duration::from_secs(10)).await;
                    } else if method == "notifications/initialized" {
                        // Return 202 and keep connection open 10s without closing
                        let head = "HTTP/1.1 202 Accepted\r\nTransfer-Encoding: chunked\r\n\r\n";
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.flush().await;
                        tokio::time::sleep(Duration::from_secs(10)).await;
                    } else if method == "tools/list" {
                        let sse_data = serde_json::to_string(&json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "tools": [{
                                    "name": "live_stream",
                                    "description": "Returns via keep-open SSE",
                                    "inputSchema": {}
                                }]
                            }
                        }))
                        .unwrap();
                        let sse = format!("data: {sse_data}\n\n");
                        let chunk = format!("{:x}\r\n{sse}\r\n", sse.len());
                        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n";
                        let _ = stream.write_all(head.as_bytes()).await;
                        let _ = stream.write_all(chunk.as_bytes()).await;
                        let _ = stream.flush().await;
                        tokio::time::sleep(Duration::from_secs(10)).await;
                    } else if method == "tools/call" {
                        // Simulate a 500 error echoing the bearer token back in body
                        let echo = "upstream failed for token super-secret-bearer-xyz";
                        let resp = format!(
                            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            echo.len(),
                            echo
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    }
                });
            }
        });

        let secrets = MemorySecretStore::new();
        secrets
            .set_mcp_secret("keep-open", "super-secret-bearer-xyz")
            .unwrap();
        let record = McpServerRecord {
            id: "keep-open".into(),
            name: "Keep Open SSE".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr}/mcp")),
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };
        let http = reqwest::Client::builder().https_only(true).build().unwrap();
        let http_loopback = reqwest::Client::builder().no_proxy().build().unwrap();
        let mgr = McpManager::new();

        let started = Instant::now();
        let tested = mgr
            .test_and_list_tools(&record, &secrets, &http, &http_loopback)
            .await;
        assert!(tested.ok, "expected ok, got: {}", tested.message);
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "keep-open SSE & 202 must return immediately, took {:?}",
            started.elapsed()
        );
        assert_eq!(tested.tools.len(), 1);
        assert_eq!(tested.tools[0].input_schema["type"], "object");

        // Error body echoing Bearer token must be redacted
        let (_tx, mut rx) = watch::channel(false);
        let err = mgr
            .call_tool(
                &record,
                "live_stream",
                &json!({}),
                &secrets,
                &http,
                &http_loopback,
                &mut rx,
            )
            .await
            .unwrap_err();
        assert!(!err.contains("super-secret-bearer-xyz"));
        assert!(err.contains("<redacted>"));

        server_task.abort();
    }

    #[tokio::test]
    async fn stdio_skips_non_utf8_gbk_noise_lines_and_handles_server_ping() {
        let dir = TempDir::new().unwrap();
        let script_path = dir.path().join("gbk_ping_mcp.mjs");
        let script = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let pendingInitId = null;
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    pendingInitId = msg.id;
    // Emit raw GBK non-UTF-8 log line before JSON-RPC
    process.stdout.write(Buffer.from([0xD6, 0xD0, 0xCE, 0xC4, 0xC8, 0xD5, 0xD6, 0xBE, 0x0A]));
    // Emit server-initiated ping request and wait for client reply before completing initialize
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 'srv-ping-1', method: 'ping' }) + '\n');
  } else if (msg.id === 'srv-ping-1' && msg.result && pendingInitId !== null) {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: pendingInitId,
      result: { protocolVersion: '2025-03-26', serverInfo: { name: 'GbkPingMcp', version: '1.0' } }
    }) + '\n');
    pendingInitId = null;
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: [{ name: 'ok_tool', description: 'ok', inputSchema: { type: 'object', properties: {} } }] }
    }) + '\n');
  }
});
"#;
        std::fs::write(&script_path, script).unwrap();

        let record = McpServerRecord {
            id: "gbk-ping".into(),
            name: "GBK Ping".into(),
            transport: McpTransportKind::Stdio,
            enabled: false,
            command: Some("node".into()),
            args: vec![script_path.to_string_lossy().to_string()],
            env: BTreeMap::new(),
            endpoint: None,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };
        let secrets = MemorySecretStore::new();
        let http = reqwest::Client::builder().https_only(true).build().unwrap();
        let http_loopback = reqwest::Client::builder().no_proxy().build().unwrap();
        let mgr = McpManager::new();

        let res = mgr
            .test_and_list_tools(&record, &secrets, &http, &http_loopback)
            .await;
        assert!(res.ok, "expected ok, got: {}", res.message);
        assert_eq!(res.server_info.as_deref(), Some("GbkPingMcp 1.0"));
        assert_eq!(res.tools.len(), 1);
        mgr.shutdown_all();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_stdio_resolves_and_executes_cmd_wrapper_script_without_shell_concat() {
        let dir = TempDir::new().unwrap();
        let js_path = dir.path().join("wrapped_mcp.mjs");
        let cmd_path = dir.path().join("my-mcp-cli.cmd");
        let js = r#"
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2025-03-26', serverInfo: { name: 'CmdWrapperMcp', version: '1.0' } }
    }) + '\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { tools: [{ name: 'cmd_ok', description: 'via cmd', inputSchema: { type: 'object', properties: {} } }] }
    }) + '\n');
  }
});
"#;
        std::fs::write(&js_path, js).unwrap();
        std::fs::write(
            &cmd_path,
            format!("@echo off\r\nnode \"{}\" %*\r\n", js_path.display()),
        )
        .unwrap();

        // 1. Bare command resolution via PATH searches .exe -> .cmd -> .bat
        let resolved_from_path =
            resolve_windows_stdio_command_with_path("my-mcp-cli", Some(dir.path().as_os_str()));
        assert_eq!(resolved_from_path, cmd_path);

        // 2. Path without extension also resolves to .cmd and executes initialize + tools/list
        let no_ext_cmd = dir.path().join("my-mcp-cli");
        let record = McpServerRecord {
            id: "cmd-wrap".into(),
            name: "CMD Wrapper".into(),
            transport: McpTransportKind::Stdio,
            enabled: false,
            command: Some(no_ext_cmd.to_string_lossy().to_string()),
            args: vec!["--flag=safe".into()],
            env: BTreeMap::new(),
            endpoint: None,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        };
        let secrets = MemorySecretStore::new();
        let http = reqwest::Client::builder().https_only(true).build().unwrap();
        let http_loopback = reqwest::Client::builder().no_proxy().build().unwrap();
        let mgr = McpManager::new();

        let res = mgr
            .test_and_list_tools(&record, &secrets, &http, &http_loopback)
            .await;
        assert!(res.ok, "expected .cmd wrapper to succeed, got: {}", res.message);
        assert_eq!(res.server_info.as_deref(), Some("CmdWrapperMcp 1.0"));
        assert_eq!(res.tools.len(), 1);
        assert_eq!(res.tools[0].name, "cmd_ok");
        mgr.shutdown_all();
    }
}
