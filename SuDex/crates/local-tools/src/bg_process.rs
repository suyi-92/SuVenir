use crate::path_guard::strip_verbatim_prefix;
use crate::process::{
    async_fallback_taskkill, drain_valid_utf8_prefix, format_stream_delta, CREATE_NO_WINDOW_FLAG,
};
#[cfg(windows)]
use crate::process::JobTreeGuard;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sudex_protocol::BackgroundProcessInfo;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{oneshot, watch, Notify};

pub const MAX_CONCURRENT_BG_PROCESSES: usize = 8;
const BG_RING_BUFFER_CAPACITY: usize = 256 * 1024;
const MAX_BG_LIFETIME_SECS: u64 = 30 * 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BgProcessStatus {
    Running,
    Exited(i32),
    Stopped,
    TimedOut,
}

impl BgProcessStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Exited(_) => "exited",
            Self::Stopped => "stopped",
            Self::TimedOut => "timedOut",
        }
    }

    pub fn exit_code(self) -> Option<i32> {
        match self {
            Self::Exited(code) => Some(code),
            _ => None,
        }
    }

    pub fn is_running(self) -> bool {
        matches!(self, Self::Running)
    }
}

struct BgProcessState {
    ring_buf: String,
    base_offset: usize,
    read_cursor: usize,
    status: BgProcessStatus,
    #[cfg(windows)]
    job_guard: Option<JobTreeGuard>,
    kill_tx: Option<oneshot::Sender<()>>,
}

impl BgProcessState {
    fn total_written(&self) -> usize {
        self.base_offset + self.ring_buf.len()
    }

    fn append_output(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.ring_buf.push_str(text);
        if self.ring_buf.len() > BG_RING_BUFFER_CAPACITY {
            let excess = self.ring_buf.len() - BG_RING_BUFFER_CAPACITY;
            let mut cut = excess;
            while cut < self.ring_buf.len() && !self.ring_buf.is_char_boundary(cut) {
                cut += 1;
            }
            if let Some(nl_rel) = self.ring_buf[cut..].find('\n') {
                let line_cut = cut + nl_rel + 1;
                if line_cut < self.ring_buf.len() {
                    cut = line_cut;
                }
            }
            self.ring_buf.drain(..cut);
            self.base_offset += cut;
        }
    }

    fn consume_incremental(&mut self) -> (String, bool) {
        let total = self.total_written();
        if self.read_cursor < self.base_offset {
            self.read_cursor = total;
            return (self.ring_buf.clone(), true);
        }
        let rel_start = self.read_cursor.saturating_sub(self.base_offset);
        let mut safe_start = rel_start.min(self.ring_buf.len());
        while safe_start > 0 && !self.ring_buf.is_char_boundary(safe_start) {
            safe_start -= 1;
        }
        let slice = self.ring_buf[safe_start..].to_string();
        self.read_cursor = total;
        (slice, false)
    }

    fn peek_recent_output(&self, max_bytes: usize) -> String {
        if self.ring_buf.len() <= max_bytes {
            return self.ring_buf.clone();
        }
        let mut start = self.ring_buf.len() - max_bytes;
        while start < self.ring_buf.len() && !self.ring_buf.is_char_boundary(start) {
            start += 1;
        }
        format!("...[早期输出已省略]\n{}", &self.ring_buf[start..])
    }
}

struct BgHandleEntry {
    handle_id: String,
    workspace_root: PathBuf,
    cwd_rel: String,
    command: String,
    label: Option<String>,
    pid: u32,
    started_at: Instant,
    state: Arc<Mutex<BgProcessState>>,
    notify: Arc<Notify>,
}

pub struct BackgroundProcessRegistry {
    handles: Mutex<HashMap<String, Arc<BgHandleEntry>>>,
    seq: AtomicU64,
}

impl Default for BackgroundProcessRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl BackgroundProcessRegistry {
    pub fn new() -> Self {
        Self {
            handles: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(1),
        }
    }

