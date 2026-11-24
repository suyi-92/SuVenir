use crate::sftp_files::{self, workspace::LocalWorkspace};
use crate::sftp_protocol;
use crate::tool_jobs::ToolJobs;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
#[cfg(test)]
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use sudex_protocol::{
    CreateThreadInput, HistoryOverview, HistorySearchResult, OperationState, ProviderProfile,
    ProviderTestResult, RespondApprovalInput, RuntimeEvent, SaveProviderInput, SelectModelInput,
    SelectModelResult, SetWorkspaceInput, StartTurnInput, StartTurnOutcome, ThreadSnapshot,
    ThreadSummary, WorkspaceInfo,
};
use sudex_runtime::credentials::{MemorySecretStore, SecretStore};
use sudex_runtime::tools::{
    BoxToolFuture, ExecutionPermit, PreparedAction, ToolCallRequest, ToolExecutionOutput,
    ToolProvider, ToolSpec,
};
use sudex_runtime::SuDexRuntime;
use tauri::{Emitter, Manager, State};
use tokio::sync::{oneshot, watch};

const MAX_TAIL_LINES: usize = 120;
const MAX_TAIL_BYTES: usize = 12 * 1024;
const MAX_SELECTION_BYTES: usize = 4 * 1024;

const SUTERM_SYSTEM_INSTRUCTIONS: &str = "\
你是内嵌于 SuTerm SSH 工作台的智能助手 SuDex。\
重要安全与能力边界：\
1. 你对终端仅拥有只读观察能力（通过用户显式开启的底部上下文标签或调用 `suterm_terminal_read`），绝不能也不会直接向远端 SSH 终端自动注入命令或回车；需要用户在终端执行的命令请以清晰的 Markdown 代码块提供。\
2. 你不能直接读写本机任意未授权路径，也不能在本机执行任意 Shell 命令。\
3. 远端与本地之间的文件上传/下载必须通过 `SuTerm` 受权 SFTP 队列工具（`suterm_sftp_upload` / `suterm_sftp_download`）发起：先调用 `suterm_workbench_overview` 或 `suterm_sftp_list_local_grant` 确认连接 `job_id` 与本地受权目录 `(grant_id, revision)`，再发起传输请求等待用户内联审批确认。";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedTerminalSession {
    pub session_id: String,
    pub host_id: String,
    pub host_name: String,
    pub address_label: String,
    pub status: String,
    pub attempt: i64,
    #[serde(default)]
    pub epoch: Option<String>,
    #[serde(default)]
    pub pane_id: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub shell_kind: Option<String>,
    #[serde(default)]
    pub recent_tail: Option<String>,
    #[serde(default)]
    pub selection_text: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSftpEntry {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub modified: Option<u32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSftpDirectoryCache {
    pub path: String,
    #[serde(default)]
    pub entries: Vec<SyncedSftpEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedSftpView {
    pub job_id: String,
    pub host_id: String,
    pub host_name: String,
    pub remote_path: String,
    pub ready: bool,
    #[serde(default)]
    pub cached_entries: Vec<SyncedSftpEntry>,
    #[serde(default)]
    pub cached_directories: Vec<SyncedSftpDirectoryCache>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncedWorkbenchContext {
    #[serde(default)]
    pub active_session_id: Option<String>,
    #[serde(default)]
    pub context_attached: bool,
    #[serde(default)]
    pub sessions: Vec<SyncedTerminalSession>,
    #[serde(default)]
    pub active_sftp_job_id: Option<String>,
    #[serde(default)]
    pub sftp_views: Vec<SyncedSftpView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TerminalTailRequestPayload {
    pub request_id: String,
    pub session_id: String,
    pub attempt: i64,
    pub epoch: Option<String>,
    pub pane_id: Option<String>,
    pub max_lines: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTailResponseInput {
    pub request_id: String,
    pub session_id: String,
    #[serde(default)]
    pub attempt: Option<i64>,
    #[serde(default)]
    pub epoch: Option<String>,
    #[serde(default)]
    pub pane_id: Option<String>,
    #[serde(default, alias = "tail")]
    pub recent_tail: Option<String>,
    #[serde(default)]
    pub selection_text: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub shell_kind: Option<String>,
}

#[derive(Default)]
struct WorkbenchContextState {
    snapshot: SyncedWorkbenchContext,
    pending_tail_requests: HashMap<String, oneshot::Sender<TerminalTailResponseInput>>,
}

#[derive(Clone)]
enum TrackedSftpTarget {
    UploadTasks {
        job_id: String,
        task_ids: Vec<String>,
    },
    DownloadBatch {
        job_id: String,
        batch_id: String,
    },
}

#[derive(Clone)]
struct TrackedSftpOperation {
    target: TrackedSftpTarget,
    last_state: OperationState,
}

pub(crate) trait TerminalTailBridge: Send + Sync {
    fn request_tail(&self, payload: &TerminalTailRequestPayload) -> Result<(), String>;
}

struct TauriTailBridge(tauri::AppHandle);

impl TerminalTailBridge for TauriTailBridge {
    fn request_tail(&self, payload: &TerminalTailRequestPayload) -> Result<(), String> {
        self.0
            .emit_to("main", "sudex://request-terminal-tail", payload)
            .map_err(|e| e.to_string())
    }
}

pub struct SuTermToolProvider {
    context: Arc<Mutex<WorkbenchContextState>>,
    local_workspace: LocalWorkspace,
    tool_jobs: ToolJobs,
    tail_bridge: Option<Arc<dyn TerminalTailBridge>>,
    runtime_weak: Mutex<Option<Weak<SuDexRuntime>>>,
    operations: Arc<Mutex<HashMap<String, TrackedSftpOperation>>>,
    page_gen_tx: watch::Sender<u64>,
    op_counter: AtomicU64,
}

impl SuTermToolProvider {
    fn new(
        context: Arc<Mutex<WorkbenchContextState>>,
        local_workspace: LocalWorkspace,
        tool_jobs: ToolJobs,
        tail_bridge: Option<Arc<dyn TerminalTailBridge>>,
    ) -> Arc<Self> {
        let (page_gen_tx, _) = watch::channel(0u64);
        Arc::new(Self {
            context,
            local_workspace,
            tool_jobs,
            tail_bridge,
            runtime_weak: Mutex::new(None),
            operations: Arc::new(Mutex::new(HashMap::new())),
            page_gen_tx,
            op_counter: AtomicU64::new(1),
        })
    }

    fn on_page_reset(&self) {
        self.page_gen_tx.send_modify(|g| *g = g.wrapping_add(1));
        if let Ok(mut ops) = self.operations.lock() {
            ops.clear();
        }
    }

    fn bind_runtime(&self, runtime: &Arc<SuDexRuntime>) {
        if let Ok(mut slot) = self.runtime_weak.lock() {
            *slot = Some(Arc::downgrade(runtime));
        }
    }

    fn next_operation_id(&self, prefix: &str) -> String {
        let seq = self.op_counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{}-{seq}", sudex_runtime::now_millis())
    }

    fn host_label_for_job(&self, job_id: &str) -> String {
        if let Ok(guard) = self.context.lock() {
            if let Some(view) = guard.snapshot.sftp_views.iter().find(|v| v.job_id == job_id) {
                if !view.host_name.trim().is_empty() {
                    return view.host_name.clone();
                }
            }
        }
        job_id.to_string()
    }

    fn resolve_sftp_job_id(&self, explicit: Option<&str>) -> Result<String, String> {
        if let Some(id) = explicit.map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(id.to_string());
        }
        if let Ok(guard) = self.context.lock() {
            if let Some(active) = guard
                .snapshot
                .active_sftp_job_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Ok(active.to_string());
            }
            if let Some(ready_view) = guard.snapshot.sftp_views.iter().find(|v| v.ready) {
                return Ok(ready_view.job_id.clone());
            }
            if let Some(any_view) = guard.snapshot.sftp_views.first() {
                return Ok(any_view.job_id.clone());
            }
        }
        if let Some(first_active) = self.tool_jobs.active_sftp_job_ids().into_iter().next() {
            return Ok(first_active);
        }
        Err("当前没有已连接的 SFTP 会话。请先在左侧「文件」面板选择主机并点击「连接」。".into())
    }

    async fn request_fresh_terminal_tail(
        &self,
        session: &SyncedTerminalSession,
        max_lines: usize,
    ) -> Option<TerminalTailResponseInput> {
        let bridge = self.tail_bridge.as_ref()?;
        let req_id = self.next_operation_id("tail-req");
        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.context.lock() {
            guard.pending_tail_requests.insert(req_id.clone(), tx);
        } else {
            return None;
        }
        let payload = TerminalTailRequestPayload {
            request_id: req_id.clone(),
            session_id: session.session_id.clone(),
            attempt: session.attempt,
            epoch: session.epoch.clone(),
            pane_id: session.pane_id.clone(),
            max_lines,
        };
        if bridge.request_tail(&payload).is_err() {
            if let Ok(mut guard) = self.context.lock() {
                guard.pending_tail_requests.remove(&req_id);
            }
            return None;
        }
        match tokio::time::timeout(Duration::from_millis(1200), rx).await {
            Ok(Ok(resp)) => Some(resp),
            _ => {
                if let Ok(mut guard) = self.context.lock() {
                    guard.pending_tail_requests.remove(&req_id);
                }
                None
            }
        }
    }

    fn evaluate_target_state(
        tool_jobs: &ToolJobs,
        target: &TrackedSftpTarget,
    ) -> (OperationState, Option<String>, Option<String>) {
        match target {
            TrackedSftpTarget::UploadTasks { job_id, task_ids } => {
                let job_alive = tool_jobs.sftp_control(job_id).is_ok();
                let Ok((tasks, _pause, _batch)) = tool_jobs.sftp_queue_overview(job_id) else {
                    return (
                        OperationState::Unknown,
                        Some("SFTP 连接快照已释放，请人工核实远端文件".into()),
                        None,
                    );
                };
                let matched: Vec<_> = task_ids
                    .iter()
                    .filter_map(|id| tasks.iter().find(|t| &t.id == id))
                    .collect();
                if matched.is_empty() {
                    return if job_alive {
                        (OperationState::Queued, None, None)
                    } else {
                        (
                            OperationState::Failed,
                            Some("SFTP 连接已断开，未开始的任务不会继续执行".into()),
                            None,
                        )
                    };
                }
                let mut completed = 0usize;
                let mut failed = 0usize;
                let mut cancelled = 0usize;
                let mut uncertain = 0usize;
                let mut running = 0usize;
                let mut queued = 0usize;
                let mut lines = Vec::with_capacity(matched.len());

                for t in &matched {
                    match t.state.as_str() {
                        "completed" | "skipped" => completed += 1,
                        "failed" | "interrupted" | "abandoned" | "superseded" | "blocked" => {
                            failed += 1
                        }
                        "cancelled" => cancelled += 1,
                        "uncertain" => uncertain += 1,
                        "transferring" | "verifying" | "completing" => {
                            if job_alive {
                                running += 1;
                            } else {
                                uncertain += 1;
                            }
                        }
                        _ => {
                            // e.g. "queued", "paused"
                            if job_alive {
                                queued += 1;
                            } else {
                                failed += 1;
                            }
                        }
                    }
                    let msg_part = if t.message.trim().is_empty() {
                        String::new()
                    } else {
                        format!(" ({})", t.message.trim())
                    };
                    lines.push(format!(
                        "- {} -> {} [{}] {}/{} 字节{}",
                        t.name,
                        t.path,
                        t.state,
                        t.bytes,
                        t.total.map(|n| n.to_string()).unwrap_or_else(|| "?".into()),
                        msg_part
                    ));
                }

                let total = task_ids.len();
                if !job_alive && matched.len() < total {
                    failed += total - matched.len();
                }

                if running > 0 {
                    return (
                        OperationState::Running,
                        Some(format!("正在上传（已完成 {completed}/{total}）")),
                        Some(lines.join("\n")),
                    );
                }
                if job_alive && (queued > 0 || matched.len() < total) {
                    return (
                        OperationState::Queued,
                        Some(format!("排队等待上传（共 {total} 个文件）")),
                        Some(lines.join("\n")),
                    );
                }
                if uncertain > 0 {
                    (
                        OperationState::Unknown,
                        Some(format!("上传结果待核实（{uncertain} 项待核实）")),
                        Some(lines.join("\n")),
                    )
                } else if failed > 0 {
                    let detail_msg = if !job_alive {
                        format!("SFTP 连接已断开，上传中断/失败 {failed}/{total} 个文件")
                    } else {
                        format!("上传失败/中断 {failed}/{total} 个文件")
                    };
                    (
                        OperationState::Failed,
                        Some(detail_msg),
                        Some(lines.join("\n")),
                    )
                } else if cancelled > 0 {
                    (
                        OperationState::Cancelled,
                        Some(format!("已取消上传（{cancelled}/{total}）")),
                        Some(lines.join("\n")),
                    )
                } else {
                    (
                        OperationState::Succeeded,
                        Some(format!("已完成全部 {completed} 个文件上传与校验")),
                        Some(lines.join("\n")),
                    )
                }
            }
            TrackedSftpTarget::DownloadBatch { job_id, batch_id } => {
                let job_alive = tool_jobs.sftp_control(job_id).is_ok();
                let Ok((_tasks, _pause, batch_opt)) = tool_jobs.sftp_queue_overview(job_id) else {
                    return (
                        OperationState::Unknown,
                        Some("SFTP 目录批次快照已释放，请人工核实下载目录".into()),
                        None,
                    );
                };
                let Some(batch) = batch_opt.filter(|b| &b.id == batch_id) else {
                    return (
                        OperationState::Unknown,
                        Some("该下载批次已被新批次替换或释放".into()),
                        None,
                    );
                };
                let summary_line = format!(
                    "批次 {} ({})：状态={}，已完成 {}/{} 项，{} 字节{}",
                    batch.id,
                    batch.name,
                    batch.state,
                    batch.completed,
                    batch.total_items,
                    batch.bytes,
                    if batch.message.trim().is_empty() {
                        String::new()
                    } else {
                        format!(" · {}", batch.message.trim())
                    }
                );
                if !job_alive
                    && !matches!(batch.state.as_str(), "completed" | "cancelled" | "uncertain")
                {
                    return (
                        OperationState::Failed,
                        Some(format!(
                            "SFTP 连接已断开，下载批次已中断/暂停（状态={}），可在文件面板恢复检查点",
                            batch.state
                        )),
                        Some(summary_line),
                    );
                }
                match batch.state.as_str() {
                    "scanning" | "queued" => (
                        OperationState::Queued,
                        Some(format!("正在扫描/排队下载：{}", batch.name)),
                        Some(summary_line),
                    ),
                    "baselining" | "preflighting" | "transferring" | "paused" => (
                        OperationState::Running,
                        Some(format!(
                            "正在下载 {}/{} 项",
                            batch.completed, batch.total_items
                        )),
                        Some(summary_line),
                    ),
                    "completed" => (
                        OperationState::Succeeded,
                        Some(format!("已完成下载（共 {} 项）", batch.completed)),
                        Some(summary_line),
                    ),
                    "cancelled" => (
                        OperationState::Cancelled,
                        Some("下载批次已取消".into()),
                        Some(summary_line),
                    ),
                    "uncertain" => (
                        OperationState::Unknown,
                        Some("下载结果待人工核实".into()),
                        Some(summary_line),
                    ),
                    "interrupted" => (
                        OperationState::Failed,
                        Some("下载批次已中断，可在文件面板恢复检查点".into()),
                        Some(summary_line),
                    ),
                    _ => (
                        OperationState::Failed,
                        Some(if batch.message.trim().is_empty() {
                            "下载批次未完成".into()
                        } else {
                            batch.message.clone()
                        }),
                        Some(summary_line),
                    ),
                }
            }
        }
    }

    fn spawn_operation_watcher(
        &self,
        operation_id: String,
        initial_state: OperationState,
        receipt_prefix: String,
        target: TrackedSftpTarget,
    ) {
        let tool_jobs = self.tool_jobs.clone();
        let ops = Arc::clone(&self.operations);
        let mut gen_rx = self.page_gen_tx.subscribe();
        let start_gen = *gen_rx.borrow_and_update();
        let runtime_weak = self
            .runtime_weak
            .lock()
            .ok()
            .and_then(|g| g.clone());

        tokio::spawn(async move {
            let mut last_published: Option<OperationState> = Some(initial_state);
            let mut converged = false;

            for step in 0..760usize {
                let delay = if step < 40 {
                    Duration::from_millis(50)
                } else if step < 160 {
                    Duration::from_millis(250)
                } else {
                    Duration::from_millis(1000)
                };

                tokio::select! {
                    changed = gen_rx.changed() => {
                        if changed.is_err() || *gen_rx.borrow() != start_gen {
                            if let Ok(mut map) = ops.lock() {
                                map.remove(&operation_id);
                            }
                            return;
                        }
                    }
                    _ = tokio::time::sleep(delay) => {}
                }

                let (state, detail, output) = Self::evaluate_target_state(&tool_jobs, &target);
                if let Ok(mut map) = ops.lock() {
                    if let Some(entry) = map.get_mut(&operation_id) {
                        entry.last_state = state;
                    }
                }
                let is_terminal = matches!(
                    state,
                    OperationState::Succeeded
                        | OperationState::Failed
                        | OperationState::Cancelled
                        | OperationState::Unknown
                );

                if last_published != Some(state) || is_terminal {
                    if let Some(ref weak) = runtime_weak {
                        if let Some(rt) = weak.upgrade() {
                            let merged_output = output
                                .map(|summary| format!("{receipt_prefix}\n\n[传输状态]\n{summary}"));
                            match rt.update_action_operation_status(
                                &operation_id,
                                state,
                                detail,
                                merged_output,
                            ) {
                                Ok(true) => {
                                    last_published = Some(state);
                                    if is_terminal {
                                        converged = true;
                                        break;
                                    }
                                }
                                Ok(false) => {
                                    // Allow a brief grace window (~300ms) for `execute_turn_task` to commit `operations`;
                                    // after that (e.g. thread deleted or cancelled before commit), exit cleanly.
                                    if step >= 6 {
                                        converged = true;
                                        break;
                                    }
                                    continue;
                                }
                                Err(_) => {
                                    if is_terminal {
                                        converged = true;
                                        break;
                                    }
                                }
                            }
                        } else {
                            converged = true;
                            break;
                        }
                    } else if is_terminal {
                        converged = true;
                        break;
                    }
                }
            }

            if !converged {
                if let Some(ref weak) = runtime_weak {
                    if let Some(rt) = weak.upgrade() {
                        let _ = rt.update_action_operation_status(
                            &operation_id,
                            OperationState::Unknown,
                            Some("后台 SFTP 状态跟踪超时，请在文件面板核实最终传输结果".into()),
                            None,
                        );
                    }
                }
            }

            if let Ok(mut map) = ops.lock() {
                map.remove(&operation_id);
            }
        });
    }
}

impl ToolProvider for SuTermToolProvider {
    fn tools(&self) -> Vec<ToolSpec> {
        vec![
            ToolSpec {
                name: "suterm_workbench_overview".into(),
                description: "只读查看 SuTerm 当前打开的终端会话列表、活跃 SFTP 连接及本地已授权目录摘要（含 grant_id 与 revision）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {},
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_terminal_read".into(),
                description: "只读读取当前激活或指定 session_id 终端会话的输出尾部、连接状态、远端 cwd 与当前选区文本（绝不向终端发送任何输入）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "session_id": {
                            "type": "string",
                            "description": "可选终端会话 ID；省略时读取当前激活会话"
                        },
                        "max_lines": {
                            "type": "integer",
                            "minimum": 1,
                            "maximum": 120,
                            "description": "返回最大尾部行数（1-120，默认 80）"
                        }
                    },
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_sftp_list_remote".into(),
                description: "只读列出活跃 SFTP 连接指定远端 POSIX 目录下的文件与子目录清单。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "job_id": {
                            "type": "string",
                            "description": "可选 SFTP 连接 job_id；省略时使用当前活跃 SFTP 连接"
                        },
                        "remote_path": {
                            "type": "string",
                            "description": "可选远端绝对路径（以 / 开头）；省略时读取当前浏览目录"
                        }
                    },
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_sftp_list_local_grant".into(),
                description: "只读列出用户在文件面板显式授权的本地目录快照条目及最新 (grant_id, revision)。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "job_id": {
                            "type": "string",
                            "description": "可选 SFTP 连接 job_id 过滤"
                        }
                    },
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_sftp_queue_status".into(),
                description: "只读查询指定或当前活跃 SFTP 连接的上传/下载传输队列与目录批次进度状态。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "job_id": {
                            "type": "string",
                            "description": "可选 SFTP 连接 job_id；省略时使用当前活跃 SFTP 连接"
                        }
                    },
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_sftp_upload".into(),
                description: "将当前已授权本地目录快照中的普通文件提交至 SuTerm SFTP 上传队列（需用户内联审批确认）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "job_id": { "type": "string", "description": "SFTP 连接 job_id" },
                        "grant_id": { "type": "string", "description": "本地受权目录 grant_id" },
                        "revision": { "type": "integer", "minimum": 1, "description": "本地受权目录快照版本号 revision" },
                        "file_names": {
                            "type": "array",
                            "items": { "type": "string" },
                            "minItems": 1,
                            "maxItems": 64,
                            "description": "当前本地受权目录中的普通文件名称列表"
                        },
                        "remote_directory": { "type": "string", "description": "目标远端 POSIX 绝对目录路径（以 / 开头）" }
                    },
                    "required": ["job_id", "grant_id", "revision", "file_names", "remote_directory"],
                    "additionalProperties": false
                }),
            },
            ToolSpec {
                name: "suterm_sftp_download".into(),
                description: "将远端文件或目录提交至 SuTerm SFTP 下载批次队列，落盘至用户已授权的本地目录（需用户内联审批确认，同名项不覆盖）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "job_id": { "type": "string", "description": "SFTP 连接 job_id" },
                        "grant_id": { "type": "string", "description": "本地受权目录 grant_id" },
                        "revision": { "type": "integer", "minimum": 1, "description": "本地受权目录快照版本号 revision" },
                        "remote_paths": {
                            "type": "array",
                            "items": { "type": "string" },
                            "minItems": 1,
                            "maxItems": 64,
                            "description": "待下载的远端 POSIX 绝对路径列表"
                        },
                        "recoverable": {
                            "type": "boolean",
                            "description": "是否启用断点检查点恢复（默认 true）"
                        }
                    },
                    "required": ["job_id", "grant_id", "revision", "remote_paths"],
                    "additionalProperties": false
                }),
            },
        ]
    }

    fn system_instructions(&self) -> Option<String> {
        Some(SUTERM_SYSTEM_INSTRUCTIONS.to_string())
    }

    fn resolve_turn_context(&self, context_label: &str) -> Option<String> {
        let clean_label = context_label.trim();
        if clean_label.is_empty() {
            return None;
        }
        let target_host = clean_label.strip_prefix('@').unwrap_or(clean_label).trim();
        if target_host.is_empty() {
            return None;
        }
        let guard = self.context.lock().ok()?;
        if !guard.snapshot.context_attached {
            return None;
        }
        let active_id = guard.snapshot.active_session_id.as_deref()?;
        let session = guard
            .snapshot
            .sessions
            .iter()
            .find(|s| s.session_id == active_id)?;
        if session.status != "connected" || session.attempt < 0 {
            return None;
        }
        if target_host != "工作台" && session.host_name != target_host {
            return None;
        }

        let mut parts = vec![format!(
            "当前关联终端会话：{} ({}) · 状态={}",
            session.host_name, session.address_label, session.status
        )];
        if let Some(ref cwd) = session.cwd {
            if !cwd.trim().is_empty() {
                parts.push(format!("远端当前目录 (cwd)：{}", cwd.trim()));
            }
        }
        if let Some(ref sh) = session.shell_kind {
            if !sh.trim().is_empty() {
                parts.push(format!("Shell 类型：{}", sh.trim()));
            }
        }
        if let Some(ref sel) = session.selection_text {
            let clean_sel = sanitize_terminal_excerpt(sel, 60, MAX_SELECTION_BYTES);
            if !clean_sel.is_empty() {
                parts.push(format!("当前终端选区内容：\n```\n{clean_sel}\n```"));
            }
        }
        if let Some(ref tail) = session.recent_tail {
            let clean_tail = sanitize_terminal_excerpt(tail, MAX_TAIL_LINES, MAX_TAIL_BYTES);
            if !clean_tail.is_empty() {
                parts.push(format!("最近终端屏幕输出摘录（只读）：\n```\n{clean_tail}\n```"));
            }
        }
        Some(parts.join("\n"))
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
        Box::pin(async move {
            match call.name.as_str() {
                "suterm_workbench_overview" => Ok(PreparedAction {
                    verb: "查看工作台概览".into(),
                    target_label: "终端会话与 SFTP 状态".into(),
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                }),
                "suterm_terminal_read" => {
                    let requested_id = call
                        .arguments
                        .get("session_id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let label = self
                        .context
                        .lock()
                        .ok()
                        .and_then(|g| {
                            let sid = requested_id.or(g.snapshot.active_session_id.as_deref());
                            sid.and_then(|id| {
                                g.snapshot
                                    .sessions
                                    .iter()
                                    .find(|s| s.session_id == id)
                                    .map(|s| format!("{} ({})", s.host_name, s.status))
                            })
                        })
                        .unwrap_or_else(|| "当前激活终端".into());
                    Ok(PreparedAction {
                        verb: "读取终端输出".into(),
                        target_label: label,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "suterm_sftp_list_remote" => {
                    let job_id = self.resolve_sftp_job_id(
                        call.arguments.get("job_id").and_then(Value::as_str),
                    )?;
                    let explicit_path = call
                        .arguments
                        .get("remote_path")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let path = if let Some(p) = explicit_path {
                        sftp_protocol::path(p)?;
                        if !p.starts_with('/') {
                            return Err("远端路径必须以 / 开头".into());
                        }
                        p.to_string()
                    } else {
                        self.context
                            .lock()
                            .ok()
                            .and_then(|g| {
                                g.snapshot
                                    .sftp_views
                                    .iter()
                                    .find(|v| v.job_id == job_id)
                                    .map(|v| v.remote_path.clone())
                            })
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| "/".into())
                    };
                    let host_label = self.host_label_for_job(&job_id);
                    Ok(PreparedAction {
                        verb: "列出远端目录".into(),
                        target_label: format!("{host_label}:{path}"),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "suterm_sftp_list_local_grant" => {
                    let job_filter = call.arguments.get("job_id").and_then(Value::as_str);
                    let label = self
                        .local_workspace
                        .inspect_current(job_filter)?
                        .map(|s| s.path_label)
                        .unwrap_or_else(|| "未授权本地目录".into());
                    Ok(PreparedAction {
                        verb: "查看已授权本地目录".into(),
                        target_label: label,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "suterm_sftp_queue_status" => {
                    let job_id = self.resolve_sftp_job_id(
                        call.arguments.get("job_id").and_then(Value::as_str),
                    )?;
                    let host_label = self.host_label_for_job(&job_id);
                    Ok(PreparedAction {
                        verb: "查看 SFTP 队列".into(),
                        target_label: host_label,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "suterm_sftp_upload" => {
                    let job_id = required_str(&call.arguments, "job_id")?;
                    let grant_id = required_str(&call.arguments, "grant_id")?;
                    let revision = required_u64(&call.arguments, "revision")?;
                    let remote_directory = required_str(&call.arguments, "remote_directory")?;
                    let file_names = required_str_list(&call.arguments, "file_names")?;

                    let local_ws = self.local_workspace.clone();
                    let jobs = self.tool_jobs.clone();
                    let jid = job_id.clone();
                    let gid = grant_id.clone();
                    let rdir = remote_directory.clone();
                    let fnames = file_names.clone();
                    let preview = tokio::task::spawn_blocking(move || {
                        local_ws.preview_upload(&jobs, &jid, &gid, revision, &fnames, &rdir)
                    })
                    .await
                    .map_err(|e| format!("校验上传计划失败：{e}"))??;

                    let host_label = self.host_label_for_job(&job_id);
                    let mut hasher = Sha256::new();
                    hasher.update(b"suterm-sftp-upload-v1\n");
                    hasher.update(preview.job_id.as_bytes());
                    hasher.update(b"\n");
                    hasher.update(preview.grant_id.as_bytes());
                    hasher.update(b"\n");
                    hasher.update(preview.revision.to_string().as_bytes());
                    hasher.update(b"\n");
                    hasher.update(preview.remote_directory.as_bytes());
                    hasher.update(b"\n");
                    for f in &preview.files {
                        hasher.update(f.name.as_bytes());
                        hasher.update(b":");
                        hasher.update(f.size.to_string().as_bytes());
                        hasher.update(b"\n");
                    }
                    let plan_digest = hex_digest(hasher.finalize().as_slice());

                    let mut diff_lines = vec![
                        format!("# SFTP 受权上传清单 ({host_label})"),
                        format!("--- 本地受权目录: {}", preview.local_directory_label),
                        format!("+++ 远端目标目录: {}", preview.remote_directory),
                    ];
                    for f in &preview.files {
                        diff_lines.push(format!("+ {} ({} 字节) -> {}", f.name, f.size, f.remote_path));
                    }

                    let steps = vec![
                        format!(
                            "本地源目录：{}（授权修订 rev={}）",
                            preview.local_directory_label, preview.revision
                        ),
                        format!(
                            "待上传文件：{}（共 {} 个文件，{} 字节）",
                            preview
                                .files
                                .iter()
                                .map(|f| f.name.as_str())
                                .collect::<Vec<_>>()
                                .join("、"),
                            preview.files.len(),
                            preview.total_bytes
                        ),
                        format!("远端目标：{host_label}:{}", preview.remote_directory),
                        "提交至 SuTerm 原生 SFTP 队列执行完整性校验与传输".into(),
                    ];

                    Ok(PreparedAction {
                        verb: "SFTP 上传".into(),
                        target_label: format!(
                            "{host_label}:{} ({} 个文件)",
                            preview.remote_directory,
                            preview.files.len()
                        ),
                        detail: Some(format!(
                            "共 {} 字节，来自 {}",
                            preview.total_bytes, preview.local_directory_label
                        )),
                        requires_approval: true,
                        approval_category: Some(format!(
                            "suterm_sftp_upload:{}:{}:{}:{}",
                            preview.job_id, preview.grant_id, preview.revision, plan_digest
                        )),
                        approval_title: Some(format!(
                            "上传 {} 个文件至 {host_label}:{}",
                            preview.files.len(),
                            preview.remote_directory
                        )),
                        approval_steps: steps,
                        plan_digest: Some(plan_digest),
                        diff_preview: Some(diff_lines.join("\n")),
                    })
                }
                "suterm_sftp_download" => {
                    let job_id = required_str(&call.arguments, "job_id")?;
                    let grant_id = required_str(&call.arguments, "grant_id")?;
                    let revision = required_u64(&call.arguments, "revision")?;
                    let remote_paths = required_str_list(&call.arguments, "remote_paths")?;
                    let recoverable = call
                        .arguments
                        .get("recoverable")
                        .and_then(Value::as_bool)
                        .unwrap_or(true);

                    let local_ws = self.local_workspace.clone();
                    let jobs = self.tool_jobs.clone();
                    let jid = job_id.clone();
                    let gid = grant_id.clone();
                    let rpaths = remote_paths.clone();
                    let preview = tokio::task::spawn_blocking(move || {
                        local_ws.preview_download(&jobs, &jid, &gid, revision, &rpaths, recoverable)
                    })
                    .await
                    .map_err(|e| format!("校验下载计划失败：{e}"))??;

                    let host_label = self.host_label_for_job(&job_id);
                    let mut hasher = Sha256::new();
                    hasher.update(b"suterm-sftp-download-v1\n");
                    hasher.update(preview.job_id.as_bytes());
                    hasher.update(b"\n");
                    hasher.update(preview.grant_id.as_bytes());
                    hasher.update(b"\n");
                    hasher.update(preview.revision.to_string().as_bytes());
                    hasher.update(b"\n");
                    hasher.update(if preview.recoverable { b"1\n" } else { b"0\n" });
                    for p in &preview.remote_paths {
                        hasher.update(p.as_bytes());
                        hasher.update(b"\n");
                    }
                    let plan_digest = hex_digest(hasher.finalize().as_slice());

                    let mut diff_lines = vec![
                        format!("# SFTP 受权下载清单 ({host_label})"),
                        format!("--- 远端主机: {host_label}"),
                        format!("+++ 本地受权目录: {}", preview.local_directory_label),
                    ];
                    for p in &preview.remote_paths {
                        diff_lines.push(format!("+ {p} -> {}", preview.local_directory_label));
                    }

                    let steps = vec![
                        format!("远端来源：{host_label}（{} 项路径）", preview.remote_paths.len()),
                        format!("远端路径：{}", preview.remote_paths.join("、")),
                        format!(
                            "本地目标受权目录：{}（授权修订 rev={}，同名项不覆盖、拒绝符号链接）",
                            preview.local_directory_label, preview.revision
                        ),
                    ];

                    Ok(PreparedAction {
                        verb: "SFTP 下载".into(),
                        target_label: format!(
                            "{host_label} → {} ({} 项)",
                            preview.local_directory_label,
                            preview.remote_paths.len()
                        ),
                        detail: Some(format!(
                            "下载 {} 项至受权目录 {}",
                            preview.remote_paths.len(),
                            preview.local_directory_label
                        )),
                        requires_approval: true,
                        approval_category: Some(format!(
                            "suterm_sftp_download:{}:{}:{}:{}",
                            preview.job_id, preview.grant_id, preview.revision, plan_digest
                        )),
                        approval_title: Some(format!(
                            "从 {host_label} 下载 {} 项至本地受权目录",
                            preview.remote_paths.len()
                        )),
                        approval_steps: steps,
                        plan_digest: Some(plan_digest),
                        diff_preview: Some(diff_lines.join("\n")),
                    })
                }
                other => Err(format!("未知的 SuTerm 工具：{other}")),
            }
        })
    }

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        Box::pin(async move {
            if permit.turn_id() != call.turn_id || permit.tool_call_id() != call.tool_call_id {
                return Err("执行凭据 (ExecutionPermit) 与当前工具调用不匹配".into());
            }
            self.execute_verified(call, cancel_rx).await
        })
    }

    fn query<'a>(&'a self, operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
        let tracked = self
            .operations
            .lock()
            .ok()
            .and_then(|m| m.get(operation_id).cloned());
        let jobs = self.tool_jobs.clone();
        Box::pin(async move {
            let Some(op) = tracked else {
                return Ok(OperationState::Unknown);
            };
            let (state, _, _) = Self::evaluate_target_state(&jobs, &op.target);
            Ok(state)
        })
    }

    fn cancel<'a>(&'a self, operation_id: &'a str) -> BoxToolFuture<'a, ()> {
        let tracked = self
            .operations
            .lock()
            .ok()
            .and_then(|m| m.get(operation_id).cloned());
        let jobs = self.tool_jobs.clone();
        Box::pin(async move {
            let Some(op) = tracked else {
                return Ok(());
            };
            match op.target {
                TrackedSftpTarget::UploadTasks { job_id, task_ids } => {
                    if let Ok(control) = jobs.sftp_control(&job_id) {
                        for task_id in task_ids {
                            let _ = control.action(sftp_files::Action::Cancel { task_id });
                        }
                    }
                }
                TrackedSftpTarget::DownloadBatch { job_id, batch_id } => {
                    if let Ok(control) = jobs.sftp_control(&job_id) {
                        let _ = control.cancel_batch_by_id(&batch_id);
                    }
                }
            }
            Ok(())
        })
    }
}

impl SuTermToolProvider {
    pub(crate) async fn execute_verified(
        &self,
        call: &ToolCallRequest,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Result<ToolExecutionOutput, String> {
        match call.name.as_str() {
                "suterm_workbench_overview" => {
                    let snap = self
                        .context
                        .lock()
                        .map_err(|_| "工作台上下文锁不可用".to_string())?
                        .snapshot
                        .clone();
                    let grant = self.local_workspace.inspect_current(None)?;
                    let active_job_ids = self.tool_jobs.active_sftp_job_ids();

                    let sessions_json: Vec<Value> = snap
                        .sessions
                        .iter()
                        .map(|s| {
                            json!({
                                "sessionId": s.session_id,
                                "hostId": s.host_id,
                                "hostName": s.host_name,
                                "addressLabel": s.address_label,
                                "status": s.status,
                                "cwd": s.cwd,
                                "shellKind": s.shell_kind,
                                "isActive": snap.active_session_id.as_deref() == Some(s.session_id.as_str()),
                            })
                        })
                        .collect();

                    let mut sftp_list = Vec::new();
                    for v in &snap.sftp_views {
                        let queue_summary = self.tool_jobs.sftp_queue_overview(&v.job_id).ok().map(
                            |(tasks, pause_state, batch)| {
                                json!({
                                    "pauseState": pause_state,
                                    "taskCount": tasks.len(),
                                    "activeBatch": batch.map(|b| json!({
                                        "id": b.id,
                                        "state": b.state,
                                        "completed": b.completed,
                                        "totalItems": b.total_items,
                                    })),
                                })
                            },
                        );
                        sftp_list.push(json!({
                            "jobId": v.job_id,
                            "hostId": v.host_id,
                            "hostName": v.host_name,
                            "remotePath": v.remote_path,
                            "ready": v.ready,
                            "isActive": snap.active_sftp_job_id.as_deref() == Some(v.job_id.as_str()),
                            "queue": queue_summary,
                        }));
                    }
                    for jid in active_job_ids {
                        if !sftp_list
                            .iter()
                            .any(|item| item.get("jobId").and_then(Value::as_str) == Some(jid.as_str()))
                        {
                            sftp_list.push(json!({
                                "jobId": jid,
                                "ready": true,
                            }));
                        }
                    }

                    let payload = json!({
                        "activeSessionId": snap.active_session_id,
                        "sessions": sessions_json,
                        "activeSftpJobId": snap.active_sftp_job_id,
                        "sftpConnections": sftp_list,
                        "localGrant": match &grant {
                            Some(g) => json!({
                                "authorized": true,
                                "jobId": g.job_id,
                                "grantId": g.grant_id,
                                "revision": g.revision,
                                "pathLabel": g.path_label,
                                "atRoot": g.at_root,
                                "entryCount": g.entries.len(),
                            }),
                            None => json!({
                                "authorized": false,
                                "guidance": "请先在左侧文件面板点击「授权本地根目录」选择本地目录完成授权",
                            }),
                        }
                    });

                    let detail = format!(
                        "{} 个终端会话 · {} 个 SFTP 连接 · {}",
                        sessions_json.len(),
                        sftp_list.len(),
                        grant
                            .as_ref()
                            .map(|g| format!("已授权 {}", g.path_label))
                            .unwrap_or_else(|| "未授权本地目录".into())
                    );
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string()),
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                "suterm_terminal_read" => {
                    let max_lines = call
                        .arguments
                        .get("max_lines")
                        .and_then(Value::as_u64)
                        .map(|n| (n as usize).clamp(1, MAX_TAIL_LINES))
                        .unwrap_or(80);
                    let requested_id = call
                        .arguments
                        .get("session_id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);

                    let before_session = {
                        let guard = self
                            .context
                            .lock()
                            .map_err(|_| "工作台上下文锁不可用".to_string())?;
                        let target_session_id = requested_id
                            .or_else(|| guard.snapshot.active_session_id.clone())
                            .ok_or_else(|| {
                                "当前没有激活的终端会话，请先打开或切换到目标终端后再读取".to_string()
                            })?;
                        let found = guard
                            .snapshot
                            .sessions
                            .iter()
                            .find(|s| s.session_id == target_session_id)
                            .cloned()
                            .ok_or_else(|| format!("未找到终端会话：{target_session_id}"))?;
                        if found.attempt < 0 {
                            return Err("该终端面板为尚未连接的恢复布局桩，请先连接后再读取终端输出".into());
                        }
                        found
                    };

                    let live_resp = self
                        .request_fresh_terminal_tail(&before_session, max_lines)
                        .await;

                    let after_session = {
                        let guard = self
                            .context
                            .lock()
                            .map_err(|_| "工作台上下文锁不可用".to_string())?;
                        guard
                            .snapshot
                            .sessions
                            .iter()
                            .find(|s| s.session_id == before_session.session_id)
                            .cloned()
                            .ok_or_else(|| "原终端状态已变化（面板已关闭），请重试".to_string())?
                    };

                    if after_session.attempt != before_session.attempt
                        || after_session.epoch != before_session.epoch
                        || after_session.pane_id != before_session.pane_id
                    {
                        return Err("原终端状态已变化（发生重连换代或分屏切换），请重试".into());
                    }

                    if let Some(ref resp) = live_resp {
                        if resp.session_id != before_session.session_id
                            || resp.attempt.is_some_and(|a| a != before_session.attempt)
                            || ((resp.epoch.is_some() || before_session.epoch.is_some())
                                && resp.epoch != before_session.epoch)
                            || resp.pane_id != before_session.pane_id
                        {
                            return Err("原终端状态已变化（返回数据与当前代际或分屏不一致），请重试".into());
                        }
                    }

                    let raw_tail = live_resp
                        .as_ref()
                        .and_then(|r| r.recent_tail.as_deref())
                        .or(after_session.recent_tail.as_deref());
                    let raw_sel = live_resp
                        .as_ref()
                        .and_then(|r| r.selection_text.as_deref())
                        .or(after_session.selection_text.as_deref());
                    let eff_cwd = live_resp
                        .as_ref()
                        .and_then(|r| r.cwd.clone())
                        .or(after_session.cwd.clone());
                    let eff_shell = live_resp
                        .as_ref()
                        .and_then(|r| r.shell_kind.clone())
                        .or(after_session.shell_kind.clone());

                    let tail = raw_tail
                        .map(|t| sanitize_terminal_excerpt(t, max_lines, MAX_TAIL_BYTES))
                        .unwrap_or_default();
                    let selection = raw_sel
                        .map(|s| sanitize_terminal_excerpt(s, 60, MAX_SELECTION_BYTES))
                        .filter(|s| !s.is_empty());

                    let payload = json!({
                        "sessionId": after_session.session_id,
                        "hostName": after_session.host_name,
                        "addressLabel": after_session.address_label,
                        "status": after_session.status,
                        "cwd": eff_cwd,
                        "shellKind": eff_shell,
                        "selectionText": selection,
                        "recentTail": tail,
                    });
                    let line_count = if tail.is_empty() { 0 } else { tail.lines().count() };
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string()),
                        detail: Some(format!(
                            "已只读读取 {} 尾部 {} 行",
                            after_session.host_name, line_count
                        )),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                "suterm_sftp_list_remote" => {
                    let job_id = self.resolve_sftp_job_id(
                        call.arguments.get("job_id").and_then(Value::as_str),
                    )?;
                    let explicit_path = call
                        .arguments
                        .get("remote_path")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());

                    let (target_path, cached_hit, host_name) = {
                        let guard = self
                            .context
                            .lock()
                            .map_err(|_| "工作台上下文锁不可用".to_string())?;
                        let view = guard.snapshot.sftp_views.iter().find(|v| v.job_id == job_id);
                        let path = match explicit_path {
                            Some(p) => p.to_string(),
                            None => view
                                .map(|v| v.remote_path.clone())
                                .filter(|s| !s.is_empty())
                                .unwrap_or_else(|| "/".into()),
                        };
                        let cached = view.and_then(|v| {
                            if v.remote_path == path && !v.cached_entries.is_empty() {
                                Some(v.cached_entries.clone())
                            } else {
                                v.cached_directories
                                    .iter()
                                    .find(|d| d.path == path && !d.entries.is_empty())
                                    .map(|d| d.entries.clone())
                            }
                        });
                        let hname = view
                            .map(|v| v.host_name.clone())
                            .filter(|s| !s.is_empty())
                            .unwrap_or_else(|| job_id.clone());
                        (path, cached, hname)
                    };

                    sftp_protocol::path(&target_path)?;
                    if !target_path.starts_with('/') {
                        return Err("远端目录路径必须以 / 开头".into());
                    }

                    let entries: Vec<SyncedSftpEntry> = if let Some(cached) = cached_hit {
                        cached
                    } else if let Ok(control) = self.tool_jobs.sftp_control(&job_id) {
                        let req_path = target_path.clone();
                        let live_res = tokio::task::spawn_blocking(move || {
                            control.list_directory_once(&req_path, Duration::from_secs(10))
                        })
                        .await
                        .map_err(|e| format!("读取远端目录任务异常：{e}"))?;

                        match live_res {
                            Ok(list) => list
                                .into_iter()
                                .map(|e| SyncedSftpEntry {
                                    name: e.name,
                                    kind: e.kind,
                                    size: e.size,
                                    modified: e.modified,
                                })
                                .collect(),
                            Err(err) => {
                                let empty_current = self
                                    .context
                                    .lock()
                                    .ok()
                                    .and_then(|g| {
                                        g.snapshot
                                            .sftp_views
                                            .iter()
                                            .find(|v| {
                                                v.job_id == job_id
                                                    && v.ready
                                                    && v.remote_path == target_path
                                            })
                                            .map(|v| v.cached_entries.clone())
                                    });
                                match empty_current {
                                    Some(fallback) => fallback,
                                    None => return Err(err),
                                }
                            }
                        }
                    } else {
                        return Err("SFTP 连接未就绪或已断开，请先连接 SFTP。".into());
                    };

                    let payload = json!({
                        "jobId": job_id,
                        "hostName": host_name,
                        "remotePath": target_path,
                        "entryCount": entries.len(),
                        "entries": entries,
                    });
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string()),
                        detail: Some(format!(
                            "{host_name}:{target_path} 共 {} 项",
                            entries.len()
                        )),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                "suterm_sftp_list_local_grant" => {
                    let job_filter = call.arguments.get("job_id").and_then(Value::as_str);
                    let grant = self.local_workspace.inspect_current(job_filter)?;
                    match grant {
                        Some(summary) => {
                            let count = summary.entries.len();
                            let path_label = summary.path_label.clone();
                            let rev = summary.revision;
                            let out_json = serde_json::to_string_pretty(&summary)
                                .unwrap_or_else(|_| "{}".into());
                            Ok(ToolExecutionOutput {
                                operation_id: None,
                                state: OperationState::Succeeded,
                                output_text: out_json,
                                detail: Some(format!("{path_label} (rev={rev}，{count} 项)")),
                                diff_preview: None,
                                exit_code: None,
                                artifact_ref: None,
                            })
                        }
                        None => {
                            let msg = "当前尚未授权本地目录。请先在左侧「文件」面板（或文件工作台）点击「授权本地根目录」选择目录完成授权。";
                            Ok(ToolExecutionOutput {
                                operation_id: None,
                                state: OperationState::Succeeded,
                                output_text: json!({
                                    "authorized": false,
                                    "guidance": msg,
                                })
                                .to_string(),
                                detail: Some(msg.into()),
                                diff_preview: None,
                                exit_code: None,
                                artifact_ref: None,
                            })
                        }
                    }
                }

                "suterm_sftp_queue_status" => {
                    let job_id = self.resolve_sftp_job_id(
                        call.arguments.get("job_id").and_then(Value::as_str),
                    )?;
                    let (tasks, pause_state, batch) = self.tool_jobs.sftp_queue_overview(&job_id)?;
                    let host_name = self.host_label_for_job(&job_id);
                    let payload = json!({
                        "jobId": job_id,
                        "hostName": host_name,
                        "pauseState": pause_state,
                        "tasks": tasks,
                        "batch": batch,
                    });
                    let detail = format!(
                        "{host_name}：队列状态={pause_state}，任务 {} 项{}",
                        tasks.len(),
                        batch
                            .as_ref()
                            .map(|b| format!("，目录批次={}", b.state))
                            .unwrap_or_default()
                    );
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: serde_json::to_string_pretty(&payload)
                            .unwrap_or_else(|_| payload.to_string()),
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                "suterm_sftp_upload" => {
                    if *cancel_rx.borrow() {
                        return Err("用户已停止，未提交传输队列".into());
                    }
                    let job_id = required_str(&call.arguments, "job_id")?;
                    let grant_id = required_str(&call.arguments, "grant_id")?;
                    let revision = required_u64(&call.arguments, "revision")?;
                    let remote_directory = required_str(&call.arguments, "remote_directory")?;
                    let file_names = required_str_list(&call.arguments, "file_names")?;

                    let local_ws = self.local_workspace.clone();
                    let jobs = self.tool_jobs.clone();
                    let jid = job_id.clone();
                    let gid = grant_id.clone();
                    let rdir = remote_directory.clone();
                    let fnames = file_names.clone();

                    let task_ids = tokio::task::spawn_blocking(move || {
                        local_ws.enqueue_upload(&jobs, &jid, &gid, revision, fnames, rdir)
                    })
                    .await
                    .map_err(|e| format!("提交上传队列异常：{e}"))??;

                    if *cancel_rx.borrow() {
                        if let Ok(control) = self.tool_jobs.sftp_control(&job_id) {
                            for tid in &task_ids {
                                let _ = control.action(sftp_files::Action::Cancel {
                                    task_id: tid.clone(),
                                });
                            }
                        }
                        return Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Cancelled,
                            output_text: "用户已停止，已取消刚提交的 SFTP 上传任务。".into(),
                            detail: Some("用户已停止，上传已取消".into()),
                            diff_preview: None,
                            exit_code: None,
                            artifact_ref: None,
                        });
                    }

                    let op_id = self.next_operation_id("sftp-upload");
                    let target = TrackedSftpTarget::UploadTasks {
                        job_id: job_id.clone(),
                        task_ids: task_ids.clone(),
                    };
                    let (initial_state, initial_detail, _) =
                        Self::evaluate_target_state(&self.tool_jobs, &target);

                    if matches!(initial_state, OperationState::Queued | OperationState::Running) {
                        if let Ok(mut map) = self.operations.lock() {
                            map.insert(
                                op_id.clone(),
                                TrackedSftpOperation {
                                    target: target.clone(),
                                    last_state: initial_state,
                                },
                            );
                        }
                    }

                    let host_label = self.host_label_for_job(&job_id);
                    let receipt = format!(
                        "已提交至 SuTerm SFTP 传输队列（目标 {host_label}:{remote_directory}），task_ids=[{}]，可通过 `suterm_sftp_queue_status` 查看最终完成状态。",
                        task_ids.join(", ")
                    );
                    if matches!(initial_state, OperationState::Queued | OperationState::Running) {
                        self.spawn_operation_watcher(
                            op_id.clone(),
                            initial_state,
                            receipt.clone(),
                            target,
                        );
                    }
                    Ok(ToolExecutionOutput {
                        operation_id: Some(op_id),
                        state: initial_state,
                        output_text: receipt,
                        detail: initial_detail.or_else(|| {
                            Some(format!("已入队 {} 个上传文件", task_ids.len()))
                        }),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                "suterm_sftp_download" => {
                    if *cancel_rx.borrow() {
                        return Err("用户已停止，未提交传输队列".into());
                    }
                    let job_id = required_str(&call.arguments, "job_id")?;
                    let grant_id = required_str(&call.arguments, "grant_id")?;
                    let revision = required_u64(&call.arguments, "revision")?;
                    let remote_paths = required_str_list(&call.arguments, "remote_paths")?;
                    let recoverable = call
                        .arguments
                        .get("recoverable")
                        .and_then(Value::as_bool)
                        .unwrap_or(true);

                    let local_ws = self.local_workspace.clone();
                    let jobs = self.tool_jobs.clone();
                    let jid = job_id.clone();
                    let gid = grant_id.clone();
                    let rpaths = remote_paths.clone();

                    let enqueued = tokio::task::spawn_blocking(move || {
                        local_ws.enqueue_download(&jobs, &jid, &gid, revision, rpaths, recoverable)
                    })
                    .await
                    .map_err(|e| format!("提交下载批次异常：{e}"))??;

                    if *cancel_rx.borrow() {
                        if let Ok(control) = self.tool_jobs.sftp_control(&job_id) {
                            let _ = control.cancel_batch_by_id(&enqueued.batch_id);
                        }
                        return Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Cancelled,
                            output_text: "用户已停止，已取消刚提交的 SFTP 下载批次。".into(),
                            detail: Some("用户已停止，下载已取消".into()),
                            diff_preview: None,
                            exit_code: None,
                            artifact_ref: None,
                        });
                    }

                    let op_id = self.next_operation_id("sftp-download");
                    let target = TrackedSftpTarget::DownloadBatch {
                        job_id: job_id.clone(),
                        batch_id: enqueued.batch_id.clone(),
                    };
                    let (initial_state, initial_detail, _) =
                        Self::evaluate_target_state(&self.tool_jobs, &target);

                    if matches!(initial_state, OperationState::Queued | OperationState::Running) {
                        if let Ok(mut map) = self.operations.lock() {
                            map.insert(
                                op_id.clone(),
                                TrackedSftpOperation {
                                    target: target.clone(),
                                    last_state: initial_state,
                                },
                            );
                        }
                    }

                    let receipt = format!(
                        "已提交至 SuTerm SFTP 受权下载队列，batch_id={}，本地目录={}，可通过 `suterm_sftp_queue_status` 查看最终完成状态。",
                        enqueued.batch_id, enqueued.local_directory_label
                    );
                    if matches!(initial_state, OperationState::Queued | OperationState::Running) {
                        self.spawn_operation_watcher(
                            op_id.clone(),
                            initial_state,
                            receipt.clone(),
                            target,
                        );
                    }
                    Ok(ToolExecutionOutput {
                        operation_id: Some(op_id),
                        state: initial_state,
                        output_text: receipt,
                        detail: initial_detail.or_else(|| {
                            Some(format!(
                                "已提交下载批次 {}（{} 项）",
                                enqueued.batch_id,
                                enqueued.remote_paths.len()
                            ))
                        }),
                        diff_preview: None,
                        exit_code: None,
                        artifact_ref: None,
                    })
                }

                other => Err(format!("未知的 SuTerm 工具：{other}")),
        }
    }
}

#[derive(Clone)]
pub struct SuDexHost {
    runtime: Arc<SuDexRuntime>,
    context: Arc<Mutex<WorkbenchContextState>>,
    provider: Arc<SuTermToolProvider>,
}

impl SuDexHost {
    pub fn init(app: &tauri::App) -> Result<Self, String> {
        let db_path = match std::env::var_os("SUTERM_SUDEX_DB_PATH") {
            Some(raw) if !raw.is_empty() => std::path::PathBuf::from(raw),
            _ => app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("无法获取应用本地数据目录：{e}"))?
                .join("sudex-history-v1.sqlite3"),
        };

        let secrets = default_secret_store();
        let context = Arc::new(Mutex::new(WorkbenchContextState::default()));
        let local_workspace = app.state::<LocalWorkspace>().inner().clone();
        let tool_jobs = app.state::<ToolJobs>().inner().clone();
        let provider = SuTermToolProvider::new(
            Arc::clone(&context),
            local_workspace,
            tool_jobs,
            Some(Arc::new(TauriTailBridge(app.handle().clone()))),
        );
        let runtime = SuDexRuntime::open(&db_path, secrets, provider.clone())?;
        provider.bind_runtime(&runtime);

        let mut rx = runtime.subscribe();
        let handle = app.handle().clone();
        tauri::async_runtime::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        let _ = handle.emit_to("main", "sudex://runtime-event", &ev);
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });

        Ok(Self {
            runtime,
            context,
            provider,
        })
    }

    #[cfg(test)]
    pub(crate) fn open_for_test(
        db_path: Option<&Path>,
        secrets: Arc<dyn SecretStore>,
        local_workspace: LocalWorkspace,
        tool_jobs: ToolJobs,
    ) -> Result<(Self, Arc<SuTermToolProvider>), String> {
        Self::open_for_test_with_bridge(db_path, secrets, local_workspace, tool_jobs, None)
    }

    #[cfg(test)]
    pub(crate) fn open_for_test_with_bridge(
        db_path: Option<&Path>,
        secrets: Arc<dyn SecretStore>,
        local_workspace: LocalWorkspace,
        tool_jobs: ToolJobs,
        tail_bridge: Option<Arc<dyn TerminalTailBridge>>,
    ) -> Result<(Self, Arc<SuTermToolProvider>), String> {
        let context = Arc::new(Mutex::new(WorkbenchContextState::default()));
        let provider = SuTermToolProvider::new(
            Arc::clone(&context),
            local_workspace,
            tool_jobs,
            tail_bridge,
        );
        let runtime = match db_path {
            Some(path) => SuDexRuntime::open(path, secrets, provider.clone())?,
            None => SuDexRuntime::open_in_memory(secrets, Some(provider.clone()))?,
        };
        provider.bind_runtime(&runtime);
        Ok((
            Self {
                runtime,
                context,
                provider: Arc::clone(&provider),
            },
            provider,
        ))
    }

    pub fn runtime(&self) -> &Arc<SuDexRuntime> {
        &self.runtime
    }

    pub fn reset_page(&self) {
        if let Ok(mut guard) = self.context.lock() {
            guard.snapshot = SyncedWorkbenchContext::default();
            guard.pending_tail_requests.clear();
        }
        self.provider.on_page_reset();
        self.runtime.interrupt_all_running_turns();
    }

    pub fn sync_workbench_context(&self, mut input: SyncedWorkbenchContext) -> Result<(), String> {
        let active_id = input.active_session_id.clone();
        for session in &mut input.sessions {
            let is_live_active = input.context_attached
                && active_id.as_deref() == Some(session.session_id.as_str())
                && session.status == "connected"
                && session.attempt >= 0;
            if !is_live_active {
                session.recent_tail = None;
                session.selection_text = None;
            } else {
                session.recent_tail = session
                    .recent_tail
                    .as_deref()
                    .map(|raw| sanitize_terminal_excerpt(raw, MAX_TAIL_LINES, MAX_TAIL_BYTES))
                    .filter(|s| !s.is_empty());
                session.selection_text = session
                    .selection_text
                    .as_deref()
                    .map(|raw| sanitize_terminal_excerpt(raw, 60, MAX_SELECTION_BYTES))
                    .filter(|s| !s.is_empty());
            }
        }
        let mut guard = self
            .context
            .lock()
            .map_err(|_| "工作台上下文状态不可用".to_string())?;
        guard.snapshot = input;
        Ok(())
    }

    pub fn provide_terminal_tail(&self, response: TerminalTailResponseInput) -> Result<(), String> {
        let tx = self
            .context
            .lock()
            .map_err(|_| "工作台上下文状态不可用".to_string())?
            .pending_tail_requests
            .remove(&response.request_id);
        if let Some(sender) = tx {
            let _ = sender.send(response);
        }
        Ok(())
    }
}

#[cfg(windows)]
fn default_secret_store() -> Arc<dyn SecretStore> {
    if std::env::var_os("SUTERM_SUDEX_MEMORY_SECRETS").is_some_and(|v| v == "1") {
        return Arc::new(MemorySecretStore::new());
    }
    Arc::new(sudex_runtime::credentials::WinCredSecretStore::new())
}

#[cfg(not(windows))]
fn default_secret_store() -> Arc<dyn SecretStore> {
    Arc::new(MemorySecretStore::new())
}

pub fn sanitize_terminal_excerpt(raw: &str, max_lines: usize, max_bytes: usize) -> String {
    if raw.is_empty() || max_lines == 0 || max_bytes == 0 {
        return String::new();
    }
    let stripped = strip_ansi_and_controls(raw);
    let all_lines: Vec<&str> = stripped.lines().map(str::trim_end).collect();
    let keep_from = all_lines.len().saturating_sub(max_lines);
    let joined = all_lines[keep_from..].join("\n");
    let trimmed = joined.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_string();
    }
    let mut start = trimmed.len() - max_bytes;
    while start < trimmed.len() && !trimmed.is_char_boundary(start) {
        start += 1;
    }
    trimmed[start..].trim_start().to_string()
}

fn strip_ansi_and_controls(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' {
            match chars.peek().copied() {
                Some('[') => {
                    let _ = chars.next();
                    while let Some(c) = chars.next() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    let _ = chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\x07' {
                            break;
                        }
                        if c == '\x1b' && chars.peek() == Some(&'\\') {
                            let _ = chars.next();
                            break;
                        }
                    }
                }
                Some(_) => {
                    let _ = chars.next();
                }
                None => {}
            }
            continue;
        }
        if ch == '\r' {
            if chars.peek() != Some(&'\n') {
                out.push('\n');
            }
            continue;
        }
        if ch == '\n' || ch == '\t' || !ch.is_control() {
            out.push(ch);
        }
    }
    out
}

fn required_str(args: &Value, key: &str) -> Result<String, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| format!("缺少必填字符串参数：{key}"))
}

