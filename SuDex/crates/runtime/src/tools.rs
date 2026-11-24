use serde::{Deserialize, Serialize};
use std::future::Future;
use std::pin::Pin;
use sudex_protocol::{OperationState, WorkspaceInfo};
use tokio::sync::watch;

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

    fn workspace_info(&self) -> WorkspaceInfo {
        WorkspaceInfo::default()
    }

    fn set_workspace(&self, _root_path: Option<String>) -> Result<WorkspaceInfo, String> {
        Err("当前工具提供方不支持绑定工作区目录".into())
    }

    fn system_instructions(&self) -> Option<String> {
        None
    }

    fn resolve_turn_context(&self, _context_label: &str) -> Option<String> {
        None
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

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction>;

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput>;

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