    pub async fn start_process(
        &self,
        workspace_root: &Path,
        resolved_cwd: &Path,
        cwd_rel: &str,
        command: &str,
        label: Option<String>,
    ) -> Result<(String, i32, String), String> {
        // Check concurrency cap & prune old finished handles if needed
        let handle_id = {
            let mut guard = self
                .handles
                .lock()
                .map_err(|_| "后台进程注册表锁异常".to_string())?;
            let running_count = guard
                .values()
                .filter(|h| {
                    h.state
                        .lock()
                        .map(|s| s.status.is_running())
                        .unwrap_or(false)
                })
                .count();
            if running_count >= MAX_CONCURRENT_BG_PROCESSES {
                return Err(format!(
                    "受管后台进程数量已达上限（最多同时运行 {MAX_CONCURRENT_BG_PROCESSES} 个），请先通过 `command_bg_stop` 停止不再需要的句柄"
                ));
            }
            if guard.len() >= 32 {
                guard.retain(|_, h| {
                    h.state
                        .lock()
                        .map(|s| s.status.is_running())
                        .unwrap_or(false)
                });
            }
            format!("bg-{}", self.seq.fetch_add(1, Ordering::Relaxed))
        };

        let wrapped_ps = format!(
            "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n{command}"
        );
        let clean_cwd = PathBuf::from(strip_verbatim_prefix(resolved_cwd));
        let mut cmd = Command::new("powershell.exe");
        cmd.args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            &wrapped_ps,
        ])
        .current_dir(&clean_cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
        #[cfg(windows)]
        {
            cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("无法启动受管后台进程：{e}"))?;
        let pid = child.id().unwrap_or(0);

        #[cfg(windows)]
        let job_guard = (pid != 0).then(|| JobTreeGuard::create_and_attach(pid));

        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法接管后台进程 stdout 管道".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "无法接管后台进程 stderr 管道".to_string())?;

        let (kill_tx, kill_rx) = oneshot::channel::<()>();
        let shared_state = Arc::new(Mutex::new(BgProcessState {
            ring_buf: String::new(),
            base_offset: 0,
            read_cursor: 0,
            status: BgProcessStatus::Running,
            #[cfg(windows)]
            job_guard,
            kill_tx: Some(kill_tx),
        }));
        let notify = Arc::new(Notify::new());

        let entry = Arc::new(BgHandleEntry {
            handle_id: handle_id.clone(),
            workspace_root: workspace_root.to_path_buf(),
            cwd_rel: cwd_rel.to_string(),
            command: command.to_string(),
            label: label.clone(),
            pid,
            started_at: Instant::now(),
            state: Arc::clone(&shared_state),
            notify: Arc::clone(&notify),
        });

        if let Ok(mut guard) = self.handles.lock() {
            guard.insert(handle_id.clone(), Arc::clone(&entry));
        }

        // Spawn stdout & stderr drainers
        let st_out = Arc::clone(&shared_state);
        let nt_out = Arc::clone(&notify);
        let out_task = tokio::spawn(async move {
            pump_bg_stream(stdout, false, st_out, nt_out).await;
        });

        let st_err = Arc::clone(&shared_state);
        let nt_err = Arc::clone(&notify);
        let err_task = tokio::spawn(async move {
            pump_bg_stream(stderr, true, st_err, nt_err).await;
        });

        // Spawn lifecycle supervisor
        let st_sup = Arc::clone(&shared_state);
        let nt_sup = Arc::clone(&notify);
        tokio::spawn(async move {
            let lifetime = tokio::time::sleep(Duration::from_secs(MAX_BG_LIFETIME_SECS));
            tokio::pin!(lifetime);
            tokio::pin!(kill_rx);

            enum EndReason {
                Normal(Option<i32>),
                Stopped,
                TimedOut,
            }

            let reason = tokio::select! {
                status_res = child.wait() => {
                    let code = status_res.ok().and_then(|s| s.code()).unwrap_or(-1);
                    EndReason::Normal(Some(code))
                }
                _ = &mut kill_rx => {
                    terminate_bg_child(&st_sup, &mut child).await;
                    EndReason::Stopped
                }
                _ = &mut lifetime => {
                    terminate_bg_child(&st_sup, &mut child).await;
                    EndReason::TimedOut
                }
            };

            let _ = tokio::time::timeout(Duration::from_millis(250), out_task).await;
            let _ = tokio::time::timeout(Duration::from_millis(250), err_task).await;

            if let Ok(mut g) = st_sup.lock() {
                g.kill_tx = None;
                #[cfg(windows)]
                if let Some(ref mut jg) = g.job_guard {
                    if matches!(reason, EndReason::Normal(_)) {
                        jg.disarm_normal_exit();
                    }
                    jg.close_handle();
                }
                #[cfg(windows)]
                {
                    g.job_guard = None;
                }
                if g.status.is_running() {
                    g.status = match reason {
                        EndReason::Normal(code) => BgProcessStatus::Exited(code.unwrap_or(-1)),
                        EndReason::Stopped => BgProcessStatus::Stopped,
                        EndReason::TimedOut => BgProcessStatus::TimedOut,
                    };
                }
            }
            nt_sup.notify_waiters();
        });

        // Wait briefly (up to 150ms) so fast startup logs or immediate syntax errors surface right away
        let _ = tokio::time::timeout(Duration::from_millis(150), async {
            loop {
                let notified = notify.notified();
                let done = shared_state
                    .lock()
                    .map(|s| !s.status.is_running() || !s.ring_buf.is_empty())
                    .unwrap_or(true);
                if done {
                    break;
                }
                notified.await;
            }
        })
        .await;

        let (status, initial_out, exit_code) = {
            let mut g = shared_state
                .lock()
                .map_err(|_| "后台进程状态锁异常".to_string())?;
            let (delta, _) = g.consume_incremental();
            (g.status, delta, g.status.exit_code().unwrap_or(0))
        };

        let payload = json!({
            "handleId": handle_id,
            "pid": pid,
            "status": status.as_str(),
            "exitCode": status.exit_code(),
            "cwd": cwd_rel,
            "label": label,
            "initialOutput": initial_out,
        });
        let detail = match status {
            BgProcessStatus::Running => format!("句柄 `{handle_id}` 已启动 (PID {pid})"),
            BgProcessStatus::Exited(c) => format!("句柄 `{handle_id}` 已退出 (退出码 {c})"),
            BgProcessStatus::Stopped => format!("句柄 `{handle_id}` 已停止"),
            BgProcessStatus::TimedOut => format!("句柄 `{handle_id}` 已超时终止"),
        };
        Ok((
            serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string()),
            exit_code,
            detail,
        ))
    }

    pub async fn poll_process(
        &self,
        workspace_root: &Path,
        handle_id: &str,
        wait_ms: u64,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<(String, Option<i32>, String), String> {
        let entry = self.lookup_workspace_handle(workspace_root, handle_id)?;
        let clamped_wait = wait_ms.min(5_000);

        if clamped_wait > 0 {
            let has_immediate = entry
                .state
                .lock()
                .map(|s| !s.status.is_running() || s.read_cursor < s.total_written())
                .unwrap_or(true);
            if !has_immediate {
                let notified = entry.notify.notified();
                let sleep = tokio::time::sleep(Duration::from_millis(clamped_wait));
                tokio::pin!(notified);
                tokio::pin!(sleep);
                tokio::select! {
                    _ = &mut notified => {}
                    _ = &mut sleep => {}
                    _ = async {
                        while !*cancel_rx.borrow() {
                            if cancel_rx.changed().await.is_err() {
                                std::future::pending::<()>().await;
                            }
                        }
                    } => {}
                }
            }
        }

        let (status, new_output, dropped_earlier) = {
            let mut g = entry
                .state
                .lock()
                .map_err(|_| "后台进程状态锁异常".to_string())?;
            let (out, dropped) = g.consume_incremental();
            (g.status, out, dropped)
        };
        let elapsed_ms = entry.started_at.elapsed().as_millis() as u64;
        let payload = json!({
            "handleId": entry.handle_id,
            "pid": entry.pid,
            "cwd": entry.cwd_rel,
            "command": entry.command,
            "label": entry.label,
            "status": status.as_str(),
            "exitCode": status.exit_code(),
            "elapsedMs": elapsed_ms,
            "truncatedEarlierOutput": dropped_earlier,
            "output": new_output,
        });
        let detail = match status {
            BgProcessStatus::Running => format!(
                "`{}` 运行中 · 已运行 {:.1}s",
                entry.handle_id,
                elapsed_ms as f64 / 1000.0
            ),
            BgProcessStatus::Exited(c) => format!("`{}` 已退出 · 退出码 {c}", entry.handle_id),
            BgProcessStatus::Stopped => format!("`{}` 已停止", entry.handle_id),
            BgProcessStatus::TimedOut => format!("`{}` 超时已终止", entry.handle_id),
        };
        Ok((
            serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string()),
            status.exit_code().or(Some(0)),
            detail,
        ))
    }

    pub async fn stop_process(
        &self,
        workspace_root: &Path,
        handle_id: &str,
    ) -> Result<(String, String), String> {
        let entry = self.lookup_workspace_handle(workspace_root, handle_id)?;
        let already_done = {
            let mut g = entry
                .state
                .lock()
                .map_err(|_| "后台进程状态锁异常".to_string())?;
            if !g.status.is_running() {
                true
            } else {
                if let Some(tx) = g.kill_tx.take() {
                    let _ = tx.send(());
                }
                false
            }
        };

        if !already_done {
            let _ = tokio::time::timeout(Duration::from_millis(2_500), async {
                loop {
                    let notified = entry.notify.notified();
                    let done = entry
                        .state
                        .lock()
                        .map(|s| !s.status.is_running())
                        .unwrap_or(true);
                    if done {
                        break;
                    }
                    notified.await;
                }
            })
            .await;
        }

        let (status, tail_output) = {
            let mut g = entry
                .state
                .lock()
                .map_err(|_| "后台进程状态锁异常".to_string())?;
            let (out, _) = g.consume_incremental();
            (g.status, out)
        };
        let payload = json!({
            "handleId": entry.handle_id,
            "pid": entry.pid,
            "status": status.as_str(),
            "exitCode": status.exit_code(),
            "finalOutput": tail_output,
        });
        let detail = format!("已终止受管后台进程 `{}` (PID {})", entry.handle_id, entry.pid);
        Ok((
            serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string()),
            detail,
        ))
    }

    fn lookup_workspace_handle(
        &self,
        workspace_root: &Path,
        handle_id: &str,
    ) -> Result<Arc<BgHandleEntry>, String> {
        let trimmed = handle_id.trim();
        if trimmed.is_empty() {
            return Err("缺少后台进程句柄参数 handle_id".into());
        }
        let guard = self
            .handles
            .lock()
            .map_err(|_| "后台进程注册表锁异常".to_string())?;
        let entry = guard
            .get(trimmed)
            .cloned()
            .ok_or_else(|| format!("未找到后台进程句柄 `{trimmed}`"))?;
        if entry.workspace_root != workspace_root {
            return Err(format!(
                "安全拦截：后台进程句柄 `{trimmed}` 不属于当前会话工作区"
            ));
        }
        Ok(entry)
    }

    fn snapshot_entry(entry: &BgHandleEntry) -> BackgroundProcessInfo {
        let (status, recent_output) = match entry.state.lock() {
            Ok(g) => (g.status, g.peek_recent_output(16 * 1024)),
            Err(_) => (BgProcessStatus::Stopped, String::new()),
        };
        BackgroundProcessInfo {
            handle_id: entry.handle_id.clone(),
            pid: entry.pid,
            command: entry.command.clone(),
            label: entry.label.clone(),
            cwd: entry.cwd_rel.clone(),
            status: status.as_str().to_string(),
            exit_code: status.exit_code(),
            elapsed_ms: entry.started_at.elapsed().as_millis() as u64,
            recent_output,
        }
    }

    pub fn list_workspace_processes(&self, workspace_root: &Path) -> Vec<BackgroundProcessInfo> {
        let entries: Vec<Arc<BgHandleEntry>> = match self.handles.lock() {
            Ok(guard) => guard
                .values()
                .filter(|e| e.workspace_root == workspace_root)
                .cloned()
                .collect(),
            Err(_) => return Vec::new(),
        };
        let mut list: Vec<BackgroundProcessInfo> =
            entries.iter().map(|e| Self::snapshot_entry(e)).collect();
        list.sort_by(|a, b| {
            let a_run = a.status == "running";
            let b_run = b.status == "running";
            b_run
                .cmp(&a_run)
                .then_with(|| a.elapsed_ms.cmp(&b.elapsed_ms))
                .then_with(|| a.handle_id.cmp(&b.handle_id))
        });
        list
    }

    pub async fn stop_workspace_process(
        &self,
        workspace_root: &Path,
        handle_id: &str,
    ) -> Result<BackgroundProcessInfo, String> {
        let entry = self.lookup_workspace_handle(workspace_root, handle_id)?;
        let _ = self.stop_process(workspace_root, handle_id).await?;
        Ok(Self::snapshot_entry(&entry))
    }

    pub fn shutdown_workspace(&self, workspace_root: &Path) -> usize {
        let Ok(root) = workspace_root.canonicalize() else {
            return 0;
        };
        self.shutdown_matching(Some(&root))
    }

    pub fn shutdown_all(&self) {
        self.shutdown_matching(None);
    }

    fn shutdown_matching(&self, workspace: Option<&Path>) -> usize {
        let entries: Vec<_> = match self.handles.lock() {
            Ok(mut handles) => handles
                .extract_if(|_, entry| workspace.is_none_or(|root| entry.workspace_root == root))
                .map(|(_, entry)| entry)
                .collect(),
            Err(_) => return 0,
        };
        let mut stopped = 0;
        for entry in entries {
            if let Ok(mut g) = entry.state.lock() {
                if g.status.is_running() {
                    stopped += 1;
                    if let Some(tx) = g.kill_tx.take() {
                        let _ = tx.send(());
                    }
                    #[cfg(windows)]
                    if let Some(mut job) = g.job_guard.take() {
                        let (_, fallback_pid) = job.terminate_job_nonblocking();
                        job.close_handle();
                        if let Some(pid) = fallback_pid {
                            use std::os::windows::process::CommandExt;
                            let _ = std::process::Command::new("taskkill.exe")
                                .args(["/T", "/F", "/PID", &pid.to_string()])
                                .creation_flags(CREATE_NO_WINDOW_FLAG)
                                .output();
                        }
                    }
                    g.status = BgProcessStatus::Stopped;
                }
            }
            entry.notify.notify_waiters();
        }
        stopped
    }
}