fn required_u64(args: &Value, key: &str) -> Result<u64, String> {
    args.get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| format!("缺少有效正整数参数：{key}"))
}

fn required_str_list(args: &Value, key: &str) -> Result<Vec<String>, String> {
    let arr = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| format!("缺少数组参数：{key}"))?;
    if arr.is_empty() {
        return Err(format!("参数 {key} 不能为空数组"));
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| format!("参数 {key} 包含空或非字符串项"))?;
        out.push(s.to_string());
    }
    Ok(out)
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
pub fn sudex_list_threads(host: State<'_, SuDexHost>) -> Result<Vec<ThreadSummary>, String> {
    host.runtime().list_threads()
}

#[tauri::command]
pub fn sudex_history_overview(host: State<'_, SuDexHost>) -> Result<HistoryOverview, String> {
    host.runtime().history_overview()
}

#[tauri::command]
pub fn sudex_search_history(
    host: State<'_, SuDexHost>,
    query: String,
) -> Result<HistorySearchResult, String> {
    host.runtime().search_history(&query)
}

#[tauri::command]
pub fn sudex_create_thread(
    host: State<'_, SuDexHost>,
    input: CreateThreadInput,
) -> Result<ThreadSnapshot, String> {
    host.runtime().create_thread(input)
}

#[tauri::command]
pub fn sudex_open_thread(
    host: State<'_, SuDexHost>,
    thread_id: String,
) -> Result<ThreadSnapshot, String> {
    host.runtime().open_thread(&thread_id)
}

