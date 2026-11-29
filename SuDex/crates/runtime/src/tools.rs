use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use sudex_protocol::{
    BackgroundProcessInfo, FilePreviewResult, GitCommitResult, GitWorkingTreeOverview,
    OperationState, PreviewFileApplyResult, WorkspaceInfo, WorktreeMergeOutcome,
};
use tokio::sync::watch;

pub type OutputChunkSink = Arc<dyn Fn(&str) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoEditResult {
    pub file_path: String,
    pub detail: String,
}

#[derive(Debug, Clone)]
pub struct RecordedFileEdit {
    pub undo_token: String,
    pub file_path: String,
    pub existed_before: bool,
    pub existed_after: bool,
    pub old_sha256: String,
    pub new_sha256: String,
    pub old_bytes: Vec<u8>,
    pub new_bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceFileDigest {
    pub status_code: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    pub description: String,
    pub input_schema: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRequest {
    pub thread_id: String,
    pub turn_id: String,
    pub tool_call_id: String,
    pub name: String,
    pub arguments: serde_json::Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedAction {
    pub verb: String,
    pub target_label: String,
    pub detail: Option<String>,
    pub requires_approval: bool,
    #[serde(default)]
    pub approval_category: Option<String>,
    pub approval_title: Option<String>,
    pub approval_steps: Vec<String>,
    pub plan_digest: Option<String>,
    #[serde(default)]
    pub diff_preview: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolExecutionOutput {
    pub operation_id: Option<String>,
    pub state: OperationState,
    pub output_text: String,
    pub detail: Option<String>,
    #[serde(default)]
    pub diff_preview: Option<String>,
    #[serde(default)]
    pub exit_code: Option<i32>,
    pub artifact_ref: Option<String>,
}

/// Unforgeable execution token minted solely by the runtime turn coordinator
/// after `prepare` (and user approval when required) succeeds.
/// Intentionally omits `Deserialize` and carries a private field so model JSON
/// can never construct a permit directly.
#[derive(Debug)]
pub struct ExecutionPermit {
    turn_id: String,
    tool_call_id: String,
    _private: (),
}

impl ExecutionPermit {
    pub(crate) fn mint(turn_id: impl Into<String>, tool_call_id: impl Into<String>) -> Self {
        Self {
            turn_id: turn_id.into(),
            tool_call_id: tool_call_id.into(),
            _private: (),
        }
    }

    pub fn turn_id(&self) -> &str {
        &self.turn_id
    }

    pub fn tool_call_id(&self) -> &str {
        &self.tool_call_id
    }
}

pub type BoxToolFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, String>> + Send + 'a>>;

pub trait ToolProvider: Send + Sync {
    fn tools(&self) -> Vec<ToolSpec>;

    fn tools_for(&self, _workspace_root: Option<&str>) -> Vec<ToolSpec> {
        self.tools()
    }

    fn workspace_git_branch(&self, _root: &str) -> Option<String> {
        None
    }

    fn workspace_info(&self) -> WorkspaceInfo {
        WorkspaceInfo::default()
    }

    fn set_workspace(&self, _root_path: Option<String>) -> Result<WorkspaceInfo, String> {
        Err("当前工具提供方不支持绑定工作区目录".into())
    }

    fn system_instructions(&self) -> Option<String> {
        None
    }

    fn system_instructions_for(&self, _workspace_root: Option<&str>) -> Option<String> {
        self.system_instructions()
    }

    fn resolve_turn_context(&self, _context_label: &str) -> Option<String> {
        None
    }

    fn list_workspace_files(&self, _query: &str, _limit: usize) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }

    fn list_workspace_files_in(
        &self,
        _workspace_root: Option<&str>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<String>, String> {
        self.list_workspace_files(query, limit)
    }

    fn resolve_referenced_file(&self, _rel_path: &str) -> Result<(String, String), String> {
        Err("当前工具提供方不支持引用本地工作区文件".into())
    }

    fn resolve_referenced_file_in(
        &self,
        _workspace_root: Option<&str>,
        rel_path: &str,
    ) -> Result<(String, String), String> {
        self.resolve_referenced_file(rel_path)
    }

    /// Returns true ONLY when this tool provider explicitly certifies that the
    /// already-prepared action is eligible for `ApprovalMode::WorkspaceAuto`
    /// automatic approval (for example, workspace-scoped `file_edit` after path,
    /// protected-path, and optimistic-lock checks). Defaults to `false` so
    /// external hosts (such as `SuTermToolProvider`) and arbitrary shell
    /// commands never bypass explicit user confirmation.
    fn supports_workspace_auto(
        &self,
        _call: &ToolCallRequest,
        _prepared: &PreparedAction,
    ) -> bool {
        false
    }

    /// Returns true ONLY when this tool provider explicitly certifies that the
    /// already-prepared action is eligible for `ApprovalMode::FullAccess`
    /// automatic execution (for example, workspace `file_edit` or safety-checked
    /// workspace `command_run` after `validate_command_safety` blocked protected
    /// paths and destructive flags). Defaults to `false` so external hosts
    /// (such as `SuTermToolProvider`) and MCP tools never bypass user confirmation.
    fn supports_full_access(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
    ) -> bool {
        self.supports_workspace_auto(call, prepared)
    }

    /// Returns true when `tool_name` may be a side-effect-free read-only tool
    /// eligible for parallel lookahead preparation without mutating staged state.
    fn is_read_only_tool_name(&self, _tool_name: &str) -> bool {
        false
    }

    /// Returns true ONLY when the already-prepared `call` (`!prepared.requires_approval`)
    /// is side-effect-free and safe to execute concurrently alongside sibling read-only
    /// calls in the same model step. Defaults to `false`.
    fn is_parallel_read_only(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
    ) -> bool {
        !prepared.requires_approval && self.is_read_only_tool_name(&call.name)
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction>;

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput>;

    fn execute_streaming<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
        _on_output_chunk: Option<OutputChunkSink>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        self.execute(call, permit, cancel_rx)
    }

    /// Optional hook allowing workspace coding providers to hand back a safe undo
    /// token for a just-succeeded `file_edit` call without altering the
    /// `ToolExecutionOutput` struct layout shared with external hosts (e.g. SuTerm).
    fn take_edit_undo_token(&self, _turn_id: &str, _tool_call_id: &str) -> Option<String> {
        None
    }

    fn has_undo_token(&self, _undo_token: &str) -> bool {
        false
    }

    fn undo_file_edit(&self, _undo_token: &str) -> Result<UndoEditResult, String> {
        Err("当前工具提供方不支持撤销文件修改".into())
    }

    fn undo_file_edit_in(
        &self,
        _workspace_root: Option<&str>,
        undo_token: &str,
    ) -> Result<UndoEditResult, String> {
        self.undo_file_edit(undo_token)
    }

    fn take_edit_ledger_entry(
        &self,
        _turn_id: &str,
        _tool_call_id: &str,
    ) -> Option<RecordedFileEdit> {
        None
    }

    fn take_edit_ledger_entries(
        &self,
        turn_id: &str,
        tool_call_id: &str,
    ) -> Vec<RecordedFileEdit> {
        self.take_edit_ledger_entry(turn_id, tool_call_id)
            .into_iter()
            .collect()
    }

    fn restore_file_bytes_in(
        &self,
        _workspace_root: Option<&str>,
        _rel_path: &str,
        _expected_current_sha256: &str,
        _existed_before: bool,
        _target_bytes: &[u8],
        _target_sha256: &str,
    ) -> Result<UndoEditResult, String> {
        Err("当前工具提供方不支持按持久化快照恢复文件".into())
    }

    #[allow(clippy::too_many_arguments)]
    fn restore_file_state_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        existed_currently: bool,
        expected_current_sha256: &str,
        existed_before: bool,
        target_bytes: &[u8],
        target_sha256: &str,
    ) -> Result<UndoEditResult, String> {
        if existed_currently {
            self.restore_file_bytes_in(
                workspace_root,
                rel_path,
                expected_current_sha256,
                existed_before,
                target_bytes,
                target_sha256,
            )
        } else {
            Err("当前工具提供方不支持恢复已删除的工作区文件".into())
        }
    }

    fn preview_file_apply_in(
        &self,
        _workspace_root: Option<&str>,
        _rel_path: &str,
        _new_content: &str,
    ) -> Result<PreviewFileApplyResult, String> {
        Err("当前工具提供方不支持预览代码块写入差异".into())
    }

    fn apply_file_content_in(
        &self,
        _workspace_root: Option<&str>,
        _rel_path: &str,
        _new_content: &str,
        _expected_base_sha256: Option<&str>,
    ) -> Result<(RecordedFileEdit, String, u32, u32), String> {
        Err("当前工具提供方不支持受控应用代码块到工作区".into())
    }

    fn inspect_workspace_file_sha256(
        &self,
        _workspace_root: Option<&str>,
        _rel_path: &str,
    ) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn capture_workspace_dirty_digest(
        &self,
        _workspace_root: Option<&str>,
    ) -> Option<BTreeMap<String, WorkspaceFileDigest>> {
        None
    }

    fn compute_unified_diff(
        &self,
        _rel_path: &str,
        _old_text: &str,
        _new_text: &str,
    ) -> Option<(String, u32, u32)> {
        None
    }

    fn read_file_preview_in(
        &self,
        _workspace_root: Option<&str>,
        _rel_path: &str,
        _focus_line: Option<usize>,
        _context_lines: usize,
    ) -> Result<FilePreviewResult, String> {
        Err("当前工具提供方不支持源码只读预览".into())
    }

    fn suggest_command_prefix(
        &self,
        _call: &ToolCallRequest,
        _prepared: &PreparedAction,
    ) -> Option<String> {
        None
    }

    fn matches_allowed_command_prefix(
        &self,
        _call: &ToolCallRequest,
        _prepared: &PreparedAction,
        _allowed_prefixes: &[String],
    ) -> Option<String> {
        None
    }

    fn create_managed_worktree(
        &self,
        _repo_root: &str,
        _worktree_parent_dir: &std::path::Path,
        _slug: &str,
    ) -> Result<(String, String), String> {
        Err("当前工具提供方不支持创建受管 Git Worktree".into())
    }

    fn cleanup_managed_worktree(
        &self,
        _base_root: &str,
        _worktree_path: &str,
        _branch_name: &str,
    ) -> Result<bool, String> {
        Ok(false)
    }

    fn inspect_git_working_tree(
        &self,
        _workspace_root: Option<&str>,
        _worktree_branch: Option<&str>,
        _worktree_base_root: Option<&str>,
    ) -> Result<GitWorkingTreeOverview, String> {
        Ok(GitWorkingTreeOverview::default())
    }

    fn build_git_review_context(&self, _workspace_root: Option<&str>) -> Result<String, String> {
        Err("当前工具提供方不支持读取本地 Git 仓库变更".into())
    }

    fn commit_git_changes(
        &self,
        _workspace_root: Option<&str>,
        _paths: &[String],
        _message: &str,
    ) -> Result<GitCommitResult, String> {
        Err("当前工具提供方不支持执行本地 Git 提交".into())
    }

    fn merge_managed_worktree(
        &self,
        _base_root: &str,
        _worktree_path: &str,
        _branch_name: &str,
        _commit_message: Option<&str>,
    ) -> Result<WorktreeMergeOutcome, String> {
        Err("当前工具提供方不支持合入受管 Git Worktree".into())
    }

    fn normalize_command_prefix_rule(&self, _raw: &str) -> Result<String, String> {
        Err("当前工具提供方不支持校验安全命令前缀".into())
    }

    fn list_background_processes(
        &self,
        _workspace_root: Option<&str>,
    ) -> Result<Vec<BackgroundProcessInfo>, String> {
        Ok(Vec::new())
    }

    fn stop_background_process<'a>(
        &'a self,
        _workspace_root: Option<&'a str>,
        _handle_id: &'a str,
    ) -> BoxToolFuture<'a, BackgroundProcessInfo> {
        Box::pin(async { Err("当前工具提供方不支持停止受管后台进程".into()) })
    }

    fn shutdown_background_processes(&self) {}

    fn query<'a>(&'a self, operation_id: &'a str) -> BoxToolFuture<'a, OperationState>;

    fn cancel<'a>(&'a self, operation_id: &'a str) -> BoxToolFuture<'a, ()>;
}

#[derive(Default)]
pub struct NoopToolProvider;

impl ToolProvider for NoopToolProvider {
    fn tools(&self) -> Vec<ToolSpec> {
        Vec::new()
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
        let name = call.name.clone();
        Box::pin(async move { Err(format!("当前未启用工具：{name}")) })
    }

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        _permit: ExecutionPermit,
        _cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        let name = call.name.clone();
        Box::pin(async move { Err(format!("当前未启用工具：{name}")) })
    }

    fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
        Box::pin(async { Ok(OperationState::Unknown) })
    }

    fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}