impl Drop for BackgroundProcessRegistry {
    fn drop(&mut self) {
        self.shutdown_all();
    }
}

async fn pump_bg_stream<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    is_stderr: bool,
    state: Arc<Mutex<BgProcessState>>,
    notify: Arc<Notify>,
) {
    let mut pending_utf8 = Vec::new();
    let mut at_line_start = true;
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                pending_utf8.extend_from_slice(&chunk[..n]);
                let decoded = drain_valid_utf8_prefix(&mut pending_utf8);
                if !decoded.is_empty() {
                    let formatted = format_stream_delta(&decoded, is_stderr, &mut at_line_start);
                    if let Ok(mut g) = state.lock() {
                        g.append_output(&formatted);
                    }
                    notify.notify_waiters();
                }
            }
            Err(_) => break,
        }
    }
    if !pending_utf8.is_empty() {
        let rem = crate::process::decode_process_bytes_smart(&pending_utf8);
        let formatted = format_stream_delta(&rem, is_stderr, &mut at_line_start);
        if let Ok(mut g) = state.lock() {
            g.append_output(&formatted);
        }
        notify.notify_waiters();
    }
}

async fn terminate_bg_child(state: &Arc<Mutex<BgProcessState>>, child: &mut tokio::process::Child) {
    #[cfg(windows)]
    {
        let fallback_pid = state
            .lock()
            .ok()
            .and_then(|mut g| g.job_guard.as_mut().map(|jg| jg.terminate_job_nonblocking()))
            .and_then(|(via_job, pid)| (!via_job).then_some(pid).flatten());
        if let Some(pid) = fallback_pid {
            async_fallback_taskkill(pid).await;
        }
    }
    let _ = child.start_kill();
    let _ = tokio::time::timeout(Duration::from_millis(800), child.wait()).await;
}