#[tauri::command]
pub fn sudex_delete_thread(host: State<'_, SuDexHost>, thread_id: String) -> Result<(), String> {
    host.runtime().delete_thread(&thread_id)
}

#[tauri::command]
pub async fn sudex_start_turn(
    host: State<'_, SuDexHost>,
    input: StartTurnInput,
) -> Result<StartTurnOutcome, String> {
    host.runtime().start_turn(input)
}

#[tauri::command]
pub fn sudex_interrupt_turn(
    host: State<'_, SuDexHost>,
    thread_id: String,
) -> Result<ThreadSnapshot, String> {
    host.runtime().interrupt_turn(&thread_id)
}

#[tauri::command]
pub fn sudex_respond_approval(
    host: State<'_, SuDexHost>,
    input: RespondApprovalInput,
) -> Result<ThreadSnapshot, String> {
    host.runtime().respond_approval(input)
}

#[tauri::command]
pub fn sudex_get_workspace(host: State<'_, SuDexHost>) -> WorkspaceInfo {
    host.runtime().get_workspace()
}

#[tauri::command]
pub fn sudex_set_workspace(
    host: State<'_, SuDexHost>,
    input: SetWorkspaceInput,
) -> Result<WorkspaceInfo, String> {
    host.runtime().set_workspace(input)
}

