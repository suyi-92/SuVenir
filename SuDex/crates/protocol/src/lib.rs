use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

fn default_true() -> bool {
    true
}

fn default_json_object() -> serde_json::Value {
    serde_json::json!({ "type": "object", "properties": {} })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum WireProtocol {
    OpenAiResponses,
    OpenAiChatCompletions,
    AnthropicMessages,
}

impl WireProtocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenAiResponses => "openAiResponses",
            Self::OpenAiChatCompletions => "openAiChatCompletions",
            Self::AnthropicMessages => "anthropicMessages",
        }
    }

    pub fn from_db(value: &str) -> Option<Self> {
        match value {
            "openAiResponses" => Some(Self::OpenAiResponses),
            "openAiChatCompletions" => Some(Self::OpenAiChatCompletions),
            "anthropicMessages" => Some(Self::AnthropicMessages),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReasoningEffort {
    #[default]
    Auto,
    Low,
    Medium,
    High,
    Xhigh,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "low" => Self::Low,
            "medium" => Self::Medium,
            "high" => Self::High,
            "xhigh" | "x-high" | "very_high" => Self::Xhigh,
            _ => Self::Auto,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalMode {
    #[default]
    ConfirmWrites,
    WorkspaceAuto,
}

impl ApprovalMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConfirmWrites => "confirmWrites",
            Self::WorkspaceAuto => "workspaceAuto",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value.trim() {
            "workspaceAuto" => Self::WorkspaceAuto,
            _ => Self::ConfirmWrites,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapabilities {
    pub supports_tools: bool,
    pub supports_vision: bool,
    pub supports_reasoning: bool,
    pub context_window: Option<u32>,
}

impl Default for ModelCapabilities {
    fn default() -> Self {
        Self {
            supports_tools: true,
            supports_vision: false,
            supports_reasoning: false,
            context_window: Some(128_000),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProfile {
    pub id: String,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub has_api_key: bool,
    pub is_local_loopback: bool,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    pub external_consent_granted: bool,
    pub verified_at: Option<i64>,
    pub capabilities: ModelCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    pub capabilities: Option<ModelCapabilities>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderTestResult {
    pub ok: bool,
    pub provider_id: String,
    pub latency_ms: u64,
    pub message: String,
    pub verified_at: Option<i64>,
    #[serde(default)]
    pub resolved_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProviderDraftInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    pub protocol: WireProtocol,
    pub endpoint: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    #[serde(default)]
    pub model_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchProviderModelsInput {
    #[serde(default)]
    pub provider_id: Option<String>,
    pub protocol: WireProtocol,
    pub endpoint: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchModelsResult {
    pub models: Vec<ModelOption>,
    pub resolved_url: String,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCodexConfigResult {
    pub imported_count: usize,
    #[serde(default)]
    pub imported_provider_ids: Vec<String>,
    #[serde(default)]
    pub imported_provider_names: Vec<String>,
    #[serde(default)]
    pub active_provider_id: Option<String>,
    #[serde(default)]
    pub active_model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateThreadSettingsInput {
    pub thread_id: String,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSelection {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TurnStatus {
    Running,
    Completed,
    Cancelled,
    Interrupted,
    Failed,
}

impl TurnStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
            Self::Failed => "failed",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "running" => Self::Running,
            "completed" => Self::Completed,
            "cancelled" => Self::Cancelled,
            "interrupted" => Self::Interrupted,
            _ => Self::Failed,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OperationState {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
}

impl OperationState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Succeeded => "succeeded",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Unknown => "unknown",
        }
    }

    pub fn from_db(value: &str) -> Self {
        match value {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "succeeded" => Self::Succeeded,
            "failed" => Self::Failed,
            "cancelled" => Self::Cancelled,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionState {
    Proposed,
    AwaitingApproval,
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApprovalChoice {
    ApproveOnce,
    ApproveForThread,
    Reject,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NoticeTone {
    Neutral,
    Info,
    Positive,
    Warning,
    Danger,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    pub id: String,
    pub thread_id: String,
    pub client_command_id: String,
    pub provider_id: String,
    pub model_id: String,
    pub status: TurnStatus,
    pub error: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceInfo {
    #[serde(default)]
    pub root_path: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub is_git_repo: bool,
    #[serde(default)]
    pub has_sukit_skill: bool,
    #[serde(default)]
    pub has_sukit_checker: bool,
    #[serde(default)]
    pub recent_workspaces: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetWorkspaceInput {
    #[serde(default)]
    pub root_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RespondApprovalInput {
    pub thread_id: String,
    pub approval_id: String,
    pub decision: ApprovalChoice,
    #[serde(default)]
    pub expected_plan_digest: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachmentInput {
    pub name: String,
    pub mime_type: String,
    pub base64_data: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachmentMeta {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub byte_len: u64,
    #[serde(default)]
    pub preview_data_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsage {
    pub estimated_tokens: u32,
    pub context_window: u32,
    pub usage_percent: u8,
    pub active_message_count: u32,
    pub has_compaction_summary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactThreadInput {
    pub thread_id: String,
    #[serde(default)]
    pub focus_note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactThreadResult {
    pub snapshot: ThreadSnapshot,
    pub compacted_count: u32,
    pub used_model_summary: bool,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoActionInput {
    pub thread_id: String,
    pub item_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ConversationItem {
    UserMessage {
        id: String,
        turn_id: String,
        text: String,
        context_label: Option<String>,
        #[serde(default)]
        referenced_files: Vec<String>,
        #[serde(default)]
        attachments: Vec<ImageAttachmentMeta>,
        created_at: i64,
    },
    AssistantMessage {
        id: String,
        turn_id: String,
        text: String,
        #[serde(default)]
        reasoning_text: Option<String>,
        provider_id: String,
        model_id: String,
        streaming: bool,
        interrupted: bool,
        created_at: i64,
    },
    Action {
        id: String,
        turn_id: String,
        #[serde(default)]
        assistant_item_id: Option<String>,
        tool_call_id: String,
        #[serde(default)]
        tool_name: Option<String>,
        #[serde(default)]
        arguments_json: Option<String>,
        verb: String,
        target_label: String,
        #[serde(default)]
        detail: Option<String>,
        #[serde(default)]
        output_text: Option<String>,
        #[serde(default)]
        diff_preview: Option<String>,
        #[serde(default)]
        exit_code: Option<i32>,
        state: ActionState,
        #[serde(default)]
        operation_id: Option<String>,
        #[serde(default)]
        artifact_ref: Option<String>,
        #[serde(default)]
        undo_token: Option<String>,
        #[serde(default)]
        undone: bool,
        created_at: i64,
    },
    Approval {
        id: String,
        turn_id: String,
        approval_id: String,
        title: String,
        scope_label: String,
        #[serde(default)]
        steps: Vec<String>,
        plan_digest: String,
        #[serde(default)]
        diff_preview: Option<String>,
        #[serde(default)]
        decision: Option<ApprovalChoice>,
        #[serde(default)]
        cancelled: bool,
        created_at: i64,
    },
    ModelSwitch {
        id: String,
        turn_id: Option<String>,
        from_label: String,
        to_label: String,
        note: String,
        created_at: i64,
    },
    SystemNotice {
        id: String,
        turn_id: Option<String>,
        tone: NoticeTone,
        text: String,
        created_at: i64,
    },
}

impl ConversationItem {
    pub fn id(&self) -> &str {
        match self {
            Self::UserMessage { id, .. }
            | Self::AssistantMessage { id, .. }
            | Self::Action { id, .. }
            | Self::Approval { id, .. }
            | Self::ModelSwitch { id, .. }
            | Self::SystemNotice { id, .. } => id,
        }
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::UserMessage { .. } => "userMessage",
            Self::AssistantMessage { .. } => "assistantMessage",
            Self::Action { .. } => "action",
            Self::Approval { .. } => "approval",
            Self::ModelSwitch { .. } => "modelSwitch",
            Self::SystemNotice { .. } => "systemNotice",
        }
    }

    pub fn created_at(&self) -> i64 {
        match self {
            Self::UserMessage { created_at, .. }
            | Self::AssistantMessage { created_at, .. }
            | Self::Action { created_at, .. }
            | Self::Approval { created_at, .. }
            | Self::ModelSwitch { created_at, .. }
            | Self::SystemNotice { created_at, .. } => *created_at,
        }
    }

    pub fn turn_id(&self) -> Option<&str> {
        match self {
            Self::UserMessage { turn_id, .. }
            | Self::AssistantMessage { turn_id, .. }
            | Self::Action { turn_id, .. }
            | Self::Approval { turn_id, .. } => Some(turn_id),
            Self::ModelSwitch { turn_id, .. } | Self::SystemNotice { turn_id, .. } => {
                turn_id.as_deref()
            }
        }
    }

    pub fn search_body(&self) -> String {
        match self {
            Self::UserMessage { text, .. } => text.clone(),
            Self::AssistantMessage { text, .. } => text.clone(),
            Self::Action {
                verb,
                target_label,
                detail,
                tool_name,
                ..
            } => {
                let mut parts = vec![verb.as_str(), target_label.as_str()];
                if let Some(tn) = tool_name.as_deref() {
                    if !tn.trim().is_empty() {
                        parts.push(tn);
                    }
                }
                if let Some(extra) = detail.as_deref() {
                    if !extra.trim().is_empty() {
                        parts.push(extra);
                    }
                }
                parts.join(" ")
            }
            Self::Approval {
                title, scope_label, ..
            } => format!("{title} {scope_label}"),
            Self::ModelSwitch { .. } | Self::SystemNotice { .. } => String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub id: String,
    pub title: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub active_provider_id: String,
    pub active_model_id: String,
    pub pending_model_switch: Option<ModelSelection>,
    pub has_local_history: bool,
    pub running_turn_id: Option<String>,
    pub updated_at: i64,
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    #[serde(default)]
    pub approval_mode: ApprovalMode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSnapshot {
    pub id: String,
    pub title: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub active_provider_id: String,
    pub active_model_id: String,
    pub pending_model_switch: Option<ModelSelection>,
    pub has_local_history: bool,
    pub turns: Vec<TurnRecord>,
    pub items: Vec<ConversationItem>,
    pub latest_seq: u64,
    pub updated_at: i64,
    #[serde(default)]
    pub reasoning_effort: ReasoningEffort,
    #[serde(default)]
    pub approval_mode: ApprovalMode,
    #[serde(default)]
    pub context_usage: Option<ContextUsage>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateThreadInput {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartTurnInput {
    pub thread_id: String,
    pub client_command_id: String,
    pub text: String,
    #[serde(default)]
    pub context_label: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
    #[serde(default)]
    pub referenced_files: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<ImageAttachmentInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum StartTurnOutcome {
    Started {
        turn: TurnRecord,
        snapshot: ThreadSnapshot,
    },
    Deduplicated {
        turn: TurnRecord,
        snapshot: ThreadSnapshot,
    },
    DestinationConsentRequired {
        thread_id: String,
        provider_id: String,
        provider_name: String,
        endpoint: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectModelInput {
    pub thread_id: String,
    pub provider_id: String,
    pub model_id: String,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub approval_mode: Option<ApprovalMode>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectModelResult {
    pub applied_immediately: bool,
    pub note: String,
    pub snapshot: ThreadSnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RuntimeEventPayload {
    AssistantDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        text: String,
    },
    AssistantReasoningDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        text: String,
    },
    ActionOutputDelta {
        turn_id: String,
        item_id: String,
        delta: String,
        output_text: String,
    },
    ItemUpserted {
        item: ConversationItem,
    },
    TurnUpdated {
        turn: TurnRecord,
    },
    ThreadSummaryUpdated {
        summary: ThreadSummary,
    },
    DestinationConsentRequired {
        provider_id: String,
        provider_name: String,
        endpoint: String,
    },
    WorkspaceUpdated {
        workspace: WorkspaceInfo,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeEvent {
    pub seq: u64,
    pub thread_id: String,
    pub timestamp: i64,
    pub payload: RuntimeEventPayload,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HistoryBucket {
    Today,
    Yesterday,
    Previous7Days,
    Older,
}

impl HistoryBucket {
    pub fn label(self) -> &'static str {
        match self {
            Self::Today => "今天",
            Self::Yesterday => "昨天",
            Self::Previous7Days => "近 7 天",
            Self::Older => "更早",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryGroup {
    pub bucket: HistoryBucket,
    pub label: String,
    pub threads: Vec<ThreadSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOverview {
    pub groups: Vec<HistoryGroup>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SearchStrategy {
    Fts5Trigram,
    SubstringFallback,
    RecentOverview,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearchHit {
    pub thread_id: String,
    pub thread_title: String,
    pub item_id: Option<String>,
    pub snippet: String,
    pub scope_label: Option<String>,
    #[serde(default)]
    pub workspace_root: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearchResult {
    pub query: String,
    pub match_strategy: SearchStrategy,
    pub hits: Vec<HistorySearchHit>,
}

// ---------------------------------------------------------------------------
// Battle 3: Skills, System Prompt Presets, and External MCP Client DTOs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SkillScope {
    Project,
    Global,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub scope: SkillScope,
    pub source_label: String,
    pub root_dir: String,
    pub skill_file_path: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRuleInfo {
    pub filename: String,
    pub path: String,
    #[serde(default)]
    pub char_count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillsOverview {
    #[serde(default)]
    pub skills: Vec<SkillEntry>,
    #[serde(default)]
    pub project_rules: Vec<ProjectRuleInfo>,
    #[serde(default)]
    pub workspace_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub content: String,
    #[serde(default)]
    pub is_builtin: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePromptPresetInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptsOverview {
    #[serde(default)]
    pub presets: Vec<PromptPreset>,
    #[serde(default)]
    pub active_preset_id: Option<String>,
    #[serde(default)]
    pub project_rules: Vec<ProjectRuleInfo>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpTransportKind {
    Stdio,
    StreamableHttp,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum McpApprovalPolicy {
    #[default]
    AlwaysAsk,
    ReadOnlyHintAuto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub name: String,
    pub qualified_name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_json_object")]
    pub input_schema: serde_json::Value,
    #[serde(default)]
    pub read_only_hint: bool,
    #[serde(default)]
    pub destructive_hint: bool,
    #[serde(default)]
    pub disabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerProfile {
    pub id: String,
    pub name: String,
    pub transport: McpTransportKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env_keys: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub has_auth_token: bool,
    #[serde(default)]
    pub is_local_loopback: bool,
    #[serde(default)]
    pub approval_policy: McpApprovalPolicy,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
    #[serde(default)]
    pub cached_tools: Vec<McpToolInfo>,
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveMcpServerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub transport: McpTransportKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub auth_token: Option<String>,
    #[serde(default)]
    pub clear_auth_token: bool,
    #[serde(default)]
    pub approval_policy: McpApprovalPolicy,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerTestResult {
    pub ok: bool,
    pub server_id: String,
    pub latency_ms: u64,
    pub message: String,
    #[serde(default)]
    pub server_info: Option<String>,
    #[serde(default)]
    pub tools: Vec<McpToolInfo>,
    #[serde(default)]
    pub checked_at: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCodexMcpResult {
    #[serde(default)]
    pub imported_count: usize,
    #[serde(default)]
    pub imported_server_ids: Vec<String>,
    #[serde(default)]
    pub imported_server_names: Vec<String>,
    #[serde(default)]
    pub skipped_notices: Vec<String>,
    #[serde(default)]
    pub message: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tagged_conversation_item_uses_camel_case_fields() {
        let item = ConversationItem::AssistantMessage {
            id: "item-1".into(),
            turn_id: "turn-1".into(),
            text: "你好".into(),
            reasoning_text: Some("内部推理内容不应被全文检索".into()),
            provider_id: "openai".into(),
            model_id: "gpt-5.4".into(),
            streaming: false,
            interrupted: false,
            created_at: 1234,
        };
        let json = serde_json::to_value(&item).unwrap();
        assert_eq!(json["kind"], "assistantMessage");
        assert_eq!(json["turnId"], "turn-1");
        assert_eq!(json["providerId"], "openai");
        assert_eq!(json["modelId"], "gpt-5.4");
        assert_eq!(json["createdAt"], 1234);
        assert_eq!(json["reasoningText"], "内部推理内容不应被全文检索");
        assert_eq!(item.search_body(), "你好");
        assert!(!item.search_body().contains("内部推理"));
    }

    #[test]
    fn legacy_assistant_and_inputs_deserialize_with_defaults() {
        let legacy_assistant = r#"{
            "kind": "assistantMessage",
            "id": "a1",
            "turnId": "t1",
            "text": "ok",
            "providerId": "openai",
            "modelId": "gpt-5.4",
            "streaming": false,
            "interrupted": false,
            "createdAt": 1
        }"#;
        let parsed: ConversationItem = serde_json::from_str(legacy_assistant).unwrap();
        match parsed {
            ConversationItem::AssistantMessage { reasoning_text, .. } => {
                assert!(reasoning_text.is_none());
            }
            _ => panic!("expected AssistantMessage"),
        }

        let legacy_start = r#"{
            "threadId": "th1",
            "clientCommandId": "c1",
            "text": "hello",
            "contextLabel": null
        }"#;
        let start_input: StartTurnInput = serde_json::from_str(legacy_start).unwrap();
        assert!(start_input.reasoning_effort.is_none());
        assert!(start_input.approval_mode.is_none());
    }

    #[test]
    fn legacy_stage1_action_and_approval_json_deserialize_cleanly() {
        let legacy_action = r#"{
            "kind": "action",
            "id": "act-legacy-1",
            "turnId": "turn-1",
            "toolCallId": "call-1",
            "verb": "读取配置",
            "targetLabel": "nginx.conf",
            "detail": "listen 443",
            "state": "succeeded",
            "operationId": "op-1",
            "artifactRef": null,
            "createdAt": 100
        }"#;
        let parsed_action: ConversationItem = serde_json::from_str(legacy_action).unwrap();
        match parsed_action {
            ConversationItem::Action {
                tool_name,
                arguments_json,
                output_text,
                diff_preview,
                exit_code,
                state,
                ..
            } => {
                assert_eq!(state, ActionState::Succeeded);
                assert!(tool_name.is_none());
                assert!(arguments_json.is_none());
                assert!(output_text.is_none());
                assert!(diff_preview.is_none());
                assert!(exit_code.is_none());
            }
            _ => panic!("expected Action"),
        }

        let legacy_approval = r#"{
            "kind": "approval",
            "id": "app-legacy-1",
            "turnId": "turn-1",
            "approvalId": "approval-1",
            "title": "确认修改文件",
            "scopeLabel": "src/App.tsx",
            "steps": ["写入变更"],
            "planDigest": "abc123",
            "decision": null,
            "createdAt": 200
        }"#;
        let parsed_approval: ConversationItem = serde_json::from_str(legacy_approval).unwrap();
        match parsed_approval {
            ConversationItem::Approval {
                diff_preview,
                decision,
                cancelled,
                ..
            } => {
                assert!(diff_preview.is_none());
                assert!(decision.is_none());
                assert!(!cancelled);
            }
            _ => panic!("expected Approval"),
        }
    }
}