#[tauri::command]
pub fn sudex_select_model(
    host: State<'_, SuDexHost>,
    input: SelectModelInput,
) -> Result<SelectModelResult, String> {
    host.runtime().select_model(input)
}

#[tauri::command]
pub fn sudex_grant_external_destination(
    host: State<'_, SuDexHost>,
    provider_id: String,
) -> Result<ProviderProfile, String> {
    host.runtime().grant_external_destination(&provider_id)
}

#[tauri::command]
pub fn sudex_list_providers(host: State<'_, SuDexHost>) -> Result<Vec<ProviderProfile>, String> {
    host.runtime().list_providers()
}

#[tauri::command]
pub fn sudex_save_provider(
    host: State<'_, SuDexHost>,
    input: SaveProviderInput,
) -> Result<ProviderProfile, String> {
    host.runtime().save_provider(input)
}

#[tauri::command]
pub fn sudex_delete_provider(
    host: State<'_, SuDexHost>,
    provider_id: String,
) -> Result<(), String> {
    host.runtime().delete_provider(&provider_id)
}

#[tauri::command]
pub async fn sudex_test_provider(
    host: State<'_, SuDexHost>,
    provider_id: String,
) -> Result<ProviderTestResult, String> {
    host.runtime().test_provider(&provider_id).await
}

#[tauri::command]
pub fn sudex_events_after(
    host: State<'_, SuDexHost>,
    thread_id: Option<String>,
    after_seq: u64,
) -> Vec<RuntimeEvent> {
    host.runtime().events_after(thread_id.as_deref(), after_seq)
}

#[tauri::command]
pub fn sudex_sync_workbench_context(
    host: State<'_, SuDexHost>,
    context: SyncedWorkbenchContext,
) -> Result<(), String> {
    host.sync_workbench_context(context)
}

#[tauri::command]
pub fn sudex_provide_terminal_tail(
    host: State<'_, SuDexHost>,
    response: TerminalTailResponseInput,
) -> Result<(), String> {
    host.provide_terminal_tail(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudex_protocol::{
        ActionState, ApprovalChoice, ConversationItem, ModelOption, SearchStrategy, TurnStatus,
        WireProtocol,
    };
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    async fn accept_http(listener: &TcpListener) -> TcpStream {
        tokio::time::timeout(Duration::from_secs(10), listener.accept())
            .await
            .expect("timed out waiting for HTTP client connection")
            .expect("listener accept failed")
            .0
    }

    async fn read_http_json_body(stream: &mut TcpStream) -> Value {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut tmp).await.unwrap();
            assert!(n > 0, "unexpected EOF in mock HTTP server");
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = std::str::from_utf8(&buf[..header_end]).unwrap();
        let mut content_len = 0usize;
        for line in headers.split("\r\n") {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("content-length") {
                    content_len = v.trim().parse().unwrap_or(0);
                }
            }
        }
        while buf.len() < header_end + content_len {
            let n = stream.read(&mut tmp).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
        serde_json::from_slice(&buf[header_end..header_end + content_len]).unwrap()
    }

    async fn write_sse_ok(mut stream: TcpStream, events: &[String]) {
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        for ev in events {
            stream.write_all(ev.as_bytes()).await.unwrap();
        }
        stream.flush().await.unwrap();
        let _ = stream.shutdown().await;
    }

    #[test]
    fn tool_provider_exposes_only_suterm_managed_tools_and_forbids_arbitrary_local_exec() {
        let (host, provider) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            LocalWorkspace::default(),
            ToolJobs::default(),
        )
        .unwrap();
        let _ = host.runtime();
        let names: Vec<String> = provider.tools().into_iter().map(|t| t.name).collect();
        assert_eq!(
            names,
            vec![
                "suterm_workbench_overview",
                "suterm_terminal_read",
                "suterm_sftp_list_remote",
                "suterm_sftp_list_local_grant",
                "suterm_sftp_queue_status",
                "suterm_sftp_upload",
                "suterm_sftp_download",
            ]
        );
        for forbidden in [
            "file_edit",
            "file_read",
            "workspace_list",
            "workspace_search",
            "command_run",
            "sukit_check",
            "ssh_write",
        ] {
            assert!(
                !names.iter().any(|n| n == forbidden),
                "forbidden local tool must never be exposed in SuTerm: {forbidden}"
            );
        }
    }

    #[tokio::test]
    async fn readonly_terminal_and_context_privacy_never_leak_when_detached() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let captured_bodies = Arc::new(Mutex::new(Vec::<Value>::new()));
        let captured_clone = Arc::clone(&captured_bodies);

        let server = tokio::spawn(async move {
            // Turn 1: without context chip -> plain answer
            let mut s1 = accept_http(&listener).await;
            let b1 = read_http_json_body(&mut s1).await;
            captured_clone.lock().unwrap().push(b1);
            write_sse_ok(
                s1,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"普通回答\"},\"finish_reason\":null}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            // Turn 2: with @Panstar-US-Nano context chip -> calls suterm_workbench_overview + suterm_terminal_read + suterm_sftp_list_local_grant
            let mut s2 = accept_http(&listener).await;
            let b2 = read_http_json_body(&mut s2).await;
            captured_clone.lock().unwrap().push(b2);
            write_sse_ok(
                s2,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_ro_0\",\"type\":\"function\",\"function\":{\"name\":\"suterm_workbench_overview\",\"arguments\":\"{}\"}},{\"index\":1,\"id\":\"call_ro_1\",\"type\":\"function\",\"function\":{\"name\":\"suterm_terminal_read\",\"arguments\":\"{\\\"max_lines\\\":20}\"}},{\"index\":2,\"id\":\"call_ro_2\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_list_local_grant\",\"arguments\":\"{}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s3 = accept_http(&listener).await;
            let b3 = read_http_json_body(&mut s3).await;
            captured_clone.lock().unwrap().push(b3);
            write_sse_ok(
                s3,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"已只读分析终端输出\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;
        });

        let temp_dir = tempfile::tempdir().unwrap();
        std::fs::write(temp_dir.path().join("deploy.yaml"), "replicas: 2\n").unwrap();
        let local_ws = LocalWorkspace::default();
        let jobs = ToolJobs::default();
        let _ctrl = jobs.register_sftp_for_test("sftp-job-1");
        let grant_summary = local_ws
            .bind_for_test("sftp-job-1".into(), temp_dir.path().to_path_buf(), "grant-ro".into(), 1)
            .unwrap();
        assert_eq!(grant_summary.entries.len(), 1);

        let (host, _provider) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            local_ws,
            jobs,
        )
        .unwrap();

        // Sync without context_attached -> recent_tail stripped!
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: Some("sess-1".into()),
            context_attached: false,
            sessions: vec![SyncedTerminalSession {
                session_id: "sess-1".into(),
                host_id: "h-1".into(),
                host_name: "Panstar-US-Nano".into(),
                address_label: "root@198.51.100.8:22".into(),
                status: "connected".into(),
                attempt: 1,
                epoch: Some("ep-1".into()),
                pane_id: None,
                cwd: Some("/srv/app".into()),
                shell_kind: Some("bash".into()),
                recent_tail: Some("\x1b[31mPRIVATE-SECRET-OUTPUT-999\x1b[0m".into()),
                selection_text: None,
            }],
            active_sftp_job_id: Some("sftp-job-1".into()),
            sftp_views: Vec::new(),
        })
        .unwrap();

        let p = host
            .runtime()
            .save_provider(SaveProviderInput {
                id: Some("local-ro".into()),
                name: "Local RO".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "mock-model".into(),
                    label: "Mock Model".into(),
                }],
                default_model: "mock-model".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = host
            .runtime()
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: Some("@Panstar-US-Nano".into()),
                provider_id: Some(p.id),
                model_id: Some("mock-model".into()),
            })
            .unwrap();

        // Turn 1 without context_label -> zero private terminal text sent
        let StartTurnOutcome::Started { turn: t1, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-ro-1".into(),
                text: "你好，解释一下 SSH 端口转发".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };
        assert_eq!(host.runtime().wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

        // Turn 2 with context_attached = true and @Panstar-US-Nano
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: Some("sess-1".into()),
            context_attached: true,
            sessions: vec![SyncedTerminalSession {
                session_id: "sess-1".into(),
                host_id: "h-1".into(),
                host_name: "Panstar-US-Nano".into(),
                address_label: "root@198.51.100.8:22".into(),
                status: "connected".into(),
                attempt: 1,
                epoch: Some("ep-1".into()),
                pane_id: None,
                cwd: Some("/srv/app".into()),
                shell_kind: Some("bash".into()),
                recent_tail: Some("\x1b[31mERROR_NGINX_502_BAD_GATEWAY\x1b[0m\r\n".into()),
                selection_text: None,
            }],
            active_sftp_job_id: Some("sftp-job-1".into()),
            sftp_views: Vec::new(),
        })
        .unwrap();

        let StartTurnOutcome::Started { turn: t2, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-ro-2".into(),
                text: "请分析终端报错".into(),
                context_label: Some("@Panstar-US-Nano".into()),
            })
            .unwrap()
        else {
            panic!("expected started");
        };
        assert_eq!(host.runtime().wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

        server.await.unwrap();
        let bodies = captured_bodies.lock().unwrap();
        let req1_str = serde_json::to_string(&bodies[0]).unwrap();
        assert!(!req1_str.contains("PRIVATE-SECRET-OUTPUT-999"));
        assert!(!req1_str.contains("ERROR_NGINX_502_BAD_GATEWAY"));

        let req2_str = serde_json::to_string(&bodies[1]).unwrap();
        assert!(req2_str.contains("ERROR_NGINX_502_BAD_GATEWAY"));
        assert!(!req2_str.contains("\x1b[31m"), "ANSI escapes must be sanitized");

        let req3_str = serde_json::to_string(&bodies[2]).unwrap();
        assert!(req3_str.contains("ERROR_NGINX_502_BAD_GATEWAY"));
        assert!(req3_str.contains("deploy.yaml"));
        assert!(req3_str.contains("grant-ro"));
    }

    #[tokio::test]
    async fn sftp_upload_and_download_enforce_grant_stamps_approval_and_async_operation_completion() {
        let temp_dir = tempfile::tempdir().unwrap();
        let upload_src = temp_dir.path().join("release.tar.gz");
        std::fs::write(&upload_src, b"tarball-v1-bytes").unwrap();

        let local_ws = LocalWorkspace::default();
        let jobs = ToolJobs::default();
        let sftp_ctrl = jobs.register_sftp_for_test("job-sftp-42");
        let grant = local_ws
            .bind_for_test(
                "job-sftp-42".into(),
                temp_dir.path().to_path_buf(),
                "grant-valid-1".into(),
                3,
            )
            .unwrap();
        assert_eq!(grant.revision, 3);

        let (host, provider) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            local_ws.clone(),
            jobs.clone(),
        )
        .unwrap();
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: None,
            context_attached: false,
            sessions: Vec::new(),
            active_sftp_job_id: Some("job-sftp-42".into()),
            sftp_views: vec![SyncedSftpView {
                job_id: "job-sftp-42".into(),
                host_id: "prod-1".into(),
                host_name: "生产计算节点".into(),
                remote_path: "/opt/releases".into(),
                ready: true,
                cached_entries: vec![SyncedSftpEntry {
                    name: "remote-log.txt".into(),
                    kind: "file".into(),
                    size: Some(512),
                    modified: None,
                }],
                cached_directories: Vec::new(),
            }],
        })
        .unwrap();

        // 1. Forged grant_id or stale revision must fail immediately in `prepare`!
        let bad_grant_req = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "tr".into(),
            tool_call_id: "tc-bad-1".into(),
            name: "suterm_sftp_upload".into(),
            arguments: json!({
                "job_id": "job-sftp-42",
                "grant_id": "forged-grant",
                "revision": 3,
                "file_names": ["release.tar.gz"],
                "remote_directory": "/opt/releases"
            }),
        };
        assert!(provider.prepare(&bad_grant_req).await.is_err());

        let stale_rev_req = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "tr".into(),
            tool_call_id: "tc-bad-2".into(),
            name: "suterm_sftp_download".into(),
            arguments: json!({
                "job_id": "job-sftp-42",
                "grant_id": "grant-valid-1",
                "revision": 2,
                "remote_paths": ["/opt/releases/remote-log.txt"]
            }),
        };
        assert!(provider.prepare(&stale_rev_req).await.is_err());

        // Externally mutating file invalidates `Stamp` in `prepare`!
        std::fs::write(&upload_src, b"tampered-different-length-payload").unwrap();
        let tampered_req = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "tr".into(),
            tool_call_id: "tc-tampered".into(),
            name: "suterm_sftp_upload".into(),
            arguments: json!({
                "job_id": "job-sftp-42",
                "grant_id": "grant-valid-1",
                "revision": 3,
                "file_names": ["release.tar.gz"],
                "remote_directory": "/opt/releases"
            }),
        };
        assert!(provider.prepare(&tampered_req).await.is_err());

        // Re-scan local grant at revision 4 after update
        local_ws
            .bind_for_test(
                "job-sftp-42".into(),
                temp_dir.path().to_path_buf(),
                "grant-valid-1".into(),
                4,
            )
            .unwrap();

        // 2. Full runtime turn: Reject vs ApproveOnce + async Operation lifecycle!
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Turn A (Rejected upload) -> Round 0 tool call, Round 1 acknowledgement
            let mut s1 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s1).await;
            write_sse_ok(
                s1,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_up_reject\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_upload\",\"arguments\":\"{\\\"job_id\\\":\\\"job-sftp-42\\\",\\\"grant_id\\\":\\\"grant-valid-1\\\",\\\"revision\\\":4,\\\"file_names\\\":[\\\"release.tar.gz\\\"],\\\"remote_directory\\\":\\\"/opt/releases\\\"}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s2 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s2).await;
            write_sse_ok(
                s2,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"已按您的决定取消上传。\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            // Turn B (Approved upload + download) -> Round 0 upload + download, Round 1 summary
            let mut s3 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s3).await;
            write_sse_ok(
                s3,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_up_ok\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_upload\",\"arguments\":\"{\\\"job_id\\\":\\\"job-sftp-42\\\",\\\"grant_id\\\":\\\"grant-valid-1\\\",\\\"revision\\\":4,\\\"file_names\\\":[\\\"release.tar.gz\\\"],\\\"remote_directory\\\":\\\"/opt/releases\\\"}\"}},{\"index\":1,\"id\":\"call_dl_ok\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_download\",\"arguments\":\"{\\\"job_id\\\":\\\"job-sftp-42\\\",\\\"grant_id\\\":\\\"grant-valid-1\\\",\\\"revision\\\":4,\\\"remote_paths\\\":[\\\"/opt/releases/remote-log.txt\\\"]}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s4 = accept_http(&listener).await;
            let b4 = read_http_json_body(&mut s4).await;
            let b4_str = serde_json::to_string(&b4).unwrap();
            assert!(b4_str.contains("已提交至 SuTerm SFTP 传输队列"));
            assert!(b4_str.contains("已提交至 SuTerm SFTP 受权下载队列"));
            write_sse_ok(
                s4,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"上传和下载均已排入 SFTP 队列。\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;
        });

        let p = host
            .runtime()
            .save_provider(SaveProviderInput {
                id: Some("local-sftp".into()),
                name: "Local SFTP".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "sftp-agent".into(),
                    label: "SFTP Agent".into(),
                }],
                default_model: "sftp-agent".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = host
            .runtime()
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("sftp-agent".into()),
            })
            .unwrap();

        // Turn A: Reject approval -> 0 tasks enqueued!
        let StartTurnOutcome::Started { turn: turn_a, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-sftp-reject".into(),
                text: "上传 release.tar.gz".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };

        let (approval_id_a, digest_a) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: approval_id_a,
                decision: ApprovalChoice::Reject,
                expected_plan_digest: Some(digest_a),
            })
            .unwrap();
        assert_eq!(host.runtime().wait_for_turn(&turn_a.id).await.unwrap().status, TurnStatus::Completed);
        assert!(sftp_ctrl.all_tasks().0.is_empty(), "Rejected upload must enqueue 0 tasks");

        // Turn B: Approve upload AND approve download -> queued in ToolJobs -> async Succeeded!
        let StartTurnOutcome::Started { turn: turn_b, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-sftp-approve".into(),
                text: "上传 release.tar.gz 并下载 remote-log.txt".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };

        // First approval: upload
        let (approval_up, digest_up) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: approval_up,
                decision: ApprovalChoice::ApproveOnce,
                expected_plan_digest: Some(digest_up),
            })
            .unwrap();

        // Second approval: download
        let (approval_dl, digest_dl) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: approval_dl,
                decision: ApprovalChoice::ApproveOnce,
                expected_plan_digest: Some(digest_dl),
            })
            .unwrap();

        assert_eq!(host.runtime().wait_for_turn(&turn_b.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        // Verify ToolCall finished cleanly while Action items are initially Queued!
        let snap_queued = host.runtime().open_thread(&thread.id).unwrap();
        let queued_actions: Vec<_> = snap_queued
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::Action {
                    turn_id,
                    tool_name,
                    state,
                    operation_id,
                    ..
                } if turn_id == &turn_b.id => {
                    Some((tool_name.clone().unwrap_or_default(), *state, operation_id.clone()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(queued_actions.len(), 2);
        assert_eq!(queued_actions[0].1, ActionState::Queued);
        assert_eq!(queued_actions[1].1, ActionState::Queued);

        // Simulate SFTP actor finishing both upload task and download batch!
        let (enqueued_tasks, _, enqueued_batch) = sftp_ctrl.all_tasks();
        assert_eq!(enqueued_tasks.len(), 1);
        assert!(enqueued_batch.is_some());

        let mut finished_upload = enqueued_tasks[0].clone();
        finished_upload.state = "completed".into();
        finished_upload.bytes = finished_upload.total.unwrap_or(0);
        sftp_ctrl.record_task_for_test(finished_upload);
        sftp_ctrl.update_batch_state_for_test("completed", "下载完成");

        // Poll until background operation watcher updates both Action items to Succeeded!
        let mut both_succeeded = false;
        for _ in 0..50 {
            tokio::time::sleep(Duration::from_millis(30)).await;
            let snap = host.runtime().open_thread(&thread.id).unwrap();
            let states: Vec<ActionState> = snap
                .items
                .iter()
                .filter_map(|it| match it {
                    ConversationItem::Action { turn_id, state, .. } if turn_id == &turn_b.id => {
                        Some(*state)
                    }
                    _ => None,
                })
                .collect();
            if states == vec![ActionState::Succeeded, ActionState::Succeeded] {
                both_succeeded = true;
                break;
            }
        }
        assert!(both_succeeded, "Background watcher must update both SFTP actions to Succeeded");
    }

    #[tokio::test]
    async fn cross_protocol_switch_anthropic_to_openai_and_chinese_short_query_search() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Turn 1: Anthropic Messages SSE
            let mut s1 = accept_http(&listener).await;
            let _b1 = read_http_json_body(&mut s1).await;
            write_sse_ok(
                s1,
                &[
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n".into(),
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"private-anthropic-thought\"}}\n\n".into(),
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig-123\"}}\n\n".into(),
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n".into(),
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n".into(),
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"证书链正常，未发现死锁。\"}}\n\n".into(),
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n".into(),
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n".into(),
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into(),
                ],
            )
            .await;

            // Turn 2: OpenAI Responses SSE (must NOT contain private-anthropic-thought!)
            let mut s2 = accept_http(&listener).await;
            let b2 = read_http_json_body(&mut s2).await;
            let b2_str = serde_json::to_string(&b2).unwrap();
            assert!(!b2_str.contains("private-anthropic-thought"));
            assert!(b2_str.contains("证书链正常"));
            write_sse_ok(
                s2,
                &[
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"端口 443 延迟稳定在 12ms。\"}\n\n".into(),
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_suterm_2\",\"status\":\"completed\"}}\n\n".into(),
                ],
            )
            .await;
        });

        let (host, _) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            LocalWorkspace::default(),
            ToolJobs::default(),
        )
        .unwrap();

        let claude = host
            .runtime()
            .save_provider(SaveProviderInput {
                id: Some("claude-loop".into()),
                name: "Claude Loop".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude Sonnet 4.5".into(),
                }],
                default_model: "claude-sonnet-4-5".into(),
                capabilities: None,
            })
            .unwrap();

        let gpt = host
            .runtime()
            .save_provider(SaveProviderInput {
                id: Some("gpt-loop".into()),
                name: "OpenAI Loop".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = host
            .runtime()
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(claude.id.clone()),
                model_id: Some("claude-sonnet-4-5".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-sw-1".into(),
                text: "排查网关证书与锁竞争".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };
        assert_eq!(host.runtime().wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

        let switched = host
            .runtime()
            .select_model(SelectModelInput {
                thread_id: thread.id.clone(),
                provider_id: gpt.id.clone(),
                model_id: "gpt-5.4".into(),
            })
            .unwrap();
        assert!(switched.applied_immediately);
        assert!(switched
            .snapshot
            .items
            .iter()
            .any(|it| matches!(it, ConversationItem::ModelSwitch { .. })));

        let StartTurnOutcome::Started { turn: t2, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-sw-2".into(),
                text: "继续检查端口延迟".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };
        assert_eq!(host.runtime().wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        // Verify 1~2 char Chinese short-query search
        for short_kw in ["证书", "锁"] {
            let res = host.runtime().search_history(short_kw).unwrap();
            assert_eq!(res.match_strategy, SearchStrategy::SubstringFallback);
            assert!(!res.hits.is_empty(), "Expected search hit for {short_kw}");
        }
    }

    #[tokio::test]
    async fn approve_for_thread_is_strictly_scoped_to_exact_revision_and_plan_digest() {
        let temp_dir = tempfile::tempdir().unwrap();
        std::fs::write(temp_dir.path().join("file_a.txt"), b"alpha-content").unwrap();
        std::fs::write(temp_dir.path().join("file_b.txt"), b"beta-content-secret").unwrap();

        let local_ws = LocalWorkspace::default();
        let jobs = ToolJobs::default();
        let sftp_ctrl = jobs.register_sftp_for_test("job-p0-1");
        local_ws
            .bind_for_test(
                "job-p0-1".into(),
                temp_dir.path().to_path_buf(),
                "grant-p0-1".into(),
                10,
            )
            .unwrap();

        let (host, _) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            local_ws.clone(),
            jobs,
        )
        .unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Turn 1: Upload file_a.txt -> user selects ApproveForThread
            let mut s1 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s1).await;
            write_sse_ok(
                s1,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_a1\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_upload\",\"arguments\":\"{\\\"job_id\\\":\\\"job-p0-1\\\",\\\"grant_id\\\":\\\"grant-p0-1\\\",\\\"revision\\\":10,\\\"file_names\\\":[\\\"file_a.txt\\\"],\\\"remote_directory\\\":\\\"/srv\\\"}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s2 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s2).await;
            write_sse_ok(
                s2,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"file_a 已入队\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            // Turn 2: Model attempts to upload DIFFERENT file_b.txt in same thread -> MUST NOT bypass approval!
            let mut s3 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s3).await;
            write_sse_ok(
                s3,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_b1\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_upload\",\"arguments\":\"{\\\"job_id\\\":\\\"job-p0-1\\\",\\\"grant_id\\\":\\\"grant-p0-1\\\",\\\"revision\\\":10,\\\"file_names\\\":[\\\"file_b.txt\\\"],\\\"remote_directory\\\":\\\"/srv\\\"}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s4 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s4).await;
            write_sse_ok(
                s4,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"file_b 已按指示取消\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            // Turn 3: Revision bumps to 11 -> uploading file_a.txt again MUST ALSO require fresh approval!
            let mut s5 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s5).await;
            write_sse_ok(
                s5,
                &[
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_a2\",\"type\":\"function\",\"function\":{\"name\":\"suterm_sftp_upload\",\"arguments\":\"{\\\"job_id\\\":\\\"job-p0-1\\\",\\\"grant_id\\\":\\\"grant-p0-1\\\",\\\"revision\\\":11,\\\"file_names\\\":[\\\"file_a.txt\\\"],\\\"remote_directory\\\":\\\"/srv\\\"}\"}}]}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;

            let mut s6 = accept_http(&listener).await;
            let _ = read_http_json_body(&mut s6).await;
            write_sse_ok(
                s6,
                &[
                    "data: {\"choices\":[{\"delta\":{\"content\":\"rev=11 已按指示取消\"}}]}\n\n".into(),
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n".into(),
                    "data: [DONE]\n\n".into(),
                ],
            )
            .await;
        });

        let p = host
            .runtime()
            .save_provider(SaveProviderInput {
                id: Some("local-p0-1".into()),
                name: "Local P0-1".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "m".into(),
                    label: "M".into(),
                }],
                default_model: "m".into(),
                capabilities: None,
            })
            .unwrap();
        let thread = host
            .runtime()
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("m".into()),
            })
            .unwrap();

        // Turn 1: ApproveForThread on file_a.txt @ rev=10
        let StartTurnOutcome::Started { turn: t1, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-p01-1".into(),
                text: "上传 file_a.txt".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!();
        };
        let (app_1, dig_1) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: app_1,
                decision: ApprovalChoice::ApproveForThread,
                expected_plan_digest: Some(dig_1),
            })
            .unwrap();
        assert_eq!(host.runtime().wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(sftp_ctrl.all_tasks().0.len(), 1);

        // Turn 2: Different file `file_b.txt` MUST pause for approval!
        let StartTurnOutcome::Started { turn: t2, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-p01-2".into(),
                text: "上传 file_b.txt".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!();
        };
        let (app_2, dig_2) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: app_2,
                decision: ApprovalChoice::Reject,
                expected_plan_digest: Some(dig_2),
            })
            .unwrap();
        assert_eq!(host.runtime().wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(
            sftp_ctrl.all_tasks().0.len(),
            1,
            "file_b.txt must NOT be enqueued without explicit approval"
        );

        // Turn 3: Bump revision to 11 -> file_a.txt MUST ALSO pause for fresh approval!
        local_ws
            .bind_for_test(
                "job-p0-1".into(),
                temp_dir.path().to_path_buf(),
                "grant-p0-1".into(),
                11,
            )
            .unwrap();
        let StartTurnOutcome::Started { turn: t3, .. } = host
            .runtime()
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-p01-3".into(),
                text: "重新上传 file_a.txt".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!();
        };
        let (app_3, dig_3) = wait_for_pending_approval(host.runtime(), &thread.id).await;
        host.runtime()
            .respond_approval(RespondApprovalInput {
                thread_id: thread.id.clone(),
                approval_id: app_3,
                decision: ApprovalChoice::Reject,
                expected_plan_digest: Some(dig_3),
            })
            .unwrap();
        assert_eq!(host.runtime().wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(sftp_ctrl.all_tasks().0.len(), 1);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn terminal_tail_bridge_serde_roundtrip_generation_guard_and_strict_context_isolation() {
        struct MockJsonBridge {
            host_slot: Arc<Mutex<Option<SuDexHost>>>,
            seen_requests: Arc<Mutex<Vec<Value>>>,
            mutate_session_mid_flight: Arc<std::sync::atomic::AtomicBool>,
        }

        impl TerminalTailBridge for MockJsonBridge {
            fn request_tail(&self, payload: &TerminalTailRequestPayload) -> Result<(), String> {
                let wire_json = serde_json::to_value(payload).unwrap();
                self.seen_requests.lock().unwrap().push(wire_json.clone());
                let req_id = wire_json["requestId"].as_str().unwrap().to_string();
                let sess_id = wire_json["sessionId"].as_str().unwrap().to_string();
                let max_lines = wire_json["maxLines"].as_u64().unwrap() as usize;
                let attempt = wire_json["attempt"].as_i64().unwrap();
                let epoch = wire_json["epoch"].as_str().map(str::to_string);
                let pane_id = wire_json["paneId"].as_str().map(str::to_string);
                let should_mutate = self
                    .mutate_session_mid_flight
                    .load(Ordering::SeqCst);
                let host_opt = self.host_slot.lock().unwrap().clone();

                tokio::spawn(async move {
                    if let Some(h) = host_opt {
                        if should_mutate {
                            // Simulate terminal reconnecting to attempt + 1 while tail request is in flight!
                            h.sync_workbench_context(SyncedWorkbenchContext {
                                active_session_id: Some(sess_id.clone()),
                                context_attached: false,
                                sessions: vec![SyncedTerminalSession {
                                    session_id: sess_id.clone(),
                                    host_id: "h-main".into(),
                                    host_name: "Node-A".into(),
                                    address_label: "root@10.0.0.1:22".into(),
                                    status: "connected".into(),
                                    attempt: attempt + 1,
                                    epoch,
                                    pane_id,
                                    cwd: None,
                                    shell_kind: None,
                                    recent_tail: None,
                                    selection_text: None,
                                }],
                                active_sftp_job_id: None,
                                sftp_views: Vec::new(),
                            })
                            .unwrap();
                            return;
                        }
                        let lines: Vec<String> =
                            (1..=max_lines).map(|i| format!("DYNAMIC_LINE_{i}")).collect();
                        let frontend_json = json!({
                            "requestId": req_id,
                            "sessionId": sess_id,
                            "attempt": attempt,
                            "epoch": epoch,
                            "paneId": pane_id,
                            "recentTail": lines.join("\n"),
                            "selectionText": "SELECTED_TOKEN",
                            "cwd": "/var/log/nginx",
                            "shellKind": "zsh"
                        });
                        let parsed: TerminalTailResponseInput =
                            serde_json::from_value(frontend_json).unwrap();
                        h.provide_terminal_tail(parsed).unwrap();
                    }
                });
                Ok(())
            }
        }

        let host_slot = Arc::new(Mutex::new(None));
        let seen_requests = Arc::new(Mutex::new(Vec::new()));
        let mutate_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let bridge = Arc::new(MockJsonBridge {
            host_slot: Arc::clone(&host_slot),
            seen_requests: Arc::clone(&seen_requests),
            mutate_session_mid_flight: Arc::clone(&mutate_flag),
        });

        let (host, provider) = SuDexHost::open_for_test_with_bridge(
            None,
            Arc::new(MemorySecretStore::new()),
            LocalWorkspace::default(),
            ToolJobs::default(),
            Some(bridge),
        )
        .unwrap();
        *host_slot.lock().unwrap() = Some(host.clone());

        // 1. Verify strict `resolve_turn_context` isolation:
        //    - Cross-host `@Node-B` NEVER falls back to active `Node-A` or inactive `Node-B`!
        //    - Disconnected or restored (`attempt < 0`) session NEVER resolves context!
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: Some("sess-a".into()),
            context_attached: true,
            sessions: vec![
                SyncedTerminalSession {
                    session_id: "sess-a".into(),
                    host_id: "ha".into(),
                    host_name: "Node-A".into(),
                    address_label: "root@10.0.0.1:22".into(),
                    status: "connected".into(),
                    attempt: 2,
                    epoch: Some("ep-9".into()),
                    pane_id: Some("%1".into()),
                    cwd: Some("/srv".into()),
                    shell_kind: Some("bash".into()),
                    recent_tail: Some("NODE_A_TAIL".into()),
                    selection_text: None,
                },
                SyncedTerminalSession {
                    session_id: "sess-b".into(),
                    host_id: "hb".into(),
                    host_name: "Node-B".into(),
                    address_label: "root@10.0.0.2:22".into(),
                    status: "connected".into(),
                    attempt: 1,
                    epoch: Some("ep-2".into()),
                    pane_id: None,
                    cwd: None,
                    shell_kind: None,
                    recent_tail: Some("NODE_B_SHOULD_BE_STRIPPED".into()),
                    selection_text: None,
                },
            ],
            active_sftp_job_id: None,
            sftp_views: Vec::new(),
        })
        .unwrap();
        assert!(provider.resolve_turn_context("@Node-A").unwrap().contains("NODE_A_TAIL"));
        assert!(
            provider.resolve_turn_context("@Node-B").is_none(),
            "Must never leak inactive session or cross-host active session"
        );

        // Restored disconnected session (`attempt = -1`) must return None for `resolve_turn_context` AND fail `suterm_terminal_read`!
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: Some("sess-restored".into()),
            context_attached: true,
            sessions: vec![SyncedTerminalSession {
                session_id: "sess-restored".into(),
                host_id: "hr".into(),
                host_name: "Node-Restored".into(),
                address_label: "root@10.0.0.3:22".into(),
                status: "disconnected".into(),
                attempt: -1,
                epoch: None,
                pane_id: None,
                cwd: None,
                shell_kind: None,
                recent_tail: Some("STALE_RESTORED_TEXT".into()),
                selection_text: None,
            }],
            active_sftp_job_id: None,
            sftp_views: Vec::new(),
        })
        .unwrap();
        assert!(provider.resolve_turn_context("@Node-Restored").is_none());

        let (_, mut cancel_rx) = watch::channel(false);
        let restored_call = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "turn-r".into(),
            tool_call_id: "tc-r".into(),
            name: "suterm_terminal_read".into(),
            arguments: json!({}),
        };
        assert!(
            provider
                .execute_verified(&restored_call, &mut cancel_rx)
                .await
                .is_err(),
            "Restored stub attempt < 0 must be rejected"
        );

        // No active_session_id (`None`) must NOT implicitly fall back to `sessions.first()`!
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: None,
            context_attached: false,
            sessions: vec![SyncedTerminalSession {
                session_id: "sess-bg".into(),
                host_id: "hbg".into(),
                host_name: "Node-BG".into(),
                address_label: "root@10.0.0.4:22".into(),
                status: "connected".into(),
                attempt: 1,
                epoch: None,
                pane_id: None,
                cwd: None,
                shell_kind: None,
                recent_tail: None,
                selection_text: None,
            }],
            active_sftp_job_id: None,
            sftp_views: Vec::new(),
        })
        .unwrap();
        assert!(provider
            .execute_verified(&restored_call, &mut cancel_rx)
            .await
            .is_err());

        // 2. Verify `context_attached == false` + `max_lines = 100` round-trips through JSON `TerminalTailBridge` AND does NOT pollute `snapshot`!
        host.sync_workbench_context(SyncedWorkbenchContext {
            active_session_id: Some("sess-live".into()),
            context_attached: false,
            sessions: vec![SyncedTerminalSession {
                session_id: "sess-live".into(),
                host_id: "h-main".into(),
                host_name: "Node-A".into(),
                address_label: "root@10.0.0.1:22".into(),
                status: "connected".into(),
                attempt: 2,
                epoch: Some("ep-9".into()),
                pane_id: Some("%1".into()),
                cwd: None,
                shell_kind: None,
                recent_tail: None,
                selection_text: None,
            }],
            active_sftp_job_id: None,
            sftp_views: Vec::new(),
        })
        .unwrap();

        let live_call = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "turn-live".into(),
            tool_call_id: "tc-live".into(),
            name: "suterm_terminal_read".into(),
            arguments: json!({ "max_lines": 100 }),
        };
        let out = provider
            .execute_verified(&live_call, &mut cancel_rx)
            .await
            .unwrap();
        assert!(out.output_text.contains("DYNAMIC_LINE_1"));
        assert!(out.output_text.contains("DYNAMIC_LINE_100"));
        assert!(out.output_text.contains("SELECTED_TOKEN"));

        let reqs = seen_requests.lock().unwrap();
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0]["maxLines"], 100);
        assert_eq!(reqs[0]["attempt"], 2);
        assert_eq!(reqs[0]["epoch"], "ep-9");
        assert_eq!(reqs[0]["paneId"], "%1");
        drop(reqs);

        // Shared `snapshot` MUST remain unpolluted (`recent_tail` is still None)!
        let snap_after = host.context.lock().unwrap().snapshot.clone();
        assert!(snap_after.sessions[0].recent_tail.is_none());
        assert!(snap_after.sessions[0].selection_text.is_none());

        // 3. Mid-flight reconnect (`attempt` changes from 2 to 3) MUST fail closed!
        mutate_flag.store(true, Ordering::SeqCst);
        let stale_err = provider
            .execute_verified(&live_call, &mut cancel_rx)
            .await
            .unwrap_err();
        assert!(stale_err.contains("原终端状态已变化"));
    }

    #[tokio::test]
    async fn dead_sftp_paused_interrupted_tasks_converge_and_reset_page_cancels_watchers() {
        let temp_dir = tempfile::tempdir().unwrap();
        std::fs::write(temp_dir.path().join("pkg.bin"), b"0123456789abcdef").unwrap();

        let local_ws = LocalWorkspace::default();
        let jobs = ToolJobs::default();
        let sftp_ctrl = jobs.register_sftp_for_test("job-disc-1");
        local_ws
            .bind_for_test(
                "job-disc-1".into(),
                temp_dir.path().to_path_buf(),
                "grant-disc".into(),
                1,
            )
            .unwrap();

        let (_host, provider) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            local_ws,
            jobs.clone(),
        )
        .unwrap();

        // 1. Pre-cancelled `cancel_rx` must reject upload before enqueuing!
        let (_, mut pre_cancelled_rx) = watch::channel(true);
        let cancelled_call = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "turn-c".into(),
            tool_call_id: "tc-c".into(),
            name: "suterm_sftp_upload".into(),
            arguments: json!({
                "job_id": "job-disc-1",
                "grant_id": "grant-disc",
                "revision": 1,
                "file_names": ["pkg.bin"],
                "remote_directory": "/tmp"
            }),
        };
        assert!(provider
            .execute_verified(&cancelled_call, &mut pre_cancelled_rx)
            .await
            .is_err());
        assert!(sftp_ctrl.all_tasks().0.is_empty());

        // 2. Enqueue live upload + download, then simulate connection disconnect while upload is "paused" and download batch is "paused"!
        let (_, mut active_rx) = watch::channel(false);
        let up_out = provider
            .execute_verified(&cancelled_call, &mut active_rx)
            .await
            .unwrap();
        let up_op_id = up_out.operation_id.unwrap();

        let dl_call = ToolCallRequest {
            thread_id: "t".into(),
            turn_id: "turn-c".into(),
            tool_call_id: "tc-dl".into(),
            name: "suterm_sftp_download".into(),
            arguments: json!({
                "job_id": "job-disc-1",
                "grant_id": "grant-disc",
                "revision": 1,
                "remote_paths": ["/tmp/remote.log"]
            }),
        };
        let dl_out = provider
            .execute_verified(&dl_call, &mut active_rx)
            .await
            .unwrap();
        let dl_op_id = dl_out.operation_id.unwrap();
        assert_eq!(provider.operations.lock().unwrap().len(), 2);

        let mut paused_task = sftp_ctrl.all_tasks().0[0].clone();
        paused_task.state = "paused".into();
        sftp_ctrl.record_task_for_test(paused_task.clone());
        sftp_ctrl.update_batch_state_for_test("paused", "连接中断已暂停");

        // While connection is still alive, both remain non-terminal (`Queued` / `Running`)
        assert_eq!(provider.query(&up_op_id).await.unwrap(), OperationState::Queued);
        assert_eq!(provider.query(&dl_op_id).await.unwrap(), OperationState::Running);

        // Now mark SFTP job disconnected (`!job_alive`)!
        jobs.finish_sftp_for_test("job-disc-1");
        let (up_dead_state, _, _) = SuTermToolProvider::evaluate_target_state(
            &jobs,
            &TrackedSftpTarget::UploadTasks {
                job_id: "job-disc-1".into(),
                task_ids: vec![paused_task.id.clone()],
            },
        );
        assert_eq!(up_dead_state, OperationState::Failed);

        // Also verify "transferring" when `!job_alive` maps to `Unknown` (uncertain)!
        let mut mid_transfer = paused_task;
        mid_transfer.state = "transferring".into();
        sftp_ctrl.record_task_for_test(mid_transfer.clone());
        let (up_uncertain_state, _, _) = SuTermToolProvider::evaluate_target_state(
            &jobs,
            &TrackedSftpTarget::UploadTasks {
                job_id: "job-disc-1".into(),
                task_ids: vec![mid_transfer.id],
            },
        );
        assert_eq!(up_uncertain_state, OperationState::Unknown);

        // Wait briefly -> watchers must converge on terminal state and clean up `provider.operations`!
        for _ in 0..30 {
            if provider.operations.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            provider.operations.lock().unwrap().is_empty(),
            "Watchers must exit and remove finished operations upon SFTP disconnect"
        );

        // 3. Verify `reset_page()` immediately clears active operations and wakes watchers!
        let _ctrl2 = jobs.register_sftp_for_test("job-disc-2");
        let local_ws2 = LocalWorkspace::default();
        local_ws2
            .bind_for_test(
                "job-disc-2".into(),
                temp_dir.path().to_path_buf(),
                "grant-disc-2".into(),
                1,
            )
            .unwrap();
        let (host2, provider2) = SuDexHost::open_for_test(
            None,
            Arc::new(MemorySecretStore::new()),
            local_ws2,
            jobs,
        )
        .unwrap();
        let call2 = ToolCallRequest {
            thread_id: "t2".into(),
            turn_id: "turn-2".into(),
            tool_call_id: "tc-2".into(),
            name: "suterm_sftp_upload".into(),
            arguments: json!({
                "job_id": "job-disc-2",
                "grant_id": "grant-disc-2",
                "revision": 1,
                "file_names": ["pkg.bin"],
                "remote_directory": "/tmp"
            }),
        };
        let _ = provider2
            .execute_verified(&call2, &mut active_rx)
            .await
            .unwrap();
        assert_eq!(provider2.operations.lock().unwrap().len(), 1);
        host2.reset_page();
        assert!(provider2.operations.lock().unwrap().is_empty());
    }

    async fn wait_for_pending_approval(
        rt: &Arc<SuDexRuntime>,
        thread_id: &str,
    ) -> (String, String) {
        for _ in 0..100 {
            if let Ok(snap) = rt.open_thread(thread_id) {
                for item in snap.items {
                    if let ConversationItem::Approval {
                        approval_id,
                        plan_digest,
                        decision: None,
                        cancelled: false,
                        ..
                    } = item
                    {
                        return (approval_id, plan_digest);
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        panic!("timed out waiting for pending approval card");
    }
}
