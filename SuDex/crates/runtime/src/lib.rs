pub mod attachments;
pub mod codex_import;
pub mod context;
pub mod credentials;
pub mod edit_blobs;
pub mod extensions;
pub mod history;
pub mod mcp;
pub mod providers;
pub mod shared_providers;
pub mod skills;
pub mod spill;
pub mod sse;
pub mod subagent;
mod thread_memory;
pub mod tools;
pub mod web_fetch;

use crate::attachments::{AttachmentStore, MAX_ATTACHMENTS_PER_TURN};
use crate::codex_import::{
    default_codex_dir, parse_codex_config_dir, parse_local_mcp_sources,
};
use crate::context::{
    compile_provider_request_full, compute_portable_history_hash,
    estimate_context_usage_for_route, filter_pure_failed_turn_items, StoredContinuation,
    ADAPTER_VERSION,
};
use crate::credentials::{resolve_request_url, validate_endpoint, SecretStore};
use crate::edit_blobs::{EditBlobStore, EMPTY_SHA256};
use crate::extensions::{
    is_builtin_preset_id, merged_prompt_presets, resolve_active_prompt_preset, ExtensionsTracker,
    McpServerRecord, MAX_PROMPT_PRESET_CHARS,
};
use crate::history::{FileChangeRow, HistoryStore};
use crate::mcp::{
    describe_mcp_target_sanitized, mcp_tool_requires_approval, normalize_mcp_input_schema,
    qualify_mcp_tool_name, sanitize_mcp_server_id, server_config_fingerprint,
    validate_mcp_server_record, append_mcp_tool_specs, search_mcp_tools, McpCatalog, McpManager, MCP_DIRECT_TOOL_LIMIT,
};
use crate::providers::{
    fetch_models_from_endpoint_with_fallback, probe_endpoint_with_fallback,
    stream_provider_response_with_options_and_retry,
    stream_provider_response_with_reasoning_and_fallback, CompletedToolCall, StreamProviderOptions,
    StreamTermination,
};
use crate::shared_providers::{
    providers_differ_from_defaults, SharedProvidersTracker, SharedReadError,
};
use crate::skills::{
    read_enabled_skill_file, scan_skills_and_rules, validate_enabled_skill_path,
    ScannedSkillsBundle,
};
use crate::spill::{
    execute_builtin_tool_output_read, prepare_builtin_tool_output_read, tool_output_read_spec,
    SpillStore,
};
use crate::subagent::{
    ask_user_spec, delegate_subagent_spec, format_ask_user_tool_output, parse_ask_user_arguments,
    prepare_builtin_ask_user, prepare_builtin_subagent,
};
use crate::tools::{
    ExecutionPermit, NoopToolProvider, OutputChunkSink, PreparedAction, ToolCallRequest,
    ToolExecutionOutput, ToolProvider, ToolSpec,
};
use crate::web_fetch::{execute_builtin_web_fetch, prepare_builtin_web_fetch, web_fetch_spec};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use sudex_protocol::{
    ActionState, AllowedPrefixesOverview, ApplyFileContentInput, ApplyFileContentResult,
    ApprovalChoice, ApprovalMode, BackgroundProcessInfo, CancelQueuedPromptInput,
    CompactThreadInput, CompactThreadResult, ConversationItem, CreateThreadInput,
    EnqueuePromptInput, FetchModelsResult, FetchProviderModelsInput, FileChangeSource,
    FileNetDiffEntry, FilePreviewResult, ForkThreadInput, GitCommitInput, GitCommitResult,
    GitWorkingTreeOverview, HistoryOverview, HistorySearchResult, ImageAttachmentMeta,
    ImportCodexConfigResult, ImportCodexMcpResult, InboxDeliveryMode, InspectGitWorkingTreeInput,
    IsolateThreadWorktreeInput, McpApprovalPolicy, McpServerProfile, McpServerTestResult,
    McpToolInfo, McpTransportKind, MergeThreadWorktreeInput, MergeThreadWorktreeResult,
    ModelSelection, NoticeTone, OperationState, PreviewFileApplyInput, PreviewFileApplyResult,
    PromptPreset, PromptsOverview, ProviderProfile, ProviderTestResult, QueuedPromptItem,
    ReadFilePreviewInput, ReasoningEffort, RenameThreadInput, RespondApprovalInput,
    RespondUserInput, RevertFileInput, RevertFileResult, RuntimeEvent, RuntimeEventPayload,
    SaveMcpServerInput, SavePromptPresetInput, SaveProviderInput, SelectModelInput,
    SelectModelResult, SetWorkspaceInput, SkillEntry, SkillsOverview, StartTurnInput,
    StartTurnOutcome, StopBackgroundProcessInput, TestProviderDraftInput, TextAttachmentInput,
    TextAttachmentMeta, ThreadSnapshot, ThreadSummary, TodoItem, TodoStatus, TurnRecord,
    TurnStatus, UndoActionInput, UndoTurnInput, UndoTurnResult, UpdateAllowedPrefixInput,
    UpdateThreadSettingsInput, WorkspaceInfo, WorkspaceScopeInput,
};
use tokio::sync::{broadcast, oneshot, watch, Notify};

const EVENT_RING_CAPACITY: usize = 2048;
pub const MAX_TOOL_ROUNDS: usize = 16;
pub const ULTRA_MAX_TOOL_ROUNDS: usize = 32;
const MAX_ACTION_OUTPUT_TEXT_BYTES: usize = 32 * 1024;
const MAX_REFERENCED_FILES_PER_TURN: usize = 6;
const ACTION_DELTA_THROTTLE_MS: u64 = 50;
const ACTION_DELTA_THROTTLE_BYTES: usize = 1024;
const COMPACTION_MODEL_TIMEOUT_SECS: u64 = 20;
const AUTO_COMPACT_PRESSURE_PERCENT: u8 = 90;
pub const MAX_PARALLEL_READONLY_TOOLS: usize = 6;
pub const MAX_TEXT_ATTACHMENTS_PER_TURN: usize = 4;
pub const MAX_TEXT_ATTACHMENT_BYTES: usize = 512 * 1024;
const INLINE_TEXT_ATTACHMENT_BYTES: usize = 12 * 1024;
const TEXT_ATTACHMENT_HEAD_BYTES: usize = 6 * 1024;
const TEXT_ATTACHMENT_TAIL_BYTES: usize = 4 * 1024;

pub fn is_forbidden_text_attachment_filename(name: &str) -> bool {
    let trimmed = name.trim().replace('\\', "/");
    let base = trimmed.rsplit('/').next().unwrap_or(&trimmed).trim();
    if base.is_empty() {
        return true;
    }
    let lower = base.to_ascii_lowercase();
    lower == ".env"
        || lower.starts_with(".env.")
        || lower == ".envrc"
        || lower.starts_with(".env_")
        || lower.starts_with(".env-")
        || lower.ends_with(".pem")
        || lower.ends_with(".key")
        || lower.ends_with(".pfx")
        || lower.ends_with(".p12")
        || lower.ends_with(".kdbx")
        || lower.starts_with("id_rsa")
        || lower.starts_with("id_ed25519")
        || lower.starts_with("id_ecdsa")
        || lower == "credentials.json"
        || lower == "secrets.json"
        || lower == ".npmrc"
        || lower == ".netrc"
        || lower == ".pypirc"
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutoCompactTrigger {
    Pressure,
    OverflowError,
}

#[derive(Clone)]
enum ToolDispatchRoute {
    BuiltinSkillRead,
    BuiltinToolOutputRead,
    BuiltinMcpSearch,
    BuiltinTodoWrite,
    BuiltinSubagent,
    BuiltinAskUser,
    BuiltinWebFetch,
    ExternalMcp {
        server: Arc<McpServerRecord>,
        tool: McpToolInfo,
    },
    HostProvider,
}

pub(crate) fn is_context_overflow_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("context_length_exceeded")
        || lower.contains("context_window_exceeded")
        || lower.contains("maximum context length")
        || lower.contains("prompt is too long")
        || lower.contains("reduce the length of the messages")
        || lower.contains("exceeds the model's maximum context")
        || lower.contains("exceeds maximum input")
        || lower.contains("max_prompt_tokens")
        || msg.contains("上下文长度超限")
        || msg.contains("超出最大上下文")
        || msg.contains("输入长度超过")
        || msg.contains("tokens 超过上限")
    {
        return true;
    }
    let mentions_context_or_tokens = lower.contains("context window")
        || lower.contains("context limit")
        || lower.contains("token limit")
        || lower.contains("tokens");
    let mentions_overflow = lower.contains("exceed")
        || lower.contains("overflow")
        || lower.contains("too long")
        || lower.contains("too large")
        || lower.contains("string_above_max_length");
    mentions_context_or_tokens && mentions_overflow
}

fn select_balanced_auto_compact_slice(
    eligible: &[(i64, ConversationItem)],
    active_turn_id: &str,
    aggressive_for_overflow: bool,
) -> Vec<(i64, ConversationItem)> {
    if eligible.is_empty() {
        return Vec::new();
    }

    // Partition `eligible` into tool-pairing-balanced units:
    // - `[UserMessage]`
    // - `[AssistantMessage, Action*, ...]` (an assistant message and all its paired tool actions)
    // - `[Action]` (standalone legacy action if any)
    let mut units: Vec<Vec<(i64, ConversationItem)>> = Vec::new();
    let mut idx = 0usize;
    while idx < eligible.len() {
        match &eligible[idx].1 {
            ConversationItem::UserMessage { .. } => {
                units.push(vec![eligible[idx].clone()]);
                idx += 1;
            }
            ConversationItem::AssistantMessage { id: asst_id, .. } => {
                let mut group = vec![eligible[idx].clone()];
                let parent_id = asst_id.clone();
                idx += 1;
                while idx < eligible.len() {
                    match &eligible[idx].1 {
                        ConversationItem::Action {
                            assistant_item_id, ..
                        } if assistant_item_id.as_deref() == Some(parent_id.as_str())
                            || assistant_item_id.is_none() =>
                        {
                            group.push(eligible[idx].clone());
                            idx += 1;
                        }
                        _ => break,
                    }
                }
                units.push(group);
            }
            _ => {
                units.push(vec![eligible[idx].clone()]);
                idx += 1;
            }
        }
    }

    if units.is_empty() {
        return Vec::new();
    }

    let unit_chars = |u: &[(i64, ConversationItem)]| -> usize {
        u.iter()
            .map(|(_, it)| match it {
                ConversationItem::UserMessage { text, .. } => text.chars().count(),
                ConversationItem::AssistantMessage { text, .. } => text.chars().count(),
                ConversationItem::Action {
                    detail,
                    output_text,
                    ..
                } => {
                    detail.as_deref().map_or(0, |s| s.chars().count())
                        + output_text.as_deref().map_or(0, |s| s.chars().count())
                }
                _ => 0,
            })
            .sum()
    };

    let first_active_unit = units.iter().position(|u| {
        u.first()
            .and_then(|(_, it)| it.turn_id())
            .is_some_and(|tid| tid == active_turn_id)
    });

    // Prefer compacting completed prior turns first whenever prior turns hold meaningful weight,
    // keeping the active turn's UserMessage and in-progress steps verbatim.
    if let Some(active_u_idx) = first_active_unit {
        if active_u_idx > 0 {
            let prior_chars: usize = units[..active_u_idx].iter().map(|u| unit_chars(u)).sum();
            let active_units_len = units.len() - active_u_idx;
            if active_units_len <= 2 || prior_chars >= 240 {
                return units[..active_u_idx].iter().flatten().cloned().collect();
            }
        }
    }

    // Otherwise (single giant multi-step turn or tiny prior turns), compact earlier balanced units
    // while retaining the latest unit (either the active UserMessage at round 0 or latest tool step).
    if units.len() >= 3 {
        return units[..units.len() - 1].iter().flatten().cloned().collect();
    }

    // Extreme fallback ONLY on confirmed provider overflow when `[UserMessage, HugeStep1]` alone
    // exceeded the model's context window: compact both into the summary so the turn can recover.
    if aggressive_for_overflow && units.len() == 2 {
        let total_chars: usize = units.iter().map(|u| unit_chars(u)).sum();
        if total_chars >= 160 {
            return units.into_iter().flatten().collect();
        }
    }

    Vec::new()
}

struct PendingApprovalGate {
    approval_item_id: String,
    approval_id: String,
    plan_digest: String,
    approval_category: String,
    suggested_prefix: Option<String>,
    workspace_root: Option<String>,
    worktree_base_root: Option<String>,
    tx: oneshot::Sender<ApprovalChoice>,
}

struct PendingUserInputGate {
    item_id: String,
    request_id: String,
    tx: oneshot::Sender<RespondUserInput>,
}

struct ActiveTurnState {
    turn_id: String,
    provider_id: String,
    bound_workspace_root: Option<String>,
    global_ws_at_turn_start: Option<String>,
    assistant_item_id: Option<String>,
    cancel_tx: watch::Sender<bool>,
    live_text: Arc<Mutex<String>>,
    live_reasoning: Arc<Mutex<String>>,
    live_action_output: Arc<Mutex<Option<(String, String)>>>,
    pending_approval: Option<PendingApprovalGate>,
    pending_user_input: Option<PendingUserInputGate>,
}

impl ActiveTurnState {
    fn has_pending_interaction(&self) -> bool {
        self.pending_approval.is_some() || self.pending_user_input.is_some()
    }
}

/// Unified coordination lock holding both persistent SQLite store and in-memory
/// running turn handles so all turn start, idempotency deduplication, model
/// switching, approval gates, and turn teardown transitions execute atomically
/// with zero lock inversion or TOCTOU gaps.
struct RuntimeCoordState {
    memory: HashMap<String, thread_memory::ThreadMemory>,
    store: HistoryStore,
    shared_providers: Option<SharedProvidersTracker>,
    edit_blobs: Arc<EditBlobStore>,
    running_turns: HashMap<String, ActiveTurnState>,
    /// Threads currently executing exclusive maintenance (`compact_thread` or `undo_action_edit`)
    busy_threads: HashSet<String>,
    /// `(thread_id, workspace_root, approval_category)` session-level grants
    thread_approvals: HashSet<(String, Option<String>, String)>,
}

struct ThreadBusyGuard<'a> {
    state: &'a Mutex<RuntimeCoordState>,
    thread_id: String,
}

impl<'a> Drop for ThreadBusyGuard<'a> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.busy_threads.remove(&self.thread_id);
        }
    }
}

impl RuntimeCoordState {
    fn running_thread_ids(&self) -> HashSet<String> {
        self.running_turns.keys().cloned().collect()
    }

    fn pending_approval_thread_ids(&self) -> HashSet<String> {
        self.running_turns
            .iter()
            .filter(|(_, st)| st.has_pending_interaction())
            .map(|(tid, _)| tid.clone())
            .collect()
    }

    fn sync_providers_from_shared(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        let records = match tracker.read_if_changed() {
            Ok(Some(recs)) => recs,
            Ok(None) => return Ok(()),
            Err(SharedReadError::Corrupt(_)) => {
                // Corrupt JSON, unsupported version, or empty providers: quarantine aside
                // and degrade gracefully to local SQLite providers without blocking reads/saves.
                let _ = tracker.quarantine_corrupt_file();
                return Ok(());
            }
            Err(SharedReadError::TransientIoOrLock(_)) => {
                // Transient lock timeout or OS file contention: skip this sync pass and keep
                // existing local SQLite/in-memory providers WITHOUT quarantining the valid file.
                return Ok(());
            }
        };
        let mut profiles = Vec::with_capacity(records.len());
        for rec in &records {
            let has_key = secrets.has_api_key(&rec.id).unwrap_or(false);
            if let Ok(profile) = rec.to_provider_profile(has_key) {
                profiles.push(profile);
            }
        }
        if profiles.is_empty() {
            let _ = tracker.quarantine_corrupt_file();
            return Ok(());
        }
        self.store.replace_all_providers(&profiles, now_millis())?;
        Ok(())
    }

    fn flush_providers_to_shared(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        let profiles = self.store.list_providers(secrets)?;
        tracker.write_profiles(&profiles)
    }

    fn init_shared_providers(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        if tracker.path.exists() {
            match tracker.read_if_changed() {
                Ok(Some(records)) => {
                    let mut profiles = Vec::with_capacity(records.len());
                    for rec in &records {
                        let has_key = secrets.has_api_key(&rec.id).unwrap_or(false);
                        if let Ok(profile) = rec.to_provider_profile(has_key) {
                            profiles.push(profile);
                        }
                    }
                    if profiles.is_empty() {
                        let _ = tracker.quarantine_corrupt_file();
                    } else {
                        self.store.replace_all_providers(&profiles, now_millis())?;
                    }
                }
                Ok(None) => {}
                Err(SharedReadError::Corrupt(_)) => {
                    let _ = tracker.quarantine_corrupt_file();
                }
                Err(SharedReadError::TransientIoOrLock(_)) => {
                    // Never quarantine intact shared config on transient lock/I/O contention.
                }
            }
        } else {
            let current = self.store.list_providers(secrets)?;
            let to_write = if providers_differ_from_defaults(&current) {
                current
            } else {
                crate::credentials::default_provider_templates()
            };
            if to_write != self.store.list_providers(secrets)? {
                self.store.replace_all_providers(&to_write, now_millis())?;
            }
            let final_profiles = self.store.list_providers(secrets)?;
            tracker.write_profiles(&final_profiles)?;
        }
        Ok(())
    }

    fn load_snapshot_with_live_overlay(
        &self,
        thread_id: &str,
        latest_seq: u64,
        tools: &dyn ToolProvider,
        secrets: &dyn SecretStore,
        system_instructions: Option<&str>,
    ) -> Result<Option<ThreadSnapshot>, String> {
        let Some(mut snapshot) = self.store.load_snapshot(thread_id, latest_seq)? else {
            return Ok(None);
        };
        if let Some(active) = self.running_turns.get(thread_id) {
            if let Some(active_item_id) = active.assistant_item_id.as_deref() {
                let live_txt = active.live_text.lock().ok().map(|g| g.clone());
                let live_rsn = active.live_reasoning.lock().ok().map(|g| g.clone());
                for item in &mut snapshot.items {
                    if let ConversationItem::AssistantMessage {
                        id,
                        text,
                        reasoning_text,
                        streaming,
                        ..
                    } = item
                    {
                        if *id == active_item_id {
                            if let Some(ref t) = live_txt {
                                *text = t.clone();
                            }
                            if let Some(ref r) = live_rsn {
                                if !r.is_empty() {
                                    *reasoning_text = Some(r.clone());
                                }
                            }
                            *streaming = true;
                        }
                    }
                }
            }
            if let Ok(live_act_guard) = active.live_action_output.lock() {
                if let Some((ref act_id, ref live_out)) = *live_act_guard {
                    if !live_out.is_empty() {
                        for item in &mut snapshot.items {
                            if let ConversationItem::Action {
                                id,
                                output_text,
                                state,
                                ..
                            } = item
                            {
                                if id == act_id && *state == ActionState::Running {
                                    *output_text = Some(live_out.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
        self.populate_snapshot_metadata(&mut snapshot, tools, secrets, system_instructions);
        Ok(Some(snapshot))
    }

    fn populate_snapshot_metadata(
        &self,
        snapshot: &mut ThreadSnapshot,
        tools: &dyn ToolProvider,
        secrets: &dyn SecretStore,
        system_instructions: Option<&str>,
    ) {
        let ledger_rows = self
            .store
            .list_file_changes(&snapshot.id)
            .unwrap_or_default();
        let valid_ledger_tokens: HashSet<&str> = ledger_rows
            .iter()
            .filter(|r| !r.undone && (!r.existed_before || self.edit_blobs.has_blob(&r.old_sha256)))
            .filter_map(|r| r.undo_token.as_deref())
            .collect();

        // Preserve persistent ledger undo tokens across restarts while stripping undone/missing ones.
        for item in &mut snapshot.items {
            if let ConversationItem::Action {
                undo_token, undone, ..
            } = item
            {
                if *undone
                    || undo_token.as_deref().is_some_and(|tok| {
                        !valid_ledger_tokens.contains(tok) && !tools.has_undo_token(tok)
                    })
                {
                    *undo_token = None;
                }
            }
        }

        snapshot.net_file_diffs = build_net_file_diffs(
            &ledger_rows,
            snapshot.workspace_root.as_deref(),
            tools,
            self.edit_blobs.as_ref(),
        );

        let resolved_caps = self
            .store
            .get_provider(&snapshot.active_provider_id, secrets)
            .ok()
            .flatten()
            .map(|p| {
                sudex_protocol::resolve_model_capabilities(
                    p.protocol,
                    &snapshot.active_model_id,
                    Some(&p.capabilities),
                )
            })
            .unwrap_or_else(|| {
                sudex_protocol::resolve_model_capabilities(
                    sudex_protocol::WireProtocol::OpenAiResponses,
                    &snapshot.active_model_id,
                    None,
                )
            });
        let default_context_window = resolved_caps.context_window;
        let row_opt = self.store.get_thread_row(&snapshot.id).ok().flatten();
        let effective_override = row_opt
            .as_ref()
            .and_then(|r| r.context_window_override)
            .or(snapshot.context_window_override);
        let context_window = effective_override.unwrap_or(default_context_window);
        snapshot.context_window_override = effective_override;
        let cutoff_seq = row_opt.as_ref().and_then(|r| r.compaction_cutoff_seq);
        let summary = row_opt.as_ref().and_then(|r| r.compaction_summary.as_deref());
        let turn_contexts = self.store.list_turn_contexts(&snapshot.id).ok();

        let active_items: Vec<ConversationItem> =
            if let Ok(items_with_seq) = self.store.list_items_with_seq(&snapshot.id) {
                let raw_active: Vec<ConversationItem> = items_with_seq
                    .into_iter()
                    .filter(|(seq, _)| cutoff_seq.map(|c| *seq > c).unwrap_or(true))
                    .map(|(_, item)| item)
                    .collect();
                filter_pure_failed_turn_items(&raw_active, &snapshot.turns)
            } else {
                filter_pure_failed_turn_items(&snapshot.items, &snapshot.turns)
            };

        let mut usage = estimate_context_usage_for_route(
            system_instructions,
            summary,
            &active_items,
            &snapshot.items,
            turn_contexts.as_ref(),
            context_window,
            Some((&snapshot.active_provider_id, &snapshot.active_model_id)),
        );
        usage.auto_compact_token_limit = Some(resolved_caps.auto_compact_threshold(
            context_window,
            effective_override.is_some(),
            None,
        ));
        usage.effective_context_tokens =
            Some(resolved_caps.usable_context_tokens(context_window, effective_override.is_some()));
        if let Some(memory) = self.memory.get(&snapshot.id) {
            usage.last_step_cache_hit_percent = memory.cache_percent;
            usage.cache_status_note = memory.cache_note.map(str::to_owned);
        }
        snapshot.context_usage = Some(usage);
    }
}

#[derive(Debug, Clone, Default)]
pub struct SuDexRuntimeConfig {
    pub shared_providers_path: Option<PathBuf>,
    pub extensions_path: Option<PathBuf>,
    pub global_skill_roots: Option<Vec<(PathBuf, String)>>,
    pub worktrees_dir: Option<PathBuf>,
}

pub struct SuDexRuntime {
    state: Mutex<RuntimeCoordState>,
    extensions: Mutex<ExtensionsTracker>,
    global_skill_roots: Vec<(PathBuf, String)>,
    worktrees_dir: PathBuf,
    mcp: McpManager,
    secrets: Arc<dyn SecretStore>,
    tools: Arc<dyn ToolProvider>,
    attachments: Arc<AttachmentStore>,
    spills: Arc<SpillStore>,
    edit_blobs: Arc<EditBlobStore>,
    http: reqwest::Client,
    http_h1: reqwest::Client,
    http_loopback: reqwest::Client,
    allow_loopback_web_fetch_for_tests: AtomicBool,
    retry_base_backoff_ms_for_tests: AtomicU64,
    seq_counter: AtomicU64,
    id_counter: AtomicU64,
    event_ring: Mutex<VecDeque<RuntimeEvent>>,
    event_tx: broadcast::Sender<RuntimeEvent>,
    turn_done_notify: Notify,
}

impl SuDexRuntime {
    pub fn open(
        db_path: &Path,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
    ) -> Result<Arc<Self>, String> {
        Self::open_with_shared_providers(db_path, None, secrets, tools)
    }

    pub fn open_with_shared_providers(
        db_path: &Path,
        shared_providers_path: Option<&Path>,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
    ) -> Result<Arc<Self>, String> {
        Self::open_with_config(
            db_path,
            SuDexRuntimeConfig {
                shared_providers_path: shared_providers_path.map(Path::to_path_buf),
                extensions_path: None,
                global_skill_roots: None,
                worktrees_dir: None,
            },
            secrets,
            tools,
        )
    }

    pub fn open_with_config(
        db_path: &Path,
        config: SuDexRuntimeConfig,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
    ) -> Result<Arc<Self>, String> {
        let store = HistoryStore::open(db_path, secrets.as_ref(), now_millis())?;
        let base_dir = db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let attachments_dir = base_dir.join("attachments");
        let spills_dir = base_dir.join("spills");
        let edit_blobs_dir = base_dir.join("edit-blobs");
        let worktrees_dir = config
            .worktrees_dir
            .unwrap_or_else(|| base_dir.join("worktrees"));
        let extensions = match config.extensions_path {
            Some(path) => ExtensionsTracker::on_disk(path),
            None => ExtensionsTracker::in_memory(),
        };
        Self::from_store(
            store,
            config.shared_providers_path.map(SharedProvidersTracker::new),
            extensions,
            config.global_skill_roots.unwrap_or_default(),
            worktrees_dir,
            secrets,
            tools,
            Arc::new(AttachmentStore::disk(attachments_dir)),
            Arc::new(SpillStore::disk(spills_dir)),
            Arc::new(EditBlobStore::disk(edit_blobs_dir)),
        )
    }

    pub fn open_in_memory(
        secrets: Arc<dyn SecretStore>,
        tools: Option<Arc<dyn ToolProvider>>,
    ) -> Result<Arc<Self>, String> {
        Self::open_in_memory_with_config(SuDexRuntimeConfig::default(), secrets, tools)
    }

    pub fn open_in_memory_with_config(
        config: SuDexRuntimeConfig,
        secrets: Arc<dyn SecretStore>,
        tools: Option<Arc<dyn ToolProvider>>,
    ) -> Result<Arc<Self>, String> {
        let tool_impl = tools.unwrap_or_else(|| Arc::new(NoopToolProvider));
        let store = HistoryStore::open_in_memory(secrets.as_ref(), now_millis())?;
        let worktrees_dir = config.worktrees_dir.unwrap_or_else(|| {
            std::env::temp_dir().join(format!("sudex-mem-worktrees-{}", std::process::id()))
        });
        let extensions = match config.extensions_path {
            Some(path) => ExtensionsTracker::on_disk(path),
            None => ExtensionsTracker::in_memory(),
        };
        Self::from_store(
            store,
            config.shared_providers_path.map(SharedProvidersTracker::new),
            extensions,
            config.global_skill_roots.unwrap_or_default(),
            worktrees_dir,
            secrets,
            tool_impl,
            Arc::new(AttachmentStore::memory()),
            Arc::new(SpillStore::memory()),
            Arc::new(EditBlobStore::memory()),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn from_store(
        store: HistoryStore,
        shared_providers: Option<SharedProvidersTracker>,
        extensions: ExtensionsTracker,
        global_skill_roots: Vec<(PathBuf, String)>,
        worktrees_dir: PathBuf,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
        attachments: Arc<AttachmentStore>,
        spills: Arc<SpillStore>,
        edit_blobs: Arc<EditBlobStore>,
    ) -> Result<Arc<Self>, String> {
        if let Ok(Some(saved_ws)) = store.get_metadata("workspace_root") {
            let trimmed = saved_ws.trim();
            if !trimmed.is_empty() {
                if let Ok(ws_info) = tools.set_workspace(Some(trimmed.to_string())) {
                    if let Some(root) = ws_info.root_path.as_deref() {
                        let _ = store.record_recent_workspace(root, now_millis());
                    }
                }
            }
        }
        let http = reqwest::Client::builder()
            .user_agent("SuDex/0.2.0")
            .tcp_nodelay(true)
            .pool_idle_timeout(Duration::from_secs(20))
            .http2_keep_alive_interval(Some(Duration::from_secs(20)))
            .http2_keep_alive_while_idle(false)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))?;
        let http_h1 = reqwest::Client::builder()
            .http1_only()
            .user_agent("SuDex/0.2.0")
            .tcp_nodelay(true)
            .pool_idle_timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化 HTTP/1.1 兜底客户端失败：{e}"))?;
        let http_loopback = reqwest::Client::builder()
            .no_proxy()
            .user_agent("SuDex/0.2.0")
            .tcp_nodelay(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化本地回环 HTTP 客户端失败：{e}"))?;
        let (event_tx, _) = broadcast::channel(512);

        let mut coord = RuntimeCoordState {
            store,
            shared_providers,
            edit_blobs: Arc::clone(&edit_blobs),
            running_turns: HashMap::new(),
            busy_threads: HashSet::new(),
            thread_approvals: HashSet::new(),
            memory: HashMap::new(),
        };
        coord.init_shared_providers(secrets.as_ref())?;

        Ok(Arc::new(Self {
            state: Mutex::new(coord),
            extensions: Mutex::new(extensions),
            global_skill_roots,
            worktrees_dir,
            mcp: McpManager::new(),
            secrets,
            tools,
            attachments,
            spills,
            edit_blobs,
            http,
            http_h1,
            http_loopback,
            allow_loopback_web_fetch_for_tests: AtomicBool::new(false),
            retry_base_backoff_ms_for_tests: AtomicU64::new(0),
            seq_counter: AtomicU64::new(0),
            id_counter: AtomicU64::new(1),
            event_ring: Mutex::new(VecDeque::with_capacity(EVENT_RING_CAPACITY)),
            event_tx,
            turn_done_notify: Notify::new(),
        }))
    }

    pub fn set_allow_loopback_web_fetch_for_tests(&self, allow: bool) {
        self.allow_loopback_web_fetch_for_tests
            .store(allow, Ordering::Release);
    }

    pub fn set_retry_base_backoff_ms_for_tests(&self, backoff_ms: u64) {
        self.retry_base_backoff_ms_for_tests
            .store(backoff_ms, Ordering::Release);
    }

    fn persist_and_prepare_text_attachments(
        &self,
        inputs: &[TextAttachmentInput],
    ) -> Result<Vec<TextAttachmentMeta>, String> {
        if inputs.len() > MAX_TEXT_ATTACHMENTS_PER_TURN {
            return Err(format!(
                "单轮最多附加 {MAX_TEXT_ATTACHMENTS_PER_TURN} 个文本或日志文件，请移除多余附件后再发送"
            ));
        }
        let mut out = Vec::with_capacity(inputs.len());
        for item in inputs {
            let clean_name = item
                .name
                .trim()
                .replace('\\', "/")
                .rsplit('/')
                .next()
                .unwrap_or("")
                .trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect::<String>();
            if clean_name.is_empty() {
                return Err("附加的文本文件名称不能为空".into());
            }
            if is_forbidden_text_attachment_filename(&clean_name) {
                return Err(format!(
                    "安全拦截：禁止附加疑似密钥或敏感凭据文件「{clean_name}」"
                ));
            }
            if item.content.contains('\0') {
                return Err(format!(
                    "安全拒绝：文件「{clean_name}」包含二进制 NUL 字节，仅支持纯文本与日志文件"
                ));
            }
            let normalized = item
                .content
                .strip_prefix('\u{FEFF}')
                .unwrap_or(&item.content)
                .replace("\r\n", "\n");
            let byte_len = normalized.len();
            if byte_len == 0 {
                return Err(format!("附加的文本文件「{clean_name}」内容为空"));
            }
            if byte_len > MAX_TEXT_ATTACHMENT_BYTES {
                return Err(format!(
                    "文本附件「{clean_name}」体积超出 512 KiB 安全上限，请截取关键报错段落或通过工作区文件读取"
                ));
            }
            let line_count = normalized.lines().count().max(1);
            let mut hasher = Sha256::new();
            hasher.update(clean_name.as_bytes());
            hasher.update(b"\n");
            hasher.update(normalized.as_bytes());
            let hex = format!("{:x}", hasher.finalize());
            let spill_id = format!("txtatt-{}", &hex[..20]);
            let persisted_spill = if self.spills.write_full(&spill_id, &normalized).is_ok() {
                Some(spill_id)
            } else {
                None
            };
            let preview_snippet: String = normalized.chars().take(240).collect();
            out.push(TextAttachmentMeta {
                id: format!("tatt-{}", &hex[..16]),
                name: clean_name,
                byte_len,
                line_count,
                preview_snippet,
                spill_id: persisted_spill,
            });
        }
        Ok(out)
    }

    fn build_text_attachment_context_block(&self, meta: &TextAttachmentMeta) -> String {
        let loaded = meta
            .spill_id
            .as_deref()
            .and_then(|sid| self.spills.load_full(sid).ok());
        let body = loaded.as_deref().unwrap_or(&meta.preview_snippet);
        if body.len() <= INLINE_TEXT_ATTACHMENT_BYTES {
            return format!(
                "[附加文本文件: {} ({} 行, {} B)]\n{}",
                meta.name, meta.line_count, meta.byte_len, body
            );
        }
        let mut head_end = TEXT_ATTACHMENT_HEAD_BYTES.min(body.len());
        while head_end > 0 && !body.is_char_boundary(head_end) {
            head_end -= 1;
        }
        let mut tail_start = body.len().saturating_sub(TEXT_ATTACHMENT_TAIL_BYTES);
        while tail_start < body.len() && !body.is_char_boundary(tail_start) {
            tail_start += 1;
        }
        let head = &body[..head_end];
        let tail = if tail_start > head_end {
            &body[tail_start..]
        } else {
            ""
        };
        match meta.spill_id.as_deref() {
            Some(sid) => format!(
                "[附加大日志文件: {} (共 {} 行 / {} 字节) | spill_id={sid}]\n\
                 提示：为保护上下文窗口，此处仅内联首尾关键片段；如需检索中段堆栈或按行分页查看完整日志，请直接调用只读工具 `tool_output_read`(spill_id=\"{sid}\", query=\"...\" 或 start_line=..., end_line=...)。\n\
                 --- [开头片段] ---\n{head}\n\
                 --- [中间已折叠，可通过 tool_output_read({sid}) 按需读取] ---\n\
                 --- [末尾片段] ---\n{tail}",
                meta.name, meta.line_count, meta.byte_len
            ),
            None => format!(
                "[附加大日志文件: {} (共 {} 行 / {} 字节)]\n\
                 --- [开头片段] ---\n{head}\n--- [中间省略] ---\n--- [末尾片段] ---\n{tail}",
                meta.name, meta.line_count, meta.byte_len
            ),
        }
    }

    fn http_for_endpoint(&self, endpoint: &str) -> &reqwest::Client {
        let is_loopback = validate_endpoint(endpoint)
            .map(|v| v.is_local_loopback)
            .unwrap_or(false);
        if is_loopback {
            &self.http_loopback
        } else {
            &self.http
        }
    }

    fn http_fallback_for_endpoint(&self, endpoint: &str) -> Option<&reqwest::Client> {
        let is_loopback = validate_endpoint(endpoint)
            .map(|v| v.is_local_loopback)
            .unwrap_or(false);
        if is_loopback {
            None
        } else {
            Some(&self.http_h1)
        }
    }

    fn http_for(&self, provider: &ProviderProfile) -> &reqwest::Client {
        self.http_for_endpoint(&provider.endpoint)
    }

    fn http_fallback_for(&self, provider: &ProviderProfile) -> Option<&reqwest::Client> {
        self.http_fallback_for_endpoint(&provider.endpoint)
    }

    pub fn get_workspace(&self) -> WorkspaceInfo {
        let mut info = self.tools.workspace_info();
        if let Some(ref root) = info.root_path {
            let norm = history::normalize_workspace_path_display(root);
            if !norm.is_empty() {
                info.root_path = Some(norm);
            }
        }
        if let Ok(guard) = self.state.lock() {
            info.recent_workspaces = guard.store.list_recent_workspaces();
        }
        info
    }

    pub fn list_workspace_files(&self, query: &str, limit: usize) -> Result<Vec<String>, String> {
        self.list_workspace_files_in_scope(query, limit, None)
    }

    pub fn list_workspace_files_in_scope(
        &self,
        query: &str,
        limit: usize,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<Vec<String>, String> {
        let root = self.workspace_root_for_scope(scope)?;
        self.tools.list_workspace_files_in(root.as_deref(), query, limit)
    }

    pub fn set_workspace(&self, input: SetWorkspaceInput) -> Result<WorkspaceInfo, String> {
        let cleaned = input
            .root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let info = {
            let guard = self
                .state
                .lock()
                .map_err(|_| "运行态存储锁异常".to_string())?;
            if !guard.running_turns.is_empty() {
                return Err(
                    "当前有正在运行或等待审批的对话轮次，请先等待完成或点击停止后再切换工作区"
                        .into(),
                );
            }
            if !guard.busy_threads.is_empty() {
                return Err(
                    "当前有会话正在执行上下文压缩或撤销修改，请等待完成后再切换工作区".into(),
                );
            }
            let mut updated = self.tools.set_workspace(cleaned)?;
            if let Some(ref root) = updated.root_path {
                let norm = history::normalize_workspace_path_display(root);
                if !norm.is_empty() {
                    updated.root_path = Some(norm);
                }
            }
            let now_ms = now_millis();
            let _ = guard
                .store
                .set_metadata("workspace_root", updated.root_path.as_deref(), now_ms);
            if let Some(ref root) = updated.root_path {
                if let Ok(recents) = guard.store.record_recent_workspace(root, now_ms) {
                    updated.recent_workspaces = recents;
                }
            } else {
                updated.recent_workspaces = guard.store.list_recent_workspaces();
            }
            updated
        };

        self.emit_event(
            "",
            RuntimeEventPayload::WorkspaceUpdated {
                workspace: info.clone(),
            },
        );
        Ok(info)
    }

    fn next_id(&self, prefix: &str) -> String {
        let n = self.id_counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{}-{n}", now_millis())
    }

    fn current_seq(&self) -> u64 {
        self.seq_counter.load(Ordering::SeqCst)
    }

    fn emit_event(&self, thread_id: impl Into<String>, payload: RuntimeEventPayload) -> RuntimeEvent {
        let tid = thread_id.into();
        // Serialize `seq` allocation, replay-ring insertion, and broadcast transmission under a
        // single leaf lock so concurrent tool tasks NEVER deliver `seq=N+1` ahead of `seq=N`.
        if let Ok(mut ring) = self.event_ring.lock() {
            let seq = self.seq_counter.fetch_add(1, Ordering::SeqCst) + 1;
            let event = RuntimeEvent {
                seq,
                thread_id: tid,
                timestamp: now_millis(),
                payload,
            };
            if ring.len() >= EVENT_RING_CAPACITY {
                ring.pop_front();
            }
            ring.push_back(event.clone());
            let _ = self.event_tx.send(event.clone());
            event
        } else {
            let seq = self.seq_counter.fetch_add(1, Ordering::SeqCst) + 1;
            let event = RuntimeEvent {
                seq,
                thread_id: tid,
                timestamp: now_millis(),
                payload,
            };
            let _ = self.event_tx.send(event.clone());
            event
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<RuntimeEvent> {
        self.event_tx.subscribe()
    }

    pub fn events_after(&self, thread_id: Option<&str>, after_seq: u64) -> Vec<RuntimeEvent> {
        let Ok(ring) = self.event_ring.lock() else {
            return Vec::new();
        };
        ring.iter()
            .filter(|ev| ev.seq > after_seq && thread_id.map(|t| ev.thread_id == t).unwrap_or(true))
            .cloned()
            .collect()
    }

    pub fn list_providers(&self) -> Result<Vec<ProviderProfile>, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        guard.store.list_providers(self.secrets.as_ref())
    }

    pub fn save_provider(&self, input: SaveProviderInput) -> Result<ProviderProfile, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("服务商名称不能为空".into());
        }
        let validated = validate_endpoint(&input.endpoint)?;
        if input.models.is_empty() {
            return Err("请至少保留一个可用模型".into());
        }
        let cleaned_models: Vec<_> = input
            .models
            .into_iter()
            .filter_map(|m| {
                let id = m.id.trim().to_string();
                let label = m.label.trim().to_string();
                if id.is_empty() {
                    None
                } else {
                    Some(sudex_protocol::ModelOption {
                        label: if label.is_empty() { id.clone() } else { label },
                        id,
                    })
                }
            })
            .collect();
        if cleaned_models.is_empty() {
            return Err("模型标识不能为空".into());
        }

        let default_model = if cleaned_models.iter().any(|m| m.id == input.default_model) {
            input.default_model.trim().to_string()
        } else {
            cleaned_models[0].id.clone()
        };

        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(existing_id) => existing_id.to_string(),
            None => self.next_id("provider"),
        };

        let existing = guard.store.get_provider(&id, self.secrets.as_ref())?;
        let sort_order = if existing.is_some() {
            guard
                .store
                .list_providers(self.secrets.as_ref())?
                .iter()
                .position(|p| p.id == id)
                .unwrap_or(0) as i64
        } else {
            guard.store.next_provider_sort_order()?
        };

        if input.clear_api_key {
            self.secrets.delete_api_key(&id)?;
        } else if let Some(new_key) = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.secrets.set_api_key(&id, new_key)?;
        }

        let has_api_key = self.secrets.has_api_key(&id)?;
        let external_consent_granted = if validated.is_local_loopback {
            true
        } else if let Some(prev) = &existing {
            if prev.endpoint == validated.normalized {
                prev.external_consent_granted
            } else {
                false
            }
        } else {
            false
        };

        let profile = ProviderProfile {
            id: id.clone(),
            name: name.to_string(),
            protocol: input.protocol,
            endpoint: validated.normalized,
            has_api_key,
            is_local_loopback: validated.is_local_loopback,
            models: cleaned_models,
            default_model,
            external_consent_granted,
            verified_at: existing.as_ref().and_then(|p| p.verified_at),
            capabilities: input
                .capabilities
                .or_else(|| existing.map(|p| p.capabilities))
                .unwrap_or_default(),
        };

        guard
            .store
            .upsert_provider_row(&profile, sort_order, now_millis())?;
        guard.flush_providers_to_shared(self.secrets.as_ref())?;
        Ok(profile)
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<(), String> {
        let updated_summaries = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            if guard
                .running_turns
                .values()
                .any(|active| active.provider_id == provider_id)
            {
                return Err("该服务商正被运行中的对话使用，请先点击停止生成后再删除".into());
            }
            let all = guard.store.list_providers(self.secrets.as_ref())?;
            if all.len() <= 1 {
                return Err("至少需要保留一个服务商配置".into());
            }
            if !all.iter().any(|p| p.id == provider_id) {
                return Err("未找到指定服务商".into());
            }
            let fallback = all
                .iter()
                .find(|p| p.id != provider_id)
                .ok_or_else(|| "至少需要保留一个可用服务商配置".to_string())?;
            let fallback_model = if !fallback.default_model.trim().is_empty() {
                fallback.default_model.clone()
            } else {
                fallback
                    .models
                    .first()
                    .map(|m| m.id.clone())
                    .unwrap_or_default()
            };

            self.secrets.delete_api_key(provider_id)?;
            guard.store.delete_provider(provider_id)?;
            let new_seg_prefix = self.next_id("seg");
            let affected_ids = guard.store.migrate_threads_from_deleted_provider(
                provider_id,
                &fallback.id,
                &fallback_model,
                &new_seg_prefix,
                now_millis(),
            )?;
            guard.flush_providers_to_shared(self.secrets.as_ref())?;

            let mut summaries = Vec::with_capacity(affected_ids.len());
            for tid in affected_ids {
                let running_turn_id = guard.running_turns.get(&tid).map(|a| a.turn_id.clone());
                if let Ok(Some(summary)) = guard.store.get_thread_summary(&tid, running_turn_id) {
                    summaries.push(summary);
                }
            }
            summaries
        };

        for summary in updated_summaries {
            let tid = summary.id.clone();
            self.emit_event(tid, RuntimeEventPayload::ThreadSummaryUpdated { summary });
        }
        Ok(())
    }

    pub async fn test_provider(&self, provider_id: &str) -> Result<ProviderTestResult, String> {
        let (provider, api_key) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            let provider = guard
                .store
                .get_provider(provider_id, self.secrets.as_ref())?
                .ok_or_else(|| format!("未找到服务商：{provider_id}"))?;
            let key = self.secrets.get_api_key(provider_id)?;
            (provider, key)
        };

        let model = if !provider.default_model.trim().is_empty() {
            provider.default_model.clone()
        } else {
            provider
                .models
                .first()
                .map(|m| m.id.clone())
                .unwrap_or_default()
        };

        let resolved_preview = resolve_request_url(&provider.endpoint, provider.protocol)
            .ok()
            .map(|r| r.display_url);

        match probe_endpoint_with_fallback(
            self.http_for(&provider),
            self.http_fallback_for(&provider),
            provider.protocol,
            &provider.endpoint,
            api_key.as_deref().map(String::as_str),
            &model,
        )
        .await
        {
            Ok((latency_ms, message, resolved_url)) => {
                let mut verified_at_out = None;
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                    if let Ok(Some(latest)) =
                        guard.store.get_provider(provider_id, self.secrets.as_ref())
                    {
                        if latest.endpoint == provider.endpoint
                            && latest.protocol == provider.protocol
                        {
                            let verified_at = now_millis();
                            if guard
                                .store
                                .set_provider_verified(provider_id, verified_at)
                                .is_ok()
                            {
                                let _ = guard.flush_providers_to_shared(self.secrets.as_ref());
                                verified_at_out = Some(verified_at);
                            }
                        }
                    }
                }
                Ok(ProviderTestResult {
                    ok: true,
                    provider_id: provider_id.to_string(),
                    latency_ms,
                    message,
                    verified_at: verified_at_out,
                    resolved_url: Some(resolved_url),
                })
            }
            Err(err_msg) => Ok(ProviderTestResult {
                ok: false,
                provider_id: provider_id.to_string(),
                latency_ms: 0,
                message: err_msg,
                verified_at: None,
                resolved_url: resolved_preview,
            }),
        }
    }

    pub async fn test_provider_draft(
        &self,
        input: TestProviderDraftInput,
    ) -> Result<ProviderTestResult, String> {
        let provider_id_clean = input
            .provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (stored_provider, fallback_key) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            let stored = match provider_id_clean.as_deref() {
                Some(pid) => guard.store.get_provider(pid, self.secrets.as_ref())?,
                None => None,
            };
            let key = if input
                .api_key
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
            {
                None
            } else if !input.clear_api_key {
                match provider_id_clean.as_deref() {
                    Some(pid) => self.secrets.get_api_key(pid)?,
                    None => None,
                }
            } else {
                None
            };
            (stored, key)
        };

        let effective_key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| fallback_key.as_deref().map(String::as_str));

        let model_id = input
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                stored_provider.as_ref().and_then(|p| {
                    if !p.default_model.trim().is_empty() {
                        Some(p.default_model.clone())
                    } else {
                        p.models.first().map(|m| m.id.clone())
                    }
                })
            })
            .unwrap_or_default();

        let resolved_preview = resolve_request_url(&input.endpoint, input.protocol)
            .ok()
            .map(|r| r.display_url);

        match probe_endpoint_with_fallback(
            self.http_for_endpoint(&input.endpoint),
            self.http_fallback_for_endpoint(&input.endpoint),
            input.protocol,
            &input.endpoint,
            effective_key,
            &model_id,
        )
        .await
        {
            Ok((latency_ms, message, resolved_url)) => {
                let has_inline_key = input
                    .api_key
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
                let mut verified_at_out = None;
                if !has_inline_key && !input.clear_api_key && stored_provider.is_some() {
                    if let (Some(pid), Ok(validated)) = (
                        provider_id_clean.as_deref(),
                        validate_endpoint(&input.endpoint),
                    ) {
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                            if let Ok(Some(latest)) =
                                guard.store.get_provider(pid, self.secrets.as_ref())
                            {
                                if latest.endpoint == validated.normalized
                                    && latest.protocol == input.protocol
                                {
                                    let now = now_millis();
                                    if guard.store.set_provider_verified(pid, now).is_ok() {
                                        let _ =
                                            guard.flush_providers_to_shared(self.secrets.as_ref());
                                        verified_at_out = Some(now);
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(ProviderTestResult {
                    ok: true,
                    provider_id: provider_id_clean.unwrap_or_default(),
                    latency_ms,
                    message,
                    verified_at: verified_at_out,
                    resolved_url: Some(resolved_url),
                })
            }
            Err(err_msg) => Ok(ProviderTestResult {
                ok: false,
                provider_id: provider_id_clean.unwrap_or_default(),
                latency_ms: 0,
                message: err_msg,
                verified_at: None,
                resolved_url: resolved_preview,
            }),
        }
    }

    pub async fn fetch_provider_models(
        &self,
        input: FetchProviderModelsInput,
    ) -> Result<FetchModelsResult, String> {
        let provider_id_clean = input
            .provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let fallback_key = if input
            .api_key
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        {
            None
        } else if !input.clear_api_key {
            match provider_id_clean {
                Some(pid) => self.secrets.get_api_key(pid)?,
                None => None,
            }
        } else {
            None
        };

        let effective_key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| fallback_key.as_deref().map(String::as_str));

        let res = fetch_models_from_endpoint_with_fallback(
            self.http_for_endpoint(&input.endpoint),
            self.http_fallback_for_endpoint(&input.endpoint),
            input.protocol,
            &input.endpoint,
            effective_key,
        )
        .await?;

        if !res.model_capabilities.is_empty() {
            if let (Some(pid), Ok(validated)) = (
                provider_id_clean,
                validate_endpoint(&input.endpoint),
            ) {
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                    if let Ok(Some(mut existing)) =
                        guard.store.get_provider(pid, self.secrets.as_ref())
                    {
                        if existing.endpoint == validated.normalized {
                            for (mid, mcap) in &res.model_capabilities {
                                existing
                                    .capabilities
                                    .per_model
                                    .insert(mid.clone(), mcap.clone());
                            }
                            let sort_order = guard
                                .store
                                .list_providers(self.secrets.as_ref())
                                .ok()
                                .and_then(|all| all.iter().position(|p| p.id == pid))
                                .unwrap_or(0) as i64;
                            if guard
                                .store
                                .upsert_provider_row(&existing, sort_order, now_millis())
                                .is_ok()
                            {
                                let _ = guard.flush_providers_to_shared(self.secrets.as_ref());
                            }
                        }
                    }
                }
            }
        }

        Ok(res)
    }

    pub fn import_codex_config(&self) -> Result<ImportCodexConfigResult, String> {
        let dir = default_codex_dir()
            .ok_or_else(|| "无法定位当前用户主目录以读取 ~/.codex/config.toml".to_string())?;
        self.import_codex_config_from_dir(&dir)
    }

    pub fn import_codex_config_from_dir(
        &self,
        codex_dir: &Path,
    ) -> Result<ImportCodexConfigResult, String> {
        let parsed = parse_codex_config_dir(codex_dir)?;
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;

        let mut imported_ids = Vec::new();
        let mut imported_names = Vec::new();
        let mut imported_keys_count = 0usize;

        for item in parsed.providers {
            let existing = guard
                .store
                .get_provider(&item.sudex_id, self.secrets.as_ref())?;
            let sort_order = if existing.is_some() {
                guard
                    .store
                    .list_providers(self.secrets.as_ref())?
                    .iter()
                    .position(|p| p.id == item.sudex_id)
                    .unwrap_or(0) as i64
            } else {
                guard.store.next_provider_sort_order()?
            };

            if let Some(ref key) = item.api_key {
                self.secrets.set_api_key(&item.sudex_id, key.as_str())?;
                imported_keys_count += 1;
            }

            let mut merged_models = existing
                .as_ref()
                .map(|p| p.models.clone())
                .unwrap_or_default();
            for m in item.models {
                if !merged_models.iter().any(|ex| ex.id == m.id) {
                    merged_models.push(m);
                }
            }
            if merged_models.is_empty() {
                merged_models.push(sudex_protocol::ModelOption {
                    id: item.default_model.clone(),
                    label: item.default_model.clone(),
                });
            }

            let validated = validate_endpoint(&item.endpoint)?;
            let has_api_key = self.secrets.has_api_key(&item.sudex_id)?;
            let external_consent_granted = if validated.is_local_loopback {
                true
            } else {
                existing
                    .as_ref()
                    .is_some_and(|prev| prev.endpoint == validated.normalized && prev.external_consent_granted)
            };

            let mut merged_caps = existing.as_ref().map(|p| p.capabilities.clone()).unwrap_or_default();
            let resolved_default = sudex_protocol::resolve_model_capabilities(
                item.protocol,
                &item.default_model,
                Some(&merged_caps),
            );
            merged_caps.supports_reasoning = resolved_default.supports_reasoning;
            merged_caps.supports_vision = resolved_default.supports_vision;
            if let Some(cw) = item.context_window {
                merged_caps.context_window = Some(cw);
                merged_caps
                    .per_model
                    .entry(item.default_model.clone())
                    .or_default()
                    .context_window = Some(cw);
            } else if existing.is_none() {
                merged_caps.context_window = Some(resolved_default.context_window);
            }

            let profile = ProviderProfile {
                id: item.sudex_id.clone(),
                name: item.name.clone(),
                protocol: item.protocol,
                endpoint: validated.normalized,
                has_api_key,
                is_local_loopback: validated.is_local_loopback,
                models: merged_models,
                default_model: item.default_model.clone(),
                external_consent_granted,
                verified_at: existing.as_ref().and_then(|p| p.verified_at),
                capabilities: merged_caps,
            };
            guard
                .store
                .upsert_provider_row(&profile, sort_order, now_millis())?;
            imported_ids.push(profile.id);
            imported_names.push(profile.name);
        }

        guard.flush_providers_to_shared(self.secrets.as_ref())?;

        let count = imported_ids.len();
        let key_note = if imported_keys_count > 0 {
            format!("（其中 {imported_keys_count} 项密钥已安全写入系统凭据箱）")
        } else {
            "（未读取到明文密钥，请在表单内补充 API Key）".to_string()
        };
        let skip_note = if parsed.skipped_notices.is_empty() {
            String::new()
        } else {
            format!("；{}", parsed.skipped_notices.join("；"))
        };
        let message = format!(
            "已只读导入 {count} 个 Codex 服务商配置：{}{key_note}{skip_note}",
            imported_names.join("、")
        );

        Ok(ImportCodexConfigResult {
            imported_count: count,
            imported_provider_ids: imported_ids,
            imported_provider_names: imported_names,
            active_provider_id: parsed.active_provider_id,
            active_model_id: parsed.active_model_id,
            reasoning_effort: parsed.reasoning_effort,
            message,
        })
    }

    pub fn grant_external_destination(&self, provider_id: &str) -> Result<ProviderProfile, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        let exists = guard.store.get_provider(provider_id, self.secrets.as_ref())?;
        if exists.is_none() {
            return Err(format!("未找到服务商：{provider_id}"));
        }
        guard
            .store
            .set_external_consent(provider_id, true, now_millis())?;
        guard.flush_providers_to_shared(self.secrets.as_ref())?;
        guard
            .store
            .get_provider(provider_id, self.secrets.as_ref())?
            .ok_or_else(|| "读取授权后的服务商失败".into())
    }

    pub fn list_threads(&self) -> Result<Vec<ThreadSummary>, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let running = guard.running_thread_ids();
        let approvals = guard.pending_approval_thread_ids();
        guard
            .store
            .list_thread_summaries_with_approvals(&running, &approvals)
    }

    pub fn history_overview(&self) -> Result<HistoryOverview, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let running = guard.running_thread_ids();
        guard.store.build_history_overview(&running, now_millis())
    }

    pub fn search_history(&self, query: &str) -> Result<HistorySearchResult, String> {
        self.search_history_in_workspace(query, None)
    }

    pub fn search_history_in_workspace(
        &self,
        query: &str,
        workspace_root: Option<&str>,
    ) -> Result<HistorySearchResult, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.store.search_history_scoped(query, workspace_root, 40)
    }

    pub fn read_file_preview(&self, input: ReadFilePreviewInput) -> Result<FilePreviewResult, String> {
        let ctx = input.context_lines.unwrap_or(28).clamp(5, 80);
        self.tools.read_file_preview_in(
            input.workspace_root.as_deref(),
            &input.path,
            input.line,
            ctx,
        )
    }

    pub fn create_thread(&self, input: CreateThreadInput) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        let providers = guard.store.list_providers(self.secrets.as_ref())?;
        let chosen_provider = if let Some(pid) = input.provider_id.as_deref() {
            providers
                .iter()
                .find(|p| p.id == pid)
                .or_else(|| providers.first())
                .ok_or_else(|| "尚未配置任何模型服务商".to_string())?
        } else {
            providers
                .iter()
                .find(|p| p.has_api_key)
                .or_else(|| providers.first())
                .ok_or_else(|| "尚未配置任何模型服务商".to_string())?
        };

        let chosen_model = match input.model_id.as_deref() {
            Some(mid) if chosen_provider.models.iter().any(|m| m.id == mid) => mid.to_string(),
            _ => chosen_provider.default_model.clone(),
        };

        let thread_id = self.next_id("thread");
        let segment_id = self.next_id("seg");
        let title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("新对话");
        let workspace_root = match input.workspace_root.as_deref() {
            Some(raw) => {
                let norm = history::normalize_workspace_path_display(raw);
                if norm.is_empty() {
                    None
                } else {
                    Some(norm)
                }
            }
            None => self
                .tools
                .workspace_info()
                .root_path
                .map(|p| history::normalize_workspace_path_display(&p))
                .filter(|p| !p.is_empty()),
        };
        let reasoning_effort = input.reasoning_effort.unwrap_or_default();
        let approval_mode = input.approval_mode.unwrap_or_default();
        let now_ms = now_millis();

        guard.store.create_thread(
            &thread_id,
            title,
            input.scope_label.as_deref(),
            workspace_root.as_deref(),
            &chosen_provider.id,
            &chosen_model,
            &segment_id,
            reasoning_effort,
            approval_mode,
            input.context_window_override,
            now_ms,
        )?;
        let summary = guard
            .store
            .get_thread_summary(&thread_id, None)?
            .ok_or_else(|| "创建会话后读取摘要失败".to_string())?;
        let seq = self.current_seq();
        let mut snapshot = guard
            .store
            .load_snapshot(&thread_id, seq)?
            .ok_or_else(|| "创建会话后加载快照失败".to_string())?;
        guard.populate_snapshot_metadata(
            &mut snapshot,
            self.tools.as_ref(),
            self.secrets.as_ref(),
            sys_instructions.as_deref(),
        );
        drop(guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        let ev = self.emit_event(
            &thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        if input.isolate_worktree {
            match self.isolate_thread_worktree(IsolateThreadWorktreeInput {
                thread_id: thread_id.clone(),
                branch_hint: input.title,
            }) {
                Ok(wt_snap) => return Ok(wt_snap),
                Err(err) => {
                    let _ = self.delete_thread(&thread_id);
                    return Err(err);
                }
            }
        }

        Ok(snapshot)
    }

    pub fn isolate_thread_worktree(
        &self,
        input: IsolateThreadWorktreeInput,
    ) -> Result<ThreadSnapshot, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，无法切换独立 Git Worktree",
        )?;

        let (base_ws, slug) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            if row.worktree_branch.is_some() {
                return Err("当前会话已绑定独立 Git Worktree，无需重复开启".into());
            }
            let snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            if !snap.turns.is_empty() {
                return Err(
                    "仅支持在新建对话尚未发送首轮消息前开启独立 Git Worktree".into(),
                );
            }
            let ws = row
                .workspace_root
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| self.get_workspace().root_path)
                .ok_or_else(|| {
                    "当前会话尚未绑定本地 Git 项目目录，请先在左侧选择项目后再开启独立 Worktree"
                        .to_string()
                })?;
            let raw_hint = input
                .branch_hint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "新对话")
                .or_else(|| {
                    let t = row.title.trim();
                    (!t.is_empty() && t != "新对话").then_some(t)
                })
                .unwrap_or(&row.id);
            (ws, raw_hint.to_string())
        };

        let (wt_path, branch_name) =
            self.tools
                .create_managed_worktree(&base_ws, &self.worktrees_dir, &slug)?;
        let wt_norm = history::normalize_workspace_path_display(&wt_path);
        let base_norm = history::normalize_workspace_path_display(&base_ws);
        let sys_instructions = self.compose_system_instructions_for(Some(&wt_norm));

        let (notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            guard.store.set_thread_worktree(
                &input.thread_id,
                &wt_norm,
                &branch_name,
                &base_norm,
                now_ms,
            )?;
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已为当前会话开启独立 Git Worktree 隔离（分支 `{branch_name}`），文件读写与命令均在隔离目录内运行，左侧列表仍归属原项目。"
                ),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "开启 Worktree 后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "开启 Worktree 后加载会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    fn workspace_root_for_scope(&self, scope: Option<WorkspaceScopeInput>) -> Result<Option<String>, String> {
        let scope = scope.unwrap_or_default();
        if let Some(root) = scope.workspace_root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(Some(root.to_owned()));
        }
        self.resolve_scope_workspace_and_worktree(scope.thread_id.as_deref(), None)
            .map(|(root, _, _)| root)
    }

    fn resolve_scope_workspace_and_worktree(
        &self,
        thread_id: Option<&str>,
        explicit_workspace_root: Option<&str>,
    ) -> Result<(Option<String>, Option<String>, Option<String>), String> {
        if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(tid)?
                .ok_or_else(|| format!("未找到会话：{tid}"))?;
            let ws = row
                .workspace_root
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    explicit_workspace_root
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .or_else(|| self.tools.workspace_info().root_path);
            return Ok((ws, row.worktree_branch, row.worktree_base_root));
        }
        let ws = explicit_workspace_root
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| self.tools.workspace_info().root_path);
        Ok((ws, None, None))
    }

    pub fn inspect_git_working_tree(
        &self,
        input: InspectGitWorkingTreeInput,
    ) -> Result<GitWorkingTreeOverview, String> {
        let (ws_root, wt_branch, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools.inspect_git_working_tree(
            ws_root.as_deref(),
            wt_branch.as_deref(),
            wt_base.as_deref(),
        )
    }

    pub fn commit_git_changes(&self, input: GitCommitInput) -> Result<GitCommitResult, String> {
        if let Some(tid) = input.thread_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(tid) {
                return Err("当前对话正在运行中，请等待本轮结束后再提交本地改动".into());
            }
        }
        let (ws_root, wt_branch, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let mut res = self.tools.commit_git_changes(
            ws_root.as_deref(),
            &input.paths,
            &input.message,
        )?;
        if wt_branch.is_some() || wt_base.is_some() {
            if let Ok(updated_overview) = self.tools.inspect_git_working_tree(
                ws_root.as_deref(),
                wt_branch.as_deref(),
                wt_base.as_deref(),
            ) {
                res.overview = updated_overview;
            }
        }

        if let Some(tid) = input.thread_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let emitted_opt = {
                if let Ok(mut guard) = self.state.lock() {
                    if guard.store.get_thread_row(tid).ok().flatten().is_some() {
                        let notice = ConversationItem::SystemNotice {
                            id: self.next_id("item"),
                            turn_id: None,
                            tone: NoticeTone::Info,
                            text: res.summary.clone(),
                            created_at: now_millis(),
                        };
                        let _ = guard.store.upsert_item(tid, &notice);
                        let summary_opt = guard.store.get_thread_summary(tid, None).ok().flatten();
                        Some((notice, summary_opt))
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some((notice, summary_opt)) = emitted_opt {
                self.emit_event(tid, RuntimeEventPayload::ItemUpserted { item: notice });
                if let Some(summary) = summary_opt {
                    self.emit_event(
                        tid,
                        RuntimeEventPayload::ThreadSummaryUpdated { summary },
                    );
                }
            }
        }
        Ok(res)
    }

    pub fn merge_thread_worktree(
        &self,
        input: MergeThreadWorktreeInput,
    ) -> Result<MergeThreadWorktreeResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请等待完成后再合入独立 Worktree",
        )?;

        let (wt_root, wt_branch, base_root) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let wt_branch = row.worktree_branch.ok_or_else(|| {
                "当前会话未开启独立 Git Worktree 隔离，无需执行分支合入".to_string()
            })?;
            let base_root = row.worktree_base_root.ok_or_else(|| {
                "缺少独立 Worktree 原主项目路径记录，无法自动合入".to_string()
            })?;
            let wt_root = row.workspace_root.ok_or_else(|| {
                "当前会话缺少独立 Worktree 目录绑定".to_string()
            })?;
            let shared_count = guard
                .store
                .count_threads_using_workspace_root(&wt_root)
                .unwrap_or(1);
            if shared_count > 1 {
                return Err(format!(
                    "当前独立 Worktree 目录仍被 {} 个分叉会话共享使用，请先处理或删除关联分叉会话后再执行合入回收",
                    shared_count
                ));
            }
            (wt_root, wt_branch, base_root)
        };

        let outcome = self.tools.merge_managed_worktree(
            &base_root,
            &wt_root,
            &wt_branch,
            input.commit_message.as_deref(),
        )?;
        let base_norm = history::normalize_workspace_path_display(&base_root);
        let sys_instructions = self.compose_system_instructions_for(Some(&base_norm));

        let (notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            guard.store.clear_thread_worktree_to_base(
                &input.thread_id,
                &base_norm,
                now_ms,
            )?;
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: outcome.detail.clone(),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "合入 Worktree 后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "合入 Worktree 后加载会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(MergeThreadWorktreeResult {
            merged_branch: outcome.merged_branch,
            target_branch: outcome.target_branch,
            merged_commits: outcome.merged_commits,
            removed_worktree: outcome.removed_worktree,
            detail: outcome.detail,
            snapshot,
        })
    }

    pub fn list_allowed_command_prefixes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        let display_ws = wt_base.or(ws_root);
        Ok(AllowedPrefixesOverview {
            workspace_root: display_ws,
            prefixes,
        })
    }

    pub fn add_allowed_command_prefix(
        &self,
        input: UpdateAllowedPrefixInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let canonical = self.tools.normalize_command_prefix_rule(&input.prefix)?;
        self.record_allowed_command_prefix(ws_root.as_deref(), wt_base.as_deref(), &canonical)?;
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes,
        })
    }

    pub fn remove_allowed_command_prefix(
        &self,
        input: UpdateAllowedPrefixInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let target = input.prefix.trim();
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let keys = Self::workspace_prefix_keys(ws_root.as_deref(), wt_base.as_deref());
        if !keys.is_empty() && !target.is_empty() {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                for k in &keys {
                    if let Some(list) = data.allowed_command_prefixes.get_mut(k) {
                        list.retain(|item| !item.eq_ignore_ascii_case(target));
                        if list.is_empty() {
                            data.allowed_command_prefixes.remove(k);
                        }
                    }
                }
                Ok(())
            })?;
        }
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes,
        })
    }

    pub fn clear_allowed_command_prefixes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let keys = Self::workspace_prefix_keys(ws_root.as_deref(), wt_base.as_deref());
        if !keys.is_empty() {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                for k in &keys {
                    data.allowed_command_prefixes.remove(k);
                }
                Ok(())
            })?;
        }
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes: Vec::new(),
        })
    }

    pub fn list_background_processes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<Vec<BackgroundProcessInfo>, String> {
        let (ws_root, _, _) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools.list_background_processes(ws_root.as_deref())
    }

    pub async fn stop_background_process(
        &self,
        input: StopBackgroundProcessInput,
    ) -> Result<BackgroundProcessInfo, String> {
        let (ws_root, _, _) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools
            .stop_background_process(ws_root.as_deref(), &input.handle_id)
            .await
    }

    pub fn update_thread_settings(
        &self,
        input: UpdateThreadSettingsInput,
    ) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let (summary, mut snapshot) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let next_effort = input.reasoning_effort.unwrap_or(row.reasoning_effort);
            let next_approval = input.approval_mode.unwrap_or(row.approval_mode);
            let now_ms = now_millis();
            if input.clear_context_window_override || input.context_window_override.is_some() {
                let next_override = if input.clear_context_window_override {
                    None
                } else {
                    input.context_window_override
                };
                guard.store.update_thread_context_window_override(
                    &input.thread_id,
                    next_override,
                    now_ms,
                )?;
            }
            if let Some(fast_flag) = input.fast_mode {
                guard
                    .store
                    .update_thread_fast_mode(&input.thread_id, fast_flag, now_ms)?;
            }
            guard.store.update_thread_settings(
                &input.thread_id,
                next_effort,
                next_approval,
                now_ms,
            )?;
            let running_turn_id = guard
                .running_turns
                .get(&input.thread_id)
                .map(|s| s.turn_id.clone());
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, running_turn_id)?
                .ok_or_else(|| "读取更新后会话摘要失败".to_string())?;
            let snapshot = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| "读取更新后会话快照失败".to_string())?;
            (summary, snapshot)
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    pub fn set_thread_pinned(
        &self,
        input: sudex_protocol::SetThreadPinnedInput,
    ) -> Result<ThreadSummary, String> {
        let summary = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let exists = guard.store.get_thread_row(&input.thread_id)?;
            if exists.is_none() {
                return Err(format!("未找到会话：{}", input.thread_id));
            }
            guard.store.set_thread_pinned(&input.thread_id, input.pinned)?;
            let active_st = guard.running_turns.get(&input.thread_id);
            let running_turn_id = active_st.map(|s| s.turn_id.clone());
            let has_pending_approval = active_st.is_some_and(|s| s.has_pending_interaction());
            guard
                .store
                .get_thread_summary_ext(&input.thread_id, running_turn_id, has_pending_approval)?
                .ok_or_else(|| "更新会话置顶后读取摘要失败".to_string())?
        };
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated {
                summary: summary.clone(),
            },
        );
        Ok(summary)
    }

    pub fn rename_thread(&self, input: RenameThreadInput) -> Result<ThreadSummary, String> {
        let normalized: String = input
            .title
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        let clean_title: String = normalized.chars().take(80).collect();
        if clean_title.trim().is_empty() {
            return Err("会话标题不能为空".into());
        }

        let summary = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.store.get_thread_row(&input.thread_id)?.is_none() {
                return Err(format!("未找到会话：{}", input.thread_id));
            }
            guard
                .store
                .update_thread_title(&input.thread_id, &clean_title, now_millis())?;
            let active_st = guard.running_turns.get(&input.thread_id);
            let running_turn_id = active_st.map(|s| s.turn_id.clone());
            let has_pending_approval = active_st.is_some_and(|s| s.has_pending_interaction());
            guard
                .store
                .get_thread_summary_ext(&input.thread_id, running_turn_id, has_pending_approval)?
                .ok_or_else(|| "重命名会话后读取摘要失败".to_string())?
        };
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated {
                summary: summary.clone(),
            },
        );
        Ok(summary)
    }

    pub fn open_thread(&self, thread_id: &str) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let mut snapshot = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard
                .load_snapshot_with_live_overlay(
                    thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{thread_id}"))?
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());
        Ok(snapshot)
    }

    pub fn delete_thread(&self, thread_id: &str) -> Result<(), String> {
        let wt_cleanup = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.busy_threads.contains(thread_id) {
                return Err("当前会话正在执行上下文压缩或撤销修改，请完成后再删除".into());
            }
            if let Some(active) = guard.running_turns.get(thread_id) {
                let _ = active.cancel_tx.send(true);
            }
            let row_opt = guard.store.get_thread_row(thread_id)?;
            guard
                .thread_approvals
                .retain(|(tid, _, _)| tid != thread_id);
            guard.store.delete_thread(thread_id)?;
            guard.memory.remove(thread_id);
            row_opt.and_then(|row| {
                let wt = row.workspace_root?;
                let br = row.worktree_branch?;
                let base = row.worktree_base_root?;
                let remaining = guard
                    .store
                    .count_threads_using_workspace_root(&wt)
                    .unwrap_or(1);
                (remaining == 0).then_some((base, wt, br))
            })
        };
        if let Some((base_root, wt_path, branch_name)) = wt_cleanup {
            let _ = self
                .tools
                .cleanup_managed_worktree(&base_root, &wt_path, &branch_name);
        }
        Ok(())
    }

    pub fn select_model(&self, input: SelectModelInput) -> Result<SelectModelResult, String> {
        let sys_instructions = self.compose_system_instructions();
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        if guard.busy_threads.contains(&input.thread_id) {
            return Err("当前会话正在执行上下文压缩或撤销修改，请完成后再切换模型".into());
        }
        let running_turn_id = guard
            .running_turns
            .get(&input.thread_id)
            .map(|s| s.turn_id.clone());

        let row = guard
            .store
            .get_thread_row(&input.thread_id)?
            .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
        let providers = guard.store.list_providers(self.secrets.as_ref())?;
        let target_provider = providers
            .iter()
            .find(|p| p.id == input.provider_id)
            .ok_or_else(|| format!("未找到目标服务商：{}", input.provider_id))?;
        if !target_provider.models.iter().any(|m| m.id == input.model_id) {
            return Err(format!(
                "服务商「{}」不包含模型 {}",
                target_provider.name, input.model_id
            ));
        }

        let now_ms = now_millis();
        if input.reasoning_effort.is_some() || input.approval_mode.is_some() {
            let next_effort = input.reasoning_effort.unwrap_or(row.reasoning_effort);
            let next_approval = input.approval_mode.unwrap_or(row.approval_mode);
            guard.store.update_thread_settings(
                &input.thread_id,
                next_effort,
                next_approval,
                now_ms,
            )?;
        }

        if running_turn_id.is_some() {
            let pending = ModelSelection {
                provider_id: input.provider_id.clone(),
                model_id: input.model_id.clone(),
            };
            guard.store.update_thread_model_state(
                &input.thread_id,
                &row.active_provider_id,
                &row.active_model_id,
                &row.active_segment_id,
                Some(&pending),
                row.has_local_history,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, running_turn_id)?
                .ok_or_else(|| "读取更新摘要失败".to_string())?;
            let mut snapshot = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| "读取会话快照失败".to_string())?;
            drop(guard);
            hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
            return Ok(SelectModelResult {
                applied_immediately: false,
                note: "当前正在生成回复，所选模型将在下一轮自动生效".into(),
                snapshot,
            });
        }

        if row.active_provider_id == input.provider_id && row.active_model_id == input.model_id {
            if row.pending_model_switch.is_some() {
                guard.store.update_thread_model_state(
                    &input.thread_id,
                    &row.active_provider_id,
                    &row.active_model_id,
                    &row.active_segment_id,
                    None,
                    row.has_local_history,
                    now_ms,
                )?;
            }
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            drop(guard);
            hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());
            return Ok(SelectModelResult {
                applied_immediately: true,
                note: "保持当前模型".into(),
                snapshot,
            });
        }

        let from_label = format_model_label(&providers, &row.active_provider_id, &row.active_model_id);
        let to_label = format_model_label(&providers, &input.provider_id, &input.model_id);
        let new_segment = self.next_id("seg");

        guard.store.update_thread_model_state(
            &input.thread_id,
            &input.provider_id,
            &input.model_id,
            &new_segment,
            None,
            row.has_local_history,
            now_ms,
        )?;

        let existing_snap = guard
            .store
            .load_snapshot(&input.thread_id, self.current_seq())?
            .ok_or_else(|| "读取会话快照失败".to_string())?;
        let mut switch_item_opt = None;
        if !existing_snap.items.is_empty() {
            let switch_item = ConversationItem::ModelSwitch {
                id: self.next_id("item"),
                turn_id: None,
                from_label,
                to_label: to_label.clone(),
                note: "后续轮次将按可移植消息上下文编译请求".into(),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &switch_item)?;
            switch_item_opt = Some(switch_item);
        }

        let summary = guard
            .store
            .get_thread_summary(&input.thread_id, None)?
            .ok_or_else(|| "读取会话摘要失败".to_string())?;
        let mut snapshot = guard
            .store
            .load_snapshot(&input.thread_id, self.current_seq())?
            .ok_or_else(|| "读取会话快照失败".to_string())?;
        guard.populate_snapshot_metadata(
            &mut snapshot,
            self.tools.as_ref(),
            self.secrets.as_ref(),
            sys_instructions.as_deref(),
        );
        drop(guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        if let Some(item) = switch_item_opt {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(SelectModelResult {
            applied_immediately: true,
            note: format!("已切换至 {to_label}"),
            snapshot,
        })
    }

    pub fn start_turn(
        self: &Arc<Self>,
        input: StartTurnInput,
    ) -> Result<StartTurnOutcome, String> {
        let prompt_text = input.text.trim();
        if prompt_text.is_empty()
            && input.attachments.is_empty()
            && input.text_attachments.is_empty()
        {
            return Err("发送内容不能为空".into());
        }
        let cmd_id = input.client_command_id.trim();
        if cmd_id.is_empty() {
            return Err("缺少幂等命令标识 clientCommandId".into());
        }
        if input.attachments.len() > MAX_ATTACHMENTS_PER_TURN {
            return Err(format!(
                "单轮最多附加 {MAX_ATTACHMENTS_PER_TURN} 张图片，请移除多余图片后再发送"
            ));
        }

        // Clean, deduplicate, and bound @referenced_files before acquiring the state lock
        let mut clean_refs: Vec<String> = Vec::new();
        let mut seen_refs: HashSet<String> = HashSet::new();
        for raw_ref in &input.referenced_files {
            let trimmed = raw_ref.trim();
            if trimmed.is_empty() {
                continue;
            }
            if seen_refs.insert(trimmed.to_string()) {
                clean_refs.push(trimmed.to_string());
            }
        }
        if clean_refs.len() > MAX_REFERENCED_FILES_PER_TURN {
            return Err(format!(
                "单轮最多只能引用 {MAX_REFERENCED_FILES_PER_TURN} 个工作区文件或目录"
            ));
        }

        // Validate & persist image & text attachments outside the SQLite lock
        let mut saved_attachments = Vec::with_capacity(input.attachments.len());
        for att_in in &input.attachments {
            let meta = self.attachments.save_image(att_in)?;
            saved_attachments.push(meta);
        }
        let saved_text_attachments =
            self.persist_and_prepare_text_attachments(&input.text_attachments)?;

        let clean_pinned_skills = sanitize_pinned_skill_tokens(&input.pinned_skills);

        self.start_turn_with_saved_attachments(
            input.thread_id,
            cmd_id.to_string(),
            prompt_text.to_string(),
            input.context_label,
            input.reasoning_effort,
            input.approval_mode,
            clean_refs,
            clean_pinned_skills,
            saved_attachments,
            saved_text_attachments,
        )
    }

    fn resolve_direct_skills_for_turn(
        &self,
        workspace_root: Option<&str>,
        explicit_tokens: &[String],
        prompt_text: &str,
    ) -> (Vec<String>, Vec<String>) {
        let inline_tokens = extract_inline_skill_tokens(prompt_text);
        if explicit_tokens.is_empty() && inline_tokens.is_empty() {
            return (Vec::new(), Vec::new());
        }
        let disabled_ids: Vec<String> = self
            .extensions
            .lock()
            .ok()
            .map(|mut ext| {
                ext.sync_from_disk_graceful();
                ext.data.disabled_skill_ids.clone()
            })
            .unwrap_or_default();
        let bundle = self.scan_skills_bundle_for(workspace_root, &disabled_ids);
        let enabled_skills: Vec<&SkillEntry> = bundle
            .overview
            .skills
            .iter()
            .filter(|s| s.enabled)
            .collect();
        if enabled_skills.is_empty() {
            return (Vec::new(), Vec::new());
        }

        let mut matched_names: Vec<String> = Vec::new();
        let mut blocks: Vec<String> = Vec::new();
        let mut seen_ids: HashSet<String> = HashSet::new();

        for tok in explicit_tokens.iter().chain(inline_tokens.iter()) {
            if seen_ids.len() >= 4 {
                break;
            }
            let clean = tok.trim().trim_start_matches('$').trim();
            if clean.is_empty() {
                continue;
            }
            let lower = clean.to_lowercase();
            let found = enabled_skills.iter().copied().find(|sk| {
                sk.id.eq_ignore_ascii_case(clean)
                    || sk.name.eq_ignore_ascii_case(clean)
                    || sk
                        .id
                        .split_once(':')
                        .is_some_and(|(_, slug)| slug.eq_ignore_ascii_case(&lower))
            });
            let Some(skill) = found else {
                continue;
            };
            if !seen_ids.insert(skill.id.clone()) {
                continue;
            }
            if let Ok((_, _, content)) =
                read_enabled_skill_file(&bundle.overview.skills, &skill.id, Some("SKILL.md"))
            {
                matched_names.push(skill.name.clone());
                blocks.push(format!(
                    "[显式启用技能: ${} (id={}) — 已直注完整 SKILL.md，无需重复调用 `skill_read` 读取主文件]\n{}",
                    skill.name, skill.id, content
                ));
            }
        }
        (matched_names, blocks)
    }

    #[allow(clippy::too_many_arguments)]
    fn start_turn_with_saved_attachments(
        self: &Arc<Self>,
        thread_id_in: String,
        cmd_id_owned: String,
        prompt_text_owned: String,
        context_label_in: Option<String>,
        reasoning_effort_in: Option<ReasoningEffort>,
        approval_mode_in: Option<ApprovalMode>,
        clean_refs: Vec<String>,
        clean_pinned_skills: Vec<String>,
        saved_attachments: Vec<ImageAttachmentMeta>,
        saved_text_attachments: Vec<TextAttachmentMeta>,
    ) -> Result<StartTurnOutcome, String> {
        let input = StartTurnInput {
            thread_id: thread_id_in,
            client_command_id: cmd_id_owned,
            text: prompt_text_owned,
            context_label: context_label_in,
            reasoning_effort: reasoning_effort_in,
            approval_mode: approval_mode_in,
            referenced_files: clean_refs.clone(),
            pinned_skills: clean_pinned_skills.clone(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
        };
        let prompt_text = input.text.trim();
        let cmd_id = input.client_command_id.trim();

        // Determine the target thread's immutable workspace binding BEFORE resolving `@referenced_files`
        // so browsing/sending in Project B while Project A is running NEVER leaks or touches Project A!
        let (thread_explicit_ws, global_ws_at_turn_start, global_ws_locked_by_other, mut observed) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?
                .workspace_root
                .filter(|s| !s.trim().is_empty());
            let global_ws = self.tools.workspace_info().root_path;
            let locked_by_other = guard
                .running_turns
                .iter()
                .any(|(tid, _)| tid != &input.thread_id && global_ws.is_some());
            let observed = guard.memory.get(&input.thread_id)
                .map(|m| m.workspace.clone())
                .unwrap_or_default();
            (row_ws, global_ws, locked_by_other, observed)
        };
        let turn_workspace_root: Option<String> = match thread_explicit_ws {
            Some(ws) => Some(ws),
            None if !global_ws_locked_by_other => global_ws_at_turn_start.clone(),
            None => None,
        };

        let mut drift_sections = Vec::new();
        if let Some(root) = turn_workspace_root.as_deref() {
            observed.refresh(self.tools.as_ref(), root, &mut drift_sections);
        }
        let mut resolved_ref_paths: Vec<String> = Vec::with_capacity(clean_refs.len());
        let mut ref_context_blocks: Vec<String> =
            Vec::with_capacity(clean_refs.len() + saved_text_attachments.len() + 2);
        for rel in &clean_refs {
            let (norm_rel, excerpt) = self
                .tools
                .resolve_referenced_file_in(turn_workspace_root.as_deref(), rel)?;
            if !resolved_ref_paths.contains(&norm_rel) {
                let kind_label = if norm_rel.ends_with('/') {
                    "引用目录"
                } else {
                    "引用文件"
                };
                resolved_ref_paths.push(norm_rel.clone());
                ref_context_blocks.push(format!("[{kind_label}: {norm_rel}]\n{excerpt}"));
            }
        }
        for tatt in &saved_text_attachments {
            ref_context_blocks.push(self.build_text_attachment_context_block(tatt));
        }

        // Built-in `/review` and `/init` slash command workflow injection + `$skill` direct Round-0 context
        let mut workflow_label_override: Option<String> = None;
        if let Some(review_extra) = parse_slash_command_arg(prompt_text, "/review") {
            workflow_label_override = Some("Git 代码审查 (/review)".into());
            let git_snapshot = self
                .tools
                .build_git_review_context(turn_workspace_root.as_deref())
                .unwrap_or_else(|err| {
                    format!("[Git 状态提示：{err}，请直接通过只读工具检查工作区近期改动代码]")
                });
            let extra_note = if review_extra.is_empty() {
                String::new()
            } else {
                format!("\n- 用户附加审查关注点：{review_extra}")
            };
            ref_context_blocks.push(format!(
                "[内置工作流指令: /review 结构化代码审查]\n\
                 请对当前工作区的改动执行严谨的工程级 Code Review（审查期间保持只读，不要擅自改写文件）：\n\
                 1. 结合下方自动采集的 Git Unified Diff 快照，必要时调用 `file_read` / `workspace_search` 核对上下文调用链、并发锁序、边界条件与资源释放。\n\
                 2. 按严重级别 `P0`（阻断/崩溃/安全越界/数据损坏）、`P1`（逻辑错误/竞态/兼容性缺陷）、`P2`（性能/可维护性隐患）、`P3`（细节打磨）输出发现项。\n\
                 3. 每条问题必须标明精确可点击源码定位（格式 `path/to/file.ext:line`），说明触发条件与具体修复建议；若未发现实质性缺陷，请明确说明通过审查及已核验范围。{extra_note}\n\n\
                 {git_snapshot}"
            ));
        } else if let Some(init_extra) = parse_slash_command_arg(prompt_text, "/init") {
            workflow_label_override = Some("项目规范初始化 (/init)".into());
            let extra_note = if init_extra.is_empty() {
                String::new()
            } else {
                format!("\n- 用户补充说明：{init_extra}")
            };
            ref_context_blocks.push(format!(
                "[内置工作流指令: /init 生成或更新项目 AGENTS.md]\n\
                 请梳理当前工作区工程结构并生成或更新根目录 `AGENTS.md` 开发约定文档：\n\
                 1. 先按最小必要范围使用 `workspace_list` 与 `file_read` 读取顶层配置与说明（如 `package.json`、`Cargo.toml`、`README.md` 及已有 `AGENTS.md`），严禁无差别全量扫描。\n\
                 2. 提炼清晰的目录职责边界、核心构建/类型检查/测试验证命令、架构约束与安全红线。\n\
                 3. 通过 `file_edit` 创建或更新 `AGENTS.md`，保持条理精炼、准确可执行。{extra_note}"
            ));
        }

        if let Some(block) = skills::command_context(prompt_text, turn_workspace_root.as_deref().map(Path::new), &self.global_skill_roots) {
            ref_context_blocks.push(block);
        }

        let (matched_skill_names, skill_context_blocks) = self.resolve_direct_skills_for_turn(
            turn_workspace_root.as_deref(),
            &clean_pinned_skills,
            prompt_text,
        );
        ref_context_blocks.extend(skill_context_blocks);

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let live_text = Arc::new(Mutex::new(String::new()));
        let live_reasoning = Arc::new(Mutex::new(String::new()));
        let live_action_output: Arc<Mutex<Option<(String, String)>>> = Arc::new(Mutex::new(None));
        let sys_instructions = self.compose_system_instructions_for(turn_workspace_root.as_deref());

        // Atomic single-lock critical section covering:
        // 1) idempotency lookup -> 2) active-turn exclusion -> 3) destination consent ->
        // 4) SQLite persistence -> 5) running_turns registration.
        let (
            provider,
            active_model_id,
            active_segment_id,
            reasoning_effort,
            approval_mode,
            turn_record,
            mut user_item_for_emit,
            assistant_item,
            assistant_item_id,
            switch_event_item,
            summary,
            mut snapshot,
        ) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;

            // 1. Idempotency check
            if let Some(existing_turn) =
                guard.store.find_turn_by_command_id(&input.thread_id, cmd_id)?
            {
                let mut snapshot = guard
                    .load_snapshot_with_live_overlay(
                        &input.thread_id,
                        self.current_seq(),
                        self.tools.as_ref(),
                        self.secrets.as_ref(),
                        sys_instructions.as_deref(),
                    )?
                    .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
                drop(guard);
                hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());
                return Ok(StartTurnOutcome::Deduplicated {
                    turn: existing_turn,
                    snapshot,
                });
            }

            // 2. Exclusive active-turn & maintenance check
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("当前对话正在生成中，请先等待完成或点击停止".into());
            }
            if guard.busy_threads.contains(&input.thread_id) {
                return Err("当前会话正在执行上下文压缩或撤销修改，请完成后再发送新消息".into());
            }

            // 3. Validate thread, consume any pending model switch, and check destination consent
            let mut row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let previous_mode = row.approval_mode;
            let previous_effort = row.reasoning_effort;
            if input.reasoning_effort.is_some() || input.approval_mode.is_some() {
                row.reasoning_effort = input.reasoning_effort.unwrap_or(row.reasoning_effort);
                row.approval_mode = input.approval_mode.unwrap_or(row.approval_mode);
                guard.store.update_thread_settings(
                    &row.id,
                    row.reasoning_effort,
                    row.approval_mode,
                    now_millis(),
                )?;
            }
            let providers = guard.store.list_providers(self.secrets.as_ref())?;

            let mut switch_event_item = None;
            if let Some(pending) = row.pending_model_switch.clone() {
                if providers.iter().any(|p| {
                    p.id == pending.provider_id && p.models.iter().any(|m| m.id == pending.model_id)
                }) {
                    let from_label =
                        format_model_label(&providers, &row.active_provider_id, &row.active_model_id);
                    let to_label =
                        format_model_label(&providers, &pending.provider_id, &pending.model_id);
                    let new_seg = self.next_id("seg");
                    row.active_provider_id = pending.provider_id;
                    row.active_model_id = pending.model_id;
                    row.active_segment_id = new_seg;
                    row.pending_model_switch = None;
                    guard.store.update_thread_model_state(
                        &row.id,
                        &row.active_provider_id,
                        &row.active_model_id,
                        &row.active_segment_id,
                        None,
                        row.has_local_history,
                        now_millis(),
                    )?;
                    let sw = ConversationItem::ModelSwitch {
                        id: self.next_id("item"),
                        turn_id: None,
                        from_label,
                        to_label,
                        note: "预约模型切换已在本轮生效".into(),
                        created_at: now_millis(),
                    };
                    guard.store.upsert_item(&row.id, &sw)?;
                    switch_event_item = Some(sw);
                }
            }

            let provider = providers
                .iter()
                .find(|p| p.id == row.active_provider_id)
                .cloned()
                .ok_or_else(|| format!("当前服务商不存在：{}", row.active_provider_id))?;

            if row.has_local_history
                && !provider.is_local_loopback
                && !provider.external_consent_granted
            {
                let pid = provider.id.clone();
                let pname = provider.name.clone();
                let pendpoint = provider.endpoint.clone();
                drop(guard);
                if let Some(sw) = switch_event_item {
                    self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
                }
                self.emit_event(
                    &input.thread_id,
                    RuntimeEventPayload::DestinationConsentRequired {
                        provider_id: pid.clone(),
                        provider_name: pname.clone(),
                        endpoint: pendpoint.clone(),
                    },
                );
                return Ok(StartTurnOutcome::DestinationConsentRequired {
                    thread_id: input.thread_id,
                    provider_id: pid,
                    provider_name: pname,
                    endpoint: pendpoint,
                });
            }

            // 4. Atomically persist TurnRecord, title/loopback state, turn_context, and initial User/Assistant items in ONE SQLite transaction
            let now_ms = now_millis();
            let existing_snap = guard
                .store
                .load_snapshot(&row.id, self.current_seq())?
                .ok_or_else(|| "加载会话状态失败".to_string())?;
            let had_user_msg = existing_snap
                .items
                .iter()
                .any(|it| matches!(it, ConversationItem::UserMessage { .. }));

            let derived_title =
                if !had_user_msg && (row.title == "新对话" || row.title.trim().is_empty()) {
                    Some(if !prompt_text.is_empty() {
                        derive_thread_title(prompt_text)
                    } else if let Some(first_img) = saved_attachments.first() {
                        derive_thread_title(&format!("图片 · {}", first_img.name))
                    } else if let Some(first_txt) = saved_text_attachments.first() {
                        derive_thread_title(&format!("日志 · {}", first_txt.name))
                    } else {
                        "新对话".to_string()
                    })
                } else {
                    None
                };

            let loopback_state_needed = provider.is_local_loopback && !row.has_local_history;
            if loopback_state_needed {
                row.has_local_history = true;
            }

            let turn_id = self.next_id("turn");
            let turn_record = TurnRecord {
                id: turn_id.clone(),
                thread_id: row.id.clone(),
                client_command_id: cmd_id.to_string(),
                provider_id: provider.id.clone(),
                model_id: row.active_model_id.clone(),
                status: TurnStatus::Running,
                error: None,
                started_at: now_ms,
                finished_at: None,
            };

            let base_context_label = input
                .context_label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or(workflow_label_override);
            let clean_context_label = merge_context_label_with_skills(
                base_context_label,
                &matched_skill_names,
            );
            let mut turn_context_sections: Vec<String> = Vec::new();
            if let Some(ref ctx_lbl) = input
                .context_label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Some(resolved_ctx) = self.tools.resolve_turn_context(ctx_lbl) {
                    if !resolved_ctx.trim().is_empty() {
                        turn_context_sections.push(resolved_ctx);
                    }
                }
            }
            let previous_context = guard.store.last_turn_context(&row.id)?.unwrap_or_default();
            let (previous_context, _) = context::split_turn_context(&previous_context);
            if row.reasoning_effort == ReasoningEffort::Ultra {
                turn_context_sections.push(context::ULTRA_ORCHESTRATION_INSTRUCTIONS.into());
            } else if previous_effort == ReasoningEffort::Ultra
                || previous_context.split("\n\n").any(|s| s == context::ULTRA_ORCHESTRATION_INSTRUCTIONS)
            {
                turn_context_sections.push("[当前会话模式：已从 Ultra 切回常规推理档位 — 按常规节奏直接推进]".into());
            }
            if row.approval_mode == ApprovalMode::PlanOnly {
                turn_context_sections.push("[当前会话模式：规划只读模式 (Plan Mode)]\n\
                 - 当前会话处于严格只读规划阶段：禁止修改任何文件或执行终端命令。\n\
                 - 请先使用只读工具（如 `workspace_list`、`workspace_search`、`file_read`）或并行调用 `delegate_subagent`（`explore` / `review`）核对真实代码与行号。\n\
                 - 若需求边界或方案路线存在关键取舍，请调用 `ask_user` 弹出结构化选项卡片请用户确认，并调用 `todo_write` 更新实施步骤清单。\n\
                 - 请给出清晰的实施方案（涉及文件、关键改动点、风险与验证方式），供用户确认后一键切换至执行模式落地。".into());
            } else if previous_mode == ApprovalMode::PlanOnly || previous_context.lines().any(|l| l == "[当前会话模式：规划只读模式 (Plan Mode)]")
            {
                turn_context_sections.push("[当前会话模式：已切换为执行模式 — 规划只读限制已解除，可按需修改文件并运行验证命令]".into());
            }
            turn_context_sections.extend(drift_sections);
            let rules = guard.memory.entry(row.id.clone()).or_default()
                .scoped_rules(turn_workspace_root.as_deref(), &row.active_segment_id);
            let referenced_rules = rules.append_references(&resolved_ref_paths, &mut ref_context_blocks);
            turn_context_sections.extend(ref_context_blocks);
            let merged_ctx_opt = (!turn_context_sections.is_empty())
                .then(|| turn_context_sections.join("\n\n"));

            let user_item_for_db = ConversationItem::UserMessage {
                id: self.next_id("item"),
                turn_id: turn_id.clone(),
                text: prompt_text.to_string(),
                context_label: clean_context_label,
                referenced_files: resolved_ref_paths,
                attachments: saved_attachments,
                text_attachments: saved_text_attachments,
                created_at: now_ms,
            };

            let assistant_item_id = self.next_id("item");
            let assistant_item = ConversationItem::AssistantMessage {
                id: assistant_item_id.clone(),
                turn_id: turn_id.clone(),
                text: String::new(),
                reasoning_text: None,
                provider_id: provider.id.clone(),
                model_id: row.active_model_id.clone(),
                streaming: true,
                interrupted: false,
                usage: None,
                created_at: now_ms + 1,
            };

            let model_state_for_tx = loopback_state_needed.then_some((
                row.active_provider_id.as_str(),
                row.active_model_id.as_str(),
                row.active_segment_id.as_str(),
                row.pending_model_switch.as_ref(),
                true,
            ));

            guard.store.begin_turn_atomic(
                &row.id,
                derived_title.as_deref(),
                None,
                model_state_for_tx,
                None,
                &turn_record,
                &row.active_segment_id,
                merged_ctx_opt.as_deref(),
                &user_item_for_db,
                &assistant_item,
                now_ms,
            )?;

            let memory = guard.memory.entry(row.id.clone()).or_default();
            memory.workspace = observed;
            rules.remember(referenced_rules);
            let user_item_for_emit = user_item_for_db;

            let summary = guard
                .store
                .get_thread_summary(&row.id, Some(turn_id.clone()))?
                .ok_or_else(|| "读取更新后会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&row.id, self.current_seq())?
                .ok_or_else(|| "读取更新后会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );

            // 5. Register running turn inside the SAME critical section
            guard.running_turns.insert(
                input.thread_id.clone(),
                ActiveTurnState {
                    turn_id,
                    provider_id: provider.id.clone(),
                    bound_workspace_root: turn_workspace_root.clone(),
                    global_ws_at_turn_start,
                    assistant_item_id: Some(assistant_item_id.clone()),
                    cancel_tx,
                    live_text: Arc::clone(&live_text),
                    live_reasoning: Arc::clone(&live_reasoning),
                    live_action_output: Arc::clone(&live_action_output),
                    pending_approval: None,
                    pending_user_input: None,
                },
            );

            (
                provider,
                row.active_model_id,
                row.active_segment_id,
                row.reasoning_effort,
                row.approval_mode,
                turn_record,
                user_item_for_emit,
                assistant_item,
                assistant_item_id,
                switch_event_item,
                summary,
                snapshot,
            )
        };
        // P3-2: Hydrate single emitted UserMessage image previews outside `self.state` lock
        hydrate_item_attachments(&mut user_item_for_emit, self.attachments.as_ref());
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        if let Some(sw) = switch_event_item {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::TurnUpdated {
                turn: turn_record.clone(),
            },
        );
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted {
                item: user_item_for_emit,
            },
        );
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted {
                item: assistant_item,
            },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        let rt = Arc::clone(self);
        let thread_id = input.thread_id.clone();
        let turn_id = turn_record.id.clone();
        tokio::spawn(async move {
            rt.execute_turn_task(
                thread_id,
                turn_id,
                assistant_item_id,
                provider,
                active_model_id,
                active_segment_id,
                reasoning_effort,
                approval_mode,
                turn_workspace_root,
                cancel_rx,
                live_text,
                live_reasoning,
                live_action_output,
            )
            .await;
        });

        Ok(StartTurnOutcome::Started {
            turn: turn_record,
            snapshot,
        })
    }

    pub fn enqueue_prompt(
        self: &Arc<Self>,
        input: EnqueuePromptInput,
    ) -> Result<ThreadSnapshot, String> {
        let prompt_text = input.text.trim();
        if prompt_text.is_empty()
            && input.attachments.is_empty()
            && input.text_attachments.is_empty()
        {
            return Err("补充或排队内容不能为空".into());
        }
        let cmd_id = input.client_command_id.trim();
        if cmd_id.is_empty() {
            return Err("缺少幂等命令标识 clientCommandId".into());
        }
        if input.attachments.len() > MAX_ATTACHMENTS_PER_TURN {
            return Err(format!(
                "单条消息最多附加 {MAX_ATTACHMENTS_PER_TURN} 张图片"
            ));
        }

        let mut clean_refs: Vec<String> = Vec::new();
        let mut seen_refs: HashSet<String> = HashSet::new();
        for raw_ref in &input.referenced_files {
            let trimmed = raw_ref.trim();
            if !trimmed.is_empty() && seen_refs.insert(trimmed.to_string()) {
                clean_refs.push(trimmed.to_string());
            }
        }
        if clean_refs.len() > MAX_REFERENCED_FILES_PER_TURN {
            return Err(format!(
                "单条消息最多引用 {MAX_REFERENCED_FILES_PER_TURN} 个工作区文件或目录"
            ));
        }

        let mut saved_attachments = Vec::with_capacity(input.attachments.len());
        for att_in in &input.attachments {
            let meta = self.attachments.save_image(att_in)?;
            saved_attachments.push(meta);
        }
        let saved_text_attachments =
            self.persist_and_prepare_text_attachments(&input.text_attachments)?;

        // Check whether the thread currently has an active running turn; if the turn already
        // finished right before this call arrived, seamlessly start a normal turn immediately!
        let (is_running, thread_ws) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            if guard
                .store
                .find_queued_prompt_by_command_id(&input.thread_id, cmd_id)?
                .is_some()
            {
                let sys_instructions =
                    self.compose_system_instructions_for(row.workspace_root.as_deref());
                let mut snap = guard
                    .load_snapshot_with_live_overlay(
                        &input.thread_id,
                        self.current_seq(),
                        self.tools.as_ref(),
                        self.secrets.as_ref(),
                        sys_instructions.as_deref(),
                    )?
                    .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
                drop(guard);
                hydrate_snapshot_attachments(&mut snap, self.attachments.as_ref());
                return Ok(snap);
            }
            (
                guard.running_turns.contains_key(&input.thread_id)
                    || guard.busy_threads.contains(&input.thread_id),
                row.workspace_root,
            )
        };

        let clean_pinned_skills = sanitize_pinned_skill_tokens(&input.pinned_skills);

        if !is_running {
            match self.start_turn_with_saved_attachments(
                input.thread_id.clone(),
                cmd_id.to_string(),
                prompt_text.to_string(),
                None,
                None,
                None,
                clean_refs,
                clean_pinned_skills,
                saved_attachments,
                saved_text_attachments,
            )? {
                StartTurnOutcome::Started { snapshot, .. }
                | StartTurnOutcome::Deduplicated { snapshot, .. } => return Ok(snapshot),
                StartTurnOutcome::DestinationConsentRequired { .. } => {
                    return self.open_thread(&input.thread_id);
                }
            }
        }

        // Validate `@referenced_files` early against the thread's workspace so typos surface immediately
        let validate_ws = thread_ws
            .clone()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| self.tools.workspace_info().root_path);
        let mut normalized_refs = Vec::with_capacity(clean_refs.len());
        for rel in &clean_refs {
            let (norm_rel, _) = self
                .tools
                .resolve_referenced_file_in(validate_ws.as_deref(), rel)?;
            if !normalized_refs.contains(&norm_rel) {
                normalized_refs.push(norm_rel);
            }
        }

        let sys_instructions = self.compose_system_instructions_for(thread_ws.as_deref());
        let queued_item = QueuedPromptItem {
            id: self.next_id("qprompt"),
            thread_id: input.thread_id.clone(),
            client_command_id: cmd_id.to_string(),
            mode: input.mode,
            text: prompt_text.to_string(),
            referenced_files: normalized_refs,
            pinned_skills: clean_pinned_skills,
            attachments: saved_attachments,
            text_attachments: saved_text_attachments,
            created_at: now_millis(),
        };

        let (queued_list, summary_opt, mut snapshot) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let queued_list = guard.store.enqueue_prompt_item(&queued_item)?;
            let active_state = guard.running_turns.get(&input.thread_id);
            let running_tid = active_state.map(|s| s.turn_id.clone());
            let has_app = active_state.is_some_and(|s| s.has_pending_interaction());
            let summary_opt =
                guard
                    .store
                    .get_thread_summary_ext(&input.thread_id, running_tid, has_app)?;
            let snap = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            (queued_list, summary_opt, snap)
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        let mut hydrated_queue = queued_list;
        for q in &mut hydrated_queue {
            for att in &mut q.attachments {
                if att.preview_data_url.is_none() {
                    att.preview_data_url = self.attachments.load_data_url(&att.id, &att.mime_type);
                }
            }
        }
        snapshot.queued_prompts = hydrated_queue.clone();

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::QueueUpdated {
                thread_id: input.thread_id.clone(),
                queued_prompts: hydrated_queue,
            },
        );
        if let Some(summary) = summary_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
        }
        Ok(snapshot)
    }

    pub fn cancel_queued_prompt(
        &self,
        input: CancelQueuedPromptInput,
    ) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let (queued_list, summary_opt, mut snapshot) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let (_removed, queued_list) = guard
                .store
                .cancel_queued_prompt(&input.thread_id, &input.queue_id)?;
            let active_state = guard.running_turns.get(&input.thread_id);
            let running_tid = active_state.map(|s| s.turn_id.clone());
            let has_app = active_state.is_some_and(|s| s.has_pending_interaction());
            let summary_opt =
                guard
                    .store
                    .get_thread_summary_ext(&input.thread_id, running_tid, has_app)?;
            let snap = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            (queued_list, summary_opt, snap)
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());
        let mut hydrated_queue = queued_list;
        for q in &mut hydrated_queue {
            for att in &mut q.attachments {
                if att.preview_data_url.is_none() {
                    att.preview_data_url = self.attachments.load_data_url(&att.id, &att.mime_type);
                }
            }
        }
        snapshot.queued_prompts = hydrated_queue.clone();

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::QueueUpdated {
                thread_id: input.thread_id.clone(),
                queued_prompts: hydrated_queue,
            },
        );
        if let Some(summary) = summary_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
        }
        Ok(snapshot)
    }

    pub fn fork_thread(&self, input: ForkThreadInput) -> Result<ThreadSnapshot, String> {
        let new_thread_id = self.next_id("thread");
        let new_segment_id = self.next_id("seg");
        let now_ms = now_millis();

        let (summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.store.fork_thread_history(
                &input.source_thread_id,
                &new_thread_id,
                &new_segment_id,
                input.title.as_deref(),
                input.up_to_turn_id.as_deref(),
                input.before_turn,
                input.mode,
                now_ms,
                |prefix| self.next_id(prefix),
            )?;
            let row_ws = guard
                .store
                .get_thread_row(&new_thread_id)?
                .and_then(|r| r.workspace_root);
            drop(guard);
            let sys_instructions = self.compose_system_instructions_for(row_ws.as_deref());
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let summary = guard
                .store
                .get_thread_summary(&new_thread_id, None)?
                .ok_or_else(|| "创建分叉会话后读取摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&new_thread_id, self.current_seq())?
                .ok_or_else(|| "创建分叉会话后加载快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (summary, snap)
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        let ev = self.emit_event(
            &new_thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    fn consume_pending_steers_for_turn(
        &self,
        thread_id: &str,
        turn_id: &str,
        turn_workspace_root: Option<&str>,
        segment_id: &str,
    ) -> usize {
        let (pending, rules) = {
            let Ok(mut guard) = self.state.lock() else {
                return 0;
            };
            let Ok(steers) = guard.store.queued_prompts_in_mode(thread_id, Some("steer")) else {
                return 0;
            };
            if steers.is_empty() {
                return 0;
            }
            let rules = guard
                .memory
                .entry(thread_id.to_owned())
                .or_default()
                .scoped_rules(turn_workspace_root, segment_id);
            (steers, rules)
        };

        let mut emitted_items = Vec::with_capacity(pending.len());
        for q in pending {
            let mut extra_ref_blocks = Vec::new();
            let mut valid_refs = Vec::new();
            for rel in &q.referenced_files {
                if let Ok((norm_rel, excerpt)) = self
                    .tools
                    .resolve_referenced_file_in(turn_workspace_root, rel)
                {
                    let kind_label = if norm_rel.ends_with('/') {
                        "引用目录"
                    } else {
                        "引用文件"
                    };
                    valid_refs.push(norm_rel.clone());
                    extra_ref_blocks.push(format!("[{kind_label}: {norm_rel}]\n{excerpt}"));
                }
            }
            let added_rules = rules.append_references(&valid_refs, &mut extra_ref_blocks);
            if let Some(command) = skills::command_context(
                &q.text,
                turn_workspace_root.map(Path::new),
                &self.global_skill_roots,
            ) {
                extra_ref_blocks.push(command);
            }
            for tatt in &q.text_attachments {
                extra_ref_blocks.push(self.build_text_attachment_context_block(tatt));
            }
            let (steer_skill_names, steer_skill_blocks) =
                self.resolve_direct_skills_for_turn(turn_workspace_root, &q.pinned_skills, &q.text);
            extra_ref_blocks.extend(steer_skill_blocks);
            let steer_ctx_label =
                merge_context_label_with_skills(Some("中途纠偏".into()), &steer_skill_names);
            let mut user_item = ConversationItem::UserMessage {
                id: self.next_id("item"),
                turn_id: turn_id.to_string(),
                text: q.text,
                context_label: steer_ctx_label,
                referenced_files: valid_refs,
                attachments: q.attachments,
                text_attachments: q.text_attachments,
                created_at: now_millis(),
            };
            let Ok(mut guard) = self.state.lock() else {
                break;
            };
            match guard.store.consume_steer(
                thread_id,
                &q.id,
                &user_item,
                &extra_ref_blocks.join("\n\n"),
            ) {
                Ok(true) => rules.remember(added_rules),
                Ok(false) => continue,
                Err(_) => break,
            }
            drop(guard);
            hydrate_item_attachments(&mut user_item, self.attachments.as_ref());
            emitted_items.push(user_item);
        }

        let (remaining_queue, summary_opt) = {
            if let Ok(guard) = self.state.lock() {
                let q_rem = guard
                    .store
                    .list_queued_prompts(thread_id)
                    .unwrap_or_default();
                let active_st = guard.running_turns.get(thread_id);
                let r_tid = active_st.map(|s| s.turn_id.clone());
                let has_app = active_st.is_some_and(|s| s.has_pending_interaction());
                let sum = guard
                    .store
                    .get_thread_summary_ext(thread_id, r_tid, has_app)
                    .ok()
                    .flatten();
                (q_rem, sum)
            } else {
                (Vec::new(), None)
            }
        };

        let mut hydrated_rem = remaining_queue;
        for q in &mut hydrated_rem {
            for att in &mut q.attachments {
                if att.preview_data_url.is_none() {
                    att.preview_data_url = self.attachments.load_data_url(&att.id, &att.mime_type);
                }
            }
        }

        let count = emitted_items.len();
        for item in emitted_items {
            self.emit_event(thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        self.emit_event(
            thread_id,
            RuntimeEventPayload::QueueUpdated {
                thread_id: thread_id.to_string(),
                queued_prompts: hydrated_rem,
            },
        );
        if let Some(summary) = summary_opt {
            self.emit_event(
                thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
        }
        count
    }

    pub fn interrupt_turn(&self, thread_id: &str) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let mut snapshot = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if let Some(active) = guard.running_turns.get(thread_id) {
                let _ = active.cancel_tx.send(true);
            }
            guard
                .load_snapshot_with_live_overlay(
                    thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{thread_id}"))?
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());
        Ok(snapshot)
    }

    pub fn interrupt_all_running_turns(&self) {
        if let Ok(mut guard) = self.state.lock() {
            for active in guard.running_turns.values() {
                let _ = active.cancel_tx.send(true);
            }
            guard.thread_approvals.clear();
        }
    }

    pub fn update_action_operation_status(
        &self,
        operation_id: &str,
        state: OperationState,
        detail: Option<String>,
        output_text: Option<String>,
    ) -> Result<bool, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let Some((thread_id, turn_id, item_id)) = guard.store.get_operation_binding(operation_id)?
        else {
            return Ok(false);
        };
        let Some(mut item) = guard.store.get_item(&item_id)? else {
            return Ok(false);
        };
        let mapped_state = match state {
            OperationState::Queued => ActionState::Queued,
            OperationState::Running => ActionState::Running,
            OperationState::Succeeded => ActionState::Succeeded,
            OperationState::Failed => ActionState::Failed,
            OperationState::Cancelled => ActionState::Cancelled,
            OperationState::Unknown => ActionState::Unknown,
        };
        if let ConversationItem::Action {
            state: ref mut item_state,
            detail: ref mut item_detail,
            output_text: ref mut item_output,
            ..
        } = item
        {
            // Never allow a stale non-terminal tick to resurrect an already-cancelled/terminal action.
            if matches!(
                *item_state,
                ActionState::Cancelled | ActionState::Succeeded | ActionState::Failed
            ) && matches!(mapped_state, ActionState::Queued | ActionState::Running)
            {
                return Ok(true);
            }
            *item_state = mapped_state;
            if let Some(ref d) = detail {
                *item_detail = Some(d.clone());
            }
            if let Some(ref out) = output_text {
                *item_output = Some(truncate_tool_output_utf8(out, MAX_ACTION_OUTPUT_TEXT_BYTES));
            }
        } else {
            return Ok(false);
        }
        let now_ms = now_millis();
        guard.store.upsert_item(&thread_id, &item)?;
        guard.store.upsert_operation(
            operation_id,
            &thread_id,
            &turn_id,
            &item_id,
            state,
            detail.as_deref(),
            now_ms,
        )?;
        // Allocate monotonic `seq` and append to leaf `event_ring` before releasing `self.state`
        // so SQLite state and `RuntimeEvent` ordering are strictly serialized.
        self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item });
        Ok(true)
    }

    fn workspace_prefix_keys(
        ws_root: Option<&str>,
        worktree_base_root: Option<&str>,
    ) -> Vec<String> {
        let mut keys = Vec::new();
        for raw in [worktree_base_root, ws_root].into_iter().flatten() {
            let key = history::normalize_workspace_path_key(raw);
            if !key.is_empty() && !keys.contains(&key) {
                keys.push(key);
            }
        }
        keys
    }

    fn allowed_prefixes_for_workspace(
        &self,
        ws_root: Option<&str>,
        worktree_base_root: Option<&str>,
    ) -> Vec<String> {
        let keys = Self::workspace_prefix_keys(ws_root, worktree_base_root);
        if keys.is_empty() {
            return Vec::new();
        }
        let Ok(mut ext) = self.extensions.lock() else {
            return Vec::new();
        };
        ext.sync_from_disk_graceful();
        let mut out = Vec::new();
        for key in &keys {
            if let Some(list) = ext.data.allowed_command_prefixes.get(key) {
                for item in list {
                    if !out.contains(item) {
                        out.push(item.clone());
                    }
                }
            }
        }
        out
    }

    fn record_allowed_command_prefix(
        &self,
        ws_root: Option<&str>,
        worktree_base_root: Option<&str>,
        prefix: &str,
    ) -> Result<(), String> {
        let clean_prefix = prefix.trim();
        if clean_prefix.is_empty() {
            return Err("空白命令前缀无法加入白名单".into());
        }
        let keys = Self::workspace_prefix_keys(ws_root, worktree_base_root);
        let Some(primary_key) = keys.into_iter().next() else {
            return Err("当前会话未绑定本地工作区，无法保存工作区级命令白名单".into());
        };
        let mut ext = self
            .extensions
            .lock()
            .map_err(|_| "扩展配置存储锁异常".to_string())?;
        ext.update_and_persist(|data| {
            let entry = data.allowed_command_prefixes.entry(primary_key).or_default();
            if !entry.iter().any(|existing| existing == clean_prefix) {
                entry.push(clean_prefix.to_string());
            }
            Ok(())
        })
    }

    pub fn respond_approval(&self, input: RespondApprovalInput) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let (gate, prefix_to_persist, updated_approval_opt, cleared_summary_opt, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let Some(active) = guard.running_turns.get_mut(&input.thread_id) else {
                return Err("当前对话没有正在等待审批的操作".into());
            };
            let Some(pending) = active.pending_approval.as_ref() else {
                return Err("该审批请求不存在或已处理".into());
            };
            if pending.approval_id != input.approval_id {
                return Err("审批标识不匹配或已过期".into());
            };
            let live_global_ws = self.tools.workspace_info().root_path;
            if live_global_ws != active.global_ws_at_turn_start
                || active.bound_workspace_root != pending.workspace_root
            {
                return Err(
                    "当前工作区目录已变更，原待决审批请求已失效，请拒绝后在当前工作区重新发起"
                        .into(),
                );
            }
            if let Some(expected) = input
                .expected_plan_digest
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if expected != pending.plan_digest {
                    return Err(
                        "审批计划摘要不匹配，目标文件或命令状态已变化，请拒绝后重试".into(),
                    );
                }
            }
            if input.decision == ApprovalChoice::ApprovePrefix
                && (pending.suggested_prefix.is_none() || pending.workspace_root.is_none())
            {
                return Err(
                    "当前待审批操作不支持按命令前缀永久放行，请选择允许一次或本会话允许".into(),
                );
            }

            let running_tid_now = active.turn_id.clone();
            let gate = active.pending_approval.take().unwrap();
            if matches!(
                input.decision,
                ApprovalChoice::ApproveForThread | ApprovalChoice::ApprovePrefix
            ) {
                guard.thread_approvals.insert((
                    input.thread_id.clone(),
                    gate.workspace_root.clone(),
                    gate.approval_category.clone(),
                ));
            }
            let prefix_to_persist = if input.decision == ApprovalChoice::ApprovePrefix {
                gate.suggested_prefix.clone().map(|pfx| {
                    (
                        gate.workspace_root.clone(),
                        gate.worktree_base_root.clone(),
                        pfx,
                    )
                })
            } else {
                None
            };

            let mut updated_approval_opt = None;
            if let Some(snap_before) = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
            {
                for mut item in snap_before.items {
                    if let ConversationItem::Approval {
                        ref id,
                        ref mut decision,
                        ..
                    } = item
                    {
                        if *id == gate.approval_item_id {
                            *decision = Some(input.decision);
                            guard.store.upsert_item(&input.thread_id, &item)?;
                            updated_approval_opt = Some(item);
                            break;
                        }
                    }
                }
            }

            let cleared_summary_opt = guard
                .store
                .get_thread_summary_ext(&input.thread_id, Some(running_tid_now), false)
                .ok()
                .flatten();
            let snapshot = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            (
                gate,
                prefix_to_persist,
                updated_approval_opt,
                cleared_summary_opt,
                snapshot,
            )
        };
        if let Some((ws_root, wt_base, pfx)) = prefix_to_persist {
            let _ =
                self.record_allowed_command_prefix(ws_root.as_deref(), wt_base.as_deref(), &pfx);
        }
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        if let Some(updated_approval) = updated_approval_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ItemUpserted {
                    item: updated_approval,
                },
            );
            snapshot.latest_seq = ev.seq;
        }
        if let Some(summary) = cleared_summary_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
        }
        let _ = gate.tx.send(input.decision);
        Ok(snapshot)
    }

    pub fn respond_user_input(&self, input: RespondUserInput) -> Result<ThreadSnapshot, String> {
        let sys_instructions = self.compose_system_instructions();
        let (gate, updated_item_opt, cleared_summary_opt, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let Some(active) = guard.running_turns.get_mut(&input.thread_id) else {
                return Err("当前对话没有正在等待回答的问题".into());
            };
            let Some(pending) = active.pending_user_input.as_ref() else {
                return Err("该提问请求不存在或已提交".into());
            };
            if pending.request_id != input.request_id {
                return Err("提问请求标识不匹配或已过期".into());
            }

            let running_tid_now = active.turn_id.clone();
            let gate = active.pending_user_input.take().unwrap();
            let still_pending = active.has_pending_interaction();

            let mut updated_item_opt = None;
            if let Some(snap_before) = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
            {
                for mut item in snap_before.items {
                    if let ConversationItem::UserInputRequest {
                        ref id,
                        ref mut answers,
                        ref mut skipped,
                        ..
                    } = item
                    {
                        if *id == gate.item_id {
                            *skipped = input.skipped;
                            *answers = if input.skipped {
                                None
                            } else {
                                Some(input.answers.clone())
                            };
                            guard.store.upsert_item(&input.thread_id, &item)?;
                            updated_item_opt = Some(item);
                            break;
                        }
                    }
                }
            }

            let cleared_summary_opt = guard
                .store
                .get_thread_summary_ext(&input.thread_id, Some(running_tid_now), still_pending)
                .ok()
                .flatten();
            let snapshot = guard
                .load_snapshot_with_live_overlay(
                    &input.thread_id,
                    self.current_seq(),
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                )?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            (gate, updated_item_opt, cleared_summary_opt, snapshot)
        };
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        if let Some(updated_item) = updated_item_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ItemUpserted { item: updated_item },
            );
            snapshot.latest_seq = ev.seq;
        }
        if let Some(summary) = cleared_summary_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
        }
        let _ = gate.tx.send(input);
        Ok(snapshot)
    }

    fn acquire_thread_busy_guard<'a>(
        &'a self,
        thread_id: &str,
        running_err: &str,
    ) -> Result<ThreadBusyGuard<'a>, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        if guard.running_turns.contains_key(thread_id) {
            return Err(running_err.to_string());
        }
        if !guard.busy_threads.insert(thread_id.to_string()) {
            return Err("当前会话正在执行上下文压缩或撤销修改，请勿重复操作".into());
        }
        drop(guard);
        Ok(ThreadBusyGuard {
            state: &self.state,
            thread_id: thread_id.to_string(),
        })
    }

    fn load_request_image(&self, att_id: &str) -> Option<(String, String)> {
        let ext = att_id.rsplit('.').next()?;
        let mime = match ext {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => return None,
        };
        let b64 = self.attachments.load_base64(att_id)?;
        Some((mime.to_string(), b64))
    }

    fn prompt_item(&self, turn_id: &str, text: String) -> ConversationItem {
        ConversationItem::UserMessage {
            id: self.next_id("item"),
            turn_id: turn_id.into(),
            text,
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: now_millis(),
        }
    }

    async fn request_compaction_summary(
        &self,
        row: &history::ThreadRow,
        provider: &ProviderProfile,
        api_key: Option<&str>,
        mut items: Vec<ConversationItem>,
        contexts: &HashMap<String, String>,
        instructions: Option<&str>,
        tools: &[ToolSpec],
        effort: ReasoningEffort,
        focus: Option<&str>,
        cancel: &mut watch::Receiver<bool>,
    ) -> Option<String> {
        if !provider.is_local_loopback
            && (api_key.is_none() || (row.has_local_history && !provider.external_consent_granted))
        {
            return None;
        }
        let (mut continuations, segment_turns) = {
            let guard = self.state.lock().ok()?;
            (
                guard.store.list_continuations(&row.id).ok()?,
                guard
                    .store
                    .turn_ids_for_segment(&row.id, &row.active_segment_id)
                    .ok()?,
            )
        };
        let item_indices: HashMap<_, _> = items
            .iter()
            .enumerate()
            .map(|(i, it)| (it.id(), i))
            .collect();
        continuations.retain(|c| {
            c.segment_id == row.active_segment_id
                && c.assistant_item_id
                    .as_deref()
                    .is_some_and(|id| item_indices.contains_key(id))
        });

        // A continuation is sealed when the assistant finishes, before its tool results arrive.
        let prefix_end = continuations
            .last()
            .and_then(|c| c.assistant_item_id.as_deref())
            .and_then(|id| item_indices.get(id))
            .map_or(items.len(), |idx| idx + 1);
        if continuations.last().is_some_and(|c| {
            c.history_prefix_hash != compute_portable_history_hash(&items[..prefix_end])
        }) {
            continuations.clear();
        }

        let mut prompt = String::from("请将以上历史对话压缩为简洁、客观的中文工作交接摘要，仅基于事实，不调用工具，直接输出 800 字以内的正文。\n\
            1. 目标\n\
            2. 已完成事项与关键文件路径\n\
            3. 重要决策与结论\n\
            4. 剩余待办事项\n\
            5. 已排除方向与关键报错（仅在历史中出现过命令/测试报错或失败尝试时简要列出报错关键信息与动作/Spill ID；若无失败尝试直接省略本项）");
        if let Some(focus) = focus {
            prompt.push_str(&format!("\n重点关注：{focus}"));
        }
        items.push(self.prompt_item(&self.next_id("compact-turn"), prompt));
        let (prefix, tail) = items.split_at(prefix_end);
        let mut compiled = compile_provider_request_full(
            provider,
            &row.active_model_id,
            &row.active_segment_id,
            prefix,
            tail,
            &continuations,
            tools,
            Some(&segment_turns),
            instructions,
            Some(contexts),
            effort,
            row.compaction_summary.as_deref(),
            Some(&|id| self.load_request_image(id)),
        );
        crate::context::apply_fast_mode_to_request(
            provider,
            &row.active_model_id,
            &mut compiled.body,
            row.fast_mode,
        );
        let res = tokio::time::timeout(
            Duration::from_secs(COMPACTION_MODEL_TIMEOUT_SECS),
            stream_provider_response_with_reasoning_and_fallback(
                self.http_for(provider),
                self.http_fallback_for(provider),
                provider,
                api_key,
                &compiled.body,
                cancel,
                |_| {},
                |_| {},
            ),
        )
        .await
        .ok()
        .and_then(Result::ok);
        if let Ok(mut guard) = self.state.lock() {
            guard.memory.entry(row.id.clone()).or_default().record_request(
                &compiled.body,
                &row.active_segment_id,
                res.as_ref().and_then(|r| r.usage.as_ref()),
            );
        }
        let res = res?;
        (res.termination == StreamTermination::Completed
            && res.tool_calls.is_empty()
            && !res.full_text.trim().is_empty())
        .then(|| res.full_text.trim().chars().take(2400).collect())
    }

    pub async fn compact_thread(
        &self,
        input: CompactThreadInput,
    ) -> Result<CompactThreadResult, String> {
        let focus_note = input
            .focus_note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        enum CompactPrep {
            Noop(ThreadSnapshot),
            Ready {
                row: history::ThreadRow,
                provider_opt: Option<ProviderProfile>,
                api_key: Option<zeroize::Zeroizing<String>>,
                to_compact_items: Vec<ConversationItem>,
                cutoff_seq: i64,
                compacted_count: u32,
                turn_contexts: HashMap<String, String>,
            },
        }

        // Acquire per-thread exclusive busy guard (RAII Drop releases on any early return or panic)
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或点击停止后再压缩上下文",
        )?;
        let workspace = self.state.lock().map_err(|_| "运行态存储锁异常")?
            .store.get_thread_row(&input.thread_id)?.and_then(|r| r.workspace_root)
            .or_else(|| self.tools.workspace_info().root_path);
        let (sys_instructions, tool_specs, ..) =
            self.compose_system_instructions_and_tools_for(workspace.as_deref());

        let prep = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("当前对话正在运行或等待审批，请先等待完成或点击停止后再压缩上下文".into());
            }
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let providers = guard.store.list_providers(self.secrets.as_ref())?;
            // Never fall back to an unrelated provider with the old active_model_id;
            // if the bound provider was deleted/missing, fall back cleanly to local summary.
            let provider_opt = providers
                .iter()
                .find(|p| p.id == row.active_provider_id)
                .cloned();
            let api_key = provider_opt
                .as_ref()
                .and_then(|p| self.secrets.get_api_key(&p.id).ok().flatten());
            let snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let items_with_seq = guard.store.list_items_with_seq(&input.thread_id)?;
            let turn_contexts = guard.store.list_turn_contexts(&input.thread_id)?;

            let prev_cutoff = row.compaction_cutoff_seq.unwrap_or(0);
            let active_seq_items: Vec<(i64, ConversationItem)> = items_with_seq
                .into_iter()
                .filter(|(seq, item)| {
                    *seq > prev_cutoff
                        && matches!(
                            item,
                            ConversationItem::UserMessage { .. }
                                | ConversationItem::AssistantMessage { .. }
                                | ConversationItem::Action { .. }
                        )
                })
                .collect();

            // Exclude pure failed turns from compaction accounting
            let filtered_ids: HashSet<String> = filter_pure_failed_turn_items(
                &active_seq_items
                    .iter()
                    .map(|(_, it)| it.clone())
                    .collect::<Vec<_>>(),
                &snap.turns,
            )
            .into_iter()
            .map(|it| it.id().to_string())
            .collect();

            let eligible: Vec<(i64, ConversationItem)> = active_seq_items
                .into_iter()
                .filter(|(_, it)| filtered_ids.contains(it.id()))
                .collect();

            // Retain the latest user turn tail when multiple turns exist;
            // if only 1 turn exists with enough material, allow compacting all of it unless already minimal.
            let last_user_turn_id = eligible.iter().rev().find_map(|(_, it)| match it {
                ConversationItem::UserMessage { turn_id, .. } => Some(turn_id.clone()),
                _ => None,
            });
            let distinct_user_turns: HashSet<&str> = eligible
                .iter()
                .filter_map(|(_, it)| match it {
                    ConversationItem::UserMessage { turn_id, .. } => Some(turn_id.as_str()),
                    _ => None,
                })
                .collect();

            let compact_slice: Vec<(i64, ConversationItem)> = if distinct_user_turns.len() >= 2 {
                if let Some(ref tail_tid) = last_user_turn_id {
                    let first_tail_idx = eligible
                        .iter()
                        .position(|(_, it)| it.turn_id() == Some(tail_tid.as_str()))
                        .unwrap_or(eligible.len());
                    eligible[..first_tail_idx].to_vec()
                } else {
                    Vec::new()
                }
            } else {
                // Single turn: compact only if there are >= 3 items or >= 320 chars of text
                let total_chars: usize = eligible
                    .iter()
                    .map(|(_, it)| match it {
                        ConversationItem::UserMessage { text, .. } => text.chars().count(),
                        ConversationItem::AssistantMessage { text, .. } => text.chars().count(),
                        ConversationItem::Action {
                            detail,
                            output_text,
                            ..
                        } => {
                            detail.as_deref().map_or(0, |s| s.chars().count())
                                + output_text.as_deref().map_or(0, |s| s.chars().count())
                        }
                        _ => 0,
                    })
                    .sum();
                if eligible.len() >= 3 || (eligible.len() >= 2 && total_chars >= 320) {
                    eligible
                } else {
                    Vec::new()
                }
            };

            if compact_slice.is_empty() {
                let mut current_snap = snap;
                guard.populate_snapshot_metadata(
                    &mut current_snap,
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                );
                CompactPrep::Noop(current_snap)
            } else {
                let cutoff_seq = compact_slice.last().map(|(seq, _)| *seq).unwrap_or(prev_cutoff);
                let compacted_count = compact_slice.len() as u32;
                let to_compact_items: Vec<ConversationItem> =
                    compact_slice.into_iter().map(|(_, it)| it).collect();
                CompactPrep::Ready {
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                }
            }
        };

        let (row, provider_opt, api_key, to_compact_items, cutoff_seq, compacted_count, turn_contexts) =
            match prep {
                CompactPrep::Noop(mut current_snap) => {
                    hydrate_snapshot_attachments(&mut current_snap, self.attachments.as_ref());
                    return Ok(CompactThreadResult {
                        snapshot: current_snap,
                        compacted_count: 0,
                        used_model_summary: false,
                        note: "当前上下文已足够精简，无需压缩".into(),
                    });
                }
                CompactPrep::Ready {
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                } => (
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                ),
            };

        let fallback_summary = build_deterministic_compaction_summary(
            row.compaction_summary.as_deref(),
            &to_compact_items,
            focus_note.as_deref(),
        );

        let blocked_by_external_consent = provider_opt.as_ref().is_some_and(|p| {
            !p.is_local_loopback && row.has_local_history && !p.external_consent_granted
        });
        let model_summary = if let Some(provider) = &provider_opt {
            let caps = sudex_protocol::resolve_model_capabilities(
                provider.protocol,
                &row.active_model_id,
                Some(&provider.capabilities),
            );
            let (_cancel_tx, mut cancel) = watch::channel(false);
            self.request_compaction_summary(
                &row,
                provider,
                api_key.as_deref().map(String::as_str),
                to_compact_items,
                &turn_contexts,
                sys_instructions.as_deref(),
                if caps.supports_tools {
                    &tool_specs
                } else {
                    &[]
                },
                row.reasoning_effort,
                focus_note.as_deref(),
                &mut cancel,
            )
            .await
        } else {
            None
        };
        let used_model_summary = model_summary.is_some();
        let final_summary = model_summary.unwrap_or(fallback_summary);

        let (notice_item, summary, mut snapshot, note_text) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("压缩期间对话已开始新轮次，已取消本次压缩以避免冲突".into());
            }
            let latest_row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| "压缩期间会话已被删除，已中止写入".to_string())?;
            if latest_row.compaction_cutoff_seq != row.compaction_cutoff_seq {
                return Err("压缩期间上下文状态已发生变化，已中止覆盖写入".into());
            }
            let now_ms = now_millis();
            let new_segment_id = self.next_id("seg");
            guard.store.update_thread_compaction(
                &input.thread_id,
                &final_summary,
                cutoff_seq,
                &new_segment_id,
                now_ms,
            )?;

            guard.memory.entry(input.thread_id.to_owned()).or_default().compacted_segment = Some(new_segment_id.clone());
            let mut preview_snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "压缩后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut preview_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            let new_pct = preview_snap
                .context_usage
                .as_ref()
                .map(|u| u.usage_percent)
                .unwrap_or(0);
            let note_text = if blocked_by_external_consent {
                format!(
                    "因会话包含本地模型历史且目标公网服务商尚未获外发授权，已仅在本地生成结构化摘要（已压缩此前 {compacted_count} 条消息，上下文占比降至 {new_pct}%）"
                )
            } else {
                let mode_label = if used_model_summary {
                    "模型摘要"
                } else {
                    "本地结构化摘要"
                };
                format!(
                    "已压缩此前 {compacted_count} 条消息（{mode_label}），上下文占比降至 {new_pct}%"
                )
            };

            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: note_text.clone(),
                created_at: now_ms + 1,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;

            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "压缩后读取会话摘要失败".to_string())?;
            let mut final_snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "压缩后读取最终会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut final_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, final_snap, note_text)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(CompactThreadResult {
            snapshot,
            compacted_count,
            used_model_summary,
            note: note_text,
        })
    }

    #[allow(clippy::too_many_arguments)]
    async fn try_auto_compact_in_turn(
        &self,
        thread_id: &str,
        active_turn_id: &str,
        step_assistant_id: &str,
        provider: &ProviderProfile,
        sys_instructions: Option<&str>,
        tool_specs: &[ToolSpec],
        reasoning_effort: ReasoningEffort,
        trigger: AutoCompactTrigger,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Option<String> {
        if *cancel_rx.borrow() {
            return None;
        }

        let (row, api_key, to_compact_items, cutoff_seq, compacted_count, turn_contexts) = {
            let guard = self.state.lock().ok()?;
            let row = guard.store.get_thread_row(thread_id).ok().flatten()?;
            let snap = guard
                .store
                .load_snapshot(thread_id, self.current_seq())
                .ok()
                .flatten()?;
            let items_with_seq = guard.store.list_items_with_seq(thread_id).ok()?;
            let turn_contexts = guard.store.list_turn_contexts(thread_id).ok()?;
            let api_key = self.secrets.get_api_key(&provider.id).ok().flatten();

            let prev_cutoff = row.compaction_cutoff_seq.unwrap_or(0);
            let active_seq_items: Vec<(i64, ConversationItem)> = items_with_seq
                .into_iter()
                .filter(|(seq, item)| {
                    *seq > prev_cutoff
                        && item.id() != step_assistant_id
                        && matches!(
                            item,
                            ConversationItem::UserMessage { .. }
                                | ConversationItem::AssistantMessage { .. }
                                | ConversationItem::Action { .. }
                        )
                })
                .collect();

            let filtered_ids: HashSet<String> = filter_pure_failed_turn_items(
                &active_seq_items
                    .iter()
                    .map(|(_, it)| it.clone())
                    .collect::<Vec<_>>(),
                &snap.turns,
            )
            .into_iter()
            .map(|it| it.id().to_string())
            .collect();

            let eligible: Vec<(i64, ConversationItem)> = active_seq_items
                .into_iter()
                .filter(|(_, it)| filtered_ids.contains(it.id()))
                .collect();

            let compact_slice = select_balanced_auto_compact_slice(
                &eligible,
                active_turn_id,
                trigger == AutoCompactTrigger::OverflowError,
            );
            if compact_slice.is_empty() {
                return None;
            }
            let cutoff_seq = compact_slice.last().map(|(seq, _)| *seq)?;
            if cutoff_seq <= prev_cutoff {
                return None;
            }
            let compacted_count = compact_slice.len() as u32;
            let to_compact_items: Vec<ConversationItem> =
                compact_slice.into_iter().map(|(_, it)| it).collect();
            (
                row,
                api_key,
                to_compact_items,
                cutoff_seq,
                compacted_count,
                turn_contexts,
            )
        };

        let fallback_summary = build_deterministic_compaction_summary(
            row.compaction_summary.as_deref(),
            &to_compact_items,
            None,
        );

        let model_summary = self
            .request_compaction_summary(
                &row,
                provider,
                api_key.as_deref().map(String::as_str),
                to_compact_items,
                &turn_contexts,
                sys_instructions,
                tool_specs,
                reasoning_effort,
                None,
                cancel_rx,
            )
            .await;
        let used_model_summary = model_summary.is_some();
        let final_summary = model_summary.unwrap_or(fallback_summary);

        if *cancel_rx.borrow() {
            return None;
        }

        let new_segment_id = self.next_id("seg");
        let (notice_item, summary_opt) = {
            let mut guard = self.state.lock().ok()?;
            let latest_row = guard.store.get_thread_row(thread_id).ok().flatten()?;
            if latest_row.compaction_cutoff_seq != row.compaction_cutoff_seq {
                return None;
            }
            let now_ms = now_millis();
            guard
                .store
                .update_thread_compaction(
                    thread_id,
                    &final_summary,
                    cutoff_seq,
                    &new_segment_id,
                    now_ms,
                )
                .ok()?;
            let _ = guard
                .store
                .update_turn_segment(active_turn_id, &new_segment_id);

            guard.memory.entry(thread_id.to_owned()).or_default().compacted_segment = Some(new_segment_id.clone());
            let mut preview_snap = guard
                .store
                .load_snapshot(thread_id, self.current_seq())
                .ok()
                .flatten()?;
            guard.populate_snapshot_metadata(
                &mut preview_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions,
            );
            let new_pct = preview_snap
                .context_usage
                .as_ref()
                .map(|u| u.usage_percent)
                .unwrap_or(0);
            let mode_label = if used_model_summary {
                "模型摘要"
            } else {
                "本地结构化摘要"
            };
            let trigger_prefix = match trigger {
                AutoCompactTrigger::Pressure => "上下文接近窗口上限，已自动压缩",
                AutoCompactTrigger::OverflowError => "检测到上下文长度超限，已自动压缩",
            };
            let note_text = format!(
                "{trigger_prefix}此前 {compacted_count} 条消息（{mode_label}），占比降至 {new_pct}%，继续执行当前任务"
            );
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: Some(active_turn_id.to_string()),
                tone: NoticeTone::Info,
                text: note_text,
                created_at: now_ms + 1,
            };
            guard.store.upsert_item(thread_id, &notice_item).ok()?;
            let summary_opt = guard.store.get_thread_summary(thread_id, None).ok().flatten();
            (notice_item, summary_opt)
        };

        self.emit_event(
            thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        if let Some(summary) = summary_opt {
            self.emit_event(
                thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
        }
        Some(new_segment_id)
    }

    pub fn undo_action_edit(&self, input: UndoActionInput) -> Result<ThreadSnapshot, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请等待完成或停止后再撤销文件修改",
        )?;

        let (token, thread_ws_root, ledger_rows, all_active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .and_then(|r| r.workspace_root)
                .filter(|s| !s.trim().is_empty());
            let item = guard
                .store
                .get_item_for_thread(&input.thread_id, &input.item_id)?
                .ok_or_else(|| "未找到指定的操作记录".to_string())?;
            let tok = match item {
                ConversationItem::Action {
                    state,
                    undone,
                    undo_token,
                    ..
                } => {
                    if undone {
                        return Err("该次文件修改已经被撤销，无需重复操作".into());
                    }
                    if state != ActionState::Succeeded {
                        return Err("仅支持撤销已成功完成的文件修改操作".into());
                    }
                    undo_token.ok_or_else(|| "该操作不包含可撤销的快照令牌".to_string())?
                }
                _ => return Err("指定条目不是可撤销的文件修改操作".into()),
            };
            let rows_for_tok = guard
                .store
                .list_file_changes_by_undo_token(&input.thread_id, &tok)?;
            let all_active: Vec<FileChangeRow> = guard
                .store
                .list_file_changes(&input.thread_id)?
                .into_iter()
                .filter(|r| !r.undone)
                .collect();
            (tok, row_ws, rows_for_tok, all_active)
        };

        let active_tok_rows: Vec<&FileChangeRow> =
            ledger_rows.iter().filter(|r| !r.undone).collect();

        let (undo_res, reverted_change_ids) = if !ledger_rows.is_empty() {
            if active_tok_rows.is_empty() {
                return Err("该次文件修改已经被撤销，无需重复操作".into());
            }

            // Pre-flight check ALL active rows in this action batch BEFORE mutating disk
            let mut restore_plans = Vec::with_capacity(active_tok_rows.len());
            for lrow in &active_tok_rows {
                if let Some(latest_for_file) = all_active_rows
                    .iter()
                    .rev()
                    .find(|r| r.file_path == lrow.file_path)
                {
                    if latest_for_file.id != lrow.id {
                        return Err(format!(
                            "安全拒绝撤销：文件 `{}` 在该次操作后又有后续修改，请先回退后续修改或按单文件回退",
                            lrow.file_path
                        ));
                    }
                }
                let live_sha = self
                    .tools
                    .inspect_workspace_file_sha256(thread_ws_root.as_deref(), &lrow.file_path)?;
                if lrow.existed_after {
                    if live_sha.as_deref() != Some(lrow.new_sha256.as_str()) {
                        return Err(format!(
                            "安全拒绝撤销：文件 `{}` 磁盘 SHA-256 不一致（已在外部被手动修改或移除），已中止撤销以保护最新内容",
                            lrow.file_path
                        ));
                    }
                } else if live_sha.is_some() {
                    return Err(format!(
                        "安全拒绝撤销：已删除路径 `{}` 下已被外部重新创建文件，已中止恢复以保护新内容",
                        lrow.file_path
                    ));
                }

                let old_bytes = if lrow.existed_before {
                    self.edit_blobs
                        .get_bytes(&lrow.old_sha256)
                        .ok_or_else(|| {
                            format!("未找到 `{}` 的持久化编辑前快照，无法恢复", lrow.file_path)
                        })?
                } else {
                    Vec::new()
                };
                restore_plans.push((*lrow, old_bytes));
            }

            let mut file_labels = Vec::with_capacity(restore_plans.len());
            let mut last_detail = String::new();
            for (lrow, old_bytes) in restore_plans.into_iter().rev() {
                let res = self.tools.restore_file_state_in(
                    thread_ws_root.as_deref(),
                    &lrow.file_path,
                    lrow.existed_after,
                    &lrow.new_sha256,
                    lrow.existed_before,
                    &old_bytes,
                    &lrow.old_sha256,
                )?;
                last_detail = res.detail;
                file_labels.push(res.file_path);
            }
            file_labels.reverse();

            let change_ids: Vec<String> = active_tok_rows.iter().map(|r| r.id.clone()).collect();
            let summary_res = if file_labels.len() == 1 {
                crate::tools::UndoEditResult {
                    file_path: file_labels[0].clone(),
                    detail: last_detail,
                }
            } else {
                crate::tools::UndoEditResult {
                    file_path: file_labels.join("、"),
                    detail: format!("已原子撤销 {} 项文件变更", file_labels.len()),
                }
            };
            (summary_res, change_ids)
        } else {
            let res = self
                .tools
                .undo_file_edit_in(thread_ws_root.as_deref(), &token)?;
            (res, Vec::new())
        };
        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("撤销期间对话已启动新轮次，状态已变化".into());
            }
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已撤销对 `{}` 的修改（{}）",
                    undo_res.file_path, undo_res.detail
                ),
                created_at: now_ms,
            };
            let action_ids = vec![input.item_id.clone()];
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &reverted_change_ids,
                &action_ids,
                &notice_item,
                now_ms,
            )?;

            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "撤销后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "撤销后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for updated_action in updated_actions {
            self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ItemUpserted {
                    item: updated_action,
                },
            );
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    pub fn revert_file_changes(&self, input: RevertFileInput) -> Result<RevertFileResult, String> {
        let target_file = input.file_path.trim();
        if target_file.is_empty() {
            return Err("待回退的文件路径不能为空".into());
        }
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再回退文件修改",
        )?;

        let (thread_ws_root, active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?
                .workspace_root
                .filter(|s| !s.trim().is_empty());
            let all_rows = guard.store.list_file_changes(&input.thread_id)?;
            let matching: Vec<FileChangeRow> = all_rows
                .into_iter()
                .filter(|r| !r.undone && r.file_path == target_file)
                .collect();
            (row_ws, matching)
        };

        let edit_rows: Vec<&FileChangeRow> = active_rows
            .iter()
            .filter(|r| r.source == FileChangeSource::FileEdit)
            .collect();
        if edit_rows.is_empty() {
            return Err(format!("文件 `{target_file}` 当前没有可回退的受管编辑记录"));
        }
        if active_rows
            .last()
            .is_some_and(|r| r.source == FileChangeSource::ShellDetected)
        {
            return Err(format!(
                "安全拒绝回退：文件 `{target_file}` 在编辑后又被命令行工具修改，请先人工核查当前内容"
            ));
        }

        let first = edit_rows[0];
        let last = *edit_rows.last().unwrap();
        let baseline_bytes = if first.existed_before {
            self.edit_blobs
                .get_bytes(&first.old_sha256)
                .ok_or_else(|| format!("缺少 `{target_file}` 的初始基线快照，无法自动回退"))?
        } else {
            Vec::new()
        };

        let undo_res = self.tools.restore_file_state_in(
            thread_ws_root.as_deref(),
            &first.file_path,
            last.existed_after,
            &last.new_sha256,
            first.existed_before,
            &baseline_bytes,
            &first.old_sha256,
        )?;
        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());

        let change_ids: Vec<String> = edit_rows.iter().map(|r| r.id.clone()).collect();
        let action_ids: Vec<String> = edit_rows.iter().map(|r| r.action_item_id.clone()).collect();
        let edit_count = edit_rows.len();

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已将 `{}` 回退至对话初始基线（共合并回退 {edit_count} 次修改，{}）",
                    undo_res.file_path, undo_res.detail
                ),
                created_at: now_ms,
            };
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &change_ids,
                &action_ids,
                &notice_item,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "回退后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "回退后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for item in updated_actions {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(RevertFileResult {
            file_path: undo_res.file_path,
            detail: undo_res.detail,
            snapshot,
        })
    }

    pub fn undo_turn_edits(&self, input: UndoTurnInput) -> Result<UndoTurnResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再回退整轮修改",
        )?;

        let (thread_ws_root, all_active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?
                .workspace_root
                .filter(|s| !s.trim().is_empty());
            let all_rows = guard.store.list_file_changes(&input.thread_id)?;
            let active: Vec<FileChangeRow> = all_rows.into_iter().filter(|r| !r.undone).collect();
            (row_ws, active)
        };

        let mut file_order: Vec<String> = Vec::new();
        let mut turn_file_rows: HashMap<String, Vec<FileChangeRow>> = HashMap::new();
        for r in &all_active_rows {
            if r.turn_id == input.turn_id && r.source == FileChangeSource::FileEdit {
                if !turn_file_rows.contains_key(&r.file_path) {
                    file_order.push(r.file_path.clone());
                }
                turn_file_rows
                    .entry(r.file_path.clone())
                    .or_default()
                    .push(r.clone());
            }
        }
        if file_order.is_empty() {
            return Err("该轮次没有可回退的受管文件修改记录".into());
        }

        // Phase 1: Pre-flight conflict verification across ALL files in this turn BEFORE mutating disk!
        struct FileRestorePlan {
            file_path: String,
            existed_after: bool,
            expected_current_sha: String,
            existed_before: bool,
            target_bytes: Vec<u8>,
            target_sha: String,
            change_ids: Vec<String>,
            action_ids: Vec<String>,
        }
        let mut plans: Vec<FileRestorePlan> = Vec::with_capacity(file_order.len());
        for fp in &file_order {
            let turn_rows = turn_file_rows.get(fp).unwrap();
            let first = &turn_rows[0];
            let last = turn_rows.last().unwrap();

            // Ensure no later un-reverted change (from a subsequent turn or shell command) sits on top of `last`
            let global_last_for_file = all_active_rows
                .iter()
                .rev()
                .find(|r| &r.file_path == fp)
                .unwrap();
            if global_last_for_file.id != last.id {
                return Err(format!(
                    "安全拒绝整轮回退：文件 `{fp}` 在后续轮次或命令行中又有新改动，请先回退后续修改或按单文件回退"
                ));
            }

            let live_sha = self
                .tools
                .inspect_workspace_file_sha256(thread_ws_root.as_deref(), fp)?;
            if last.existed_after {
                if live_sha.as_deref() != Some(last.new_sha256.as_str()) {
                    return Err(format!(
                        "安全拒绝整轮回退：文件 `{fp}` 已在外部被修改或移除，已中止整轮回退以防产生部分写入状态"
                    ));
                }
            } else if live_sha.is_some() {
                return Err(format!(
                    "安全拒绝整轮回退：已删除路径 `{fp}` 下已被外部新建文件，已中止整轮回退以保护新内容"
                ));
            }
            let target_bytes = if first.existed_before {
                self.edit_blobs
                    .get_bytes(&first.old_sha256)
                    .ok_or_else(|| format!("缺少 `{fp}` 在该轮前的快照数据，已中止整轮回退"))?
            } else {
                Vec::new()
            };
            plans.push(FileRestorePlan {
                file_path: fp.clone(),
                existed_after: last.existed_after,
                expected_current_sha: last.new_sha256.clone(),
                existed_before: first.existed_before,
                target_bytes,
                target_sha: first.old_sha256.clone(),
                change_ids: turn_rows.iter().map(|r| r.id.clone()).collect(),
                action_ids: turn_rows.iter().map(|r| r.action_item_id.clone()).collect(),
            });
        }

        // Phase 2: Execute verified restores in reverse order
        let mut reverted_files = Vec::with_capacity(plans.len());
        let mut all_change_ids = Vec::new();
        let mut all_action_ids = Vec::new();
        for plan in plans.into_iter().rev() {
            let res = self.tools.restore_file_state_in(
                thread_ws_root.as_deref(),
                &plan.file_path,
                plan.existed_after,
                &plan.expected_current_sha,
                plan.existed_before,
                &plan.target_bytes,
                &plan.target_sha,
            )?;
            reverted_files.push(res.file_path);
            all_change_ids.extend(plan.change_ids);
            all_action_ids.extend(plan.action_ids);
        }
        reverted_files.reverse();

        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());
        let detail_msg = format!(
            "已原子回退该轮修改的 {} 个文件：{}",
            reverted_files.len(),
            reverted_files.join("、")
        );

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: Some(input.turn_id.clone()),
                tone: NoticeTone::Info,
                text: detail_msg.clone(),
                created_at: now_ms,
            };
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &all_change_ids,
                &all_action_ids,
                &notice_item,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "整轮回退后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "整轮回退后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for item in updated_actions {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(UndoTurnResult {
            reverted_files,
            detail: detail_msg,
            snapshot,
        })
    }

    pub fn preview_workspace_file_apply(
        &self,
        input: PreviewFileApplyInput,
    ) -> Result<PreviewFileApplyResult, String> {
        let ws_override = match input
            .workspace_root
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => Some(explicit.to_string()),
            None => match input
                .thread_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(tid) => {
                    let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
                    guard
                        .store
                        .get_thread_row(tid)?
                        .and_then(|r| r.workspace_root)
                        .filter(|s| !s.trim().is_empty())
                }
                None => None,
            },
        };
        self.tools.preview_file_apply_in(
            ws_override.as_deref(),
            &input.file_path,
            &input.new_content,
        )
    }

    pub fn apply_workspace_file_content(
        &self,
        input: ApplyFileContentInput,
    ) -> Result<ApplyFileContentResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再受控应用代码块",
        )?;

        let (thread_ws_root, latest_turn_id) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let snap = guard.store.load_snapshot(&input.thread_id, 0)?;
            let last_tid = snap
                .and_then(|s| s.turns.last().map(|t| t.id.clone()))
                .unwrap_or_else(|| "manual-apply".to_string());
            (
                row.workspace_root.filter(|s| !s.trim().is_empty()),
                last_tid,
            )
        };

        let (rec, unified_diff, added_lines, removed_lines) = self.tools.apply_file_content_in(
            thread_ws_root.as_deref(),
            &input.file_path,
            &input.new_content,
            input.expected_base_sha256.as_deref(),
        )?;

        if rec.existed_before {
            let _ = self.edit_blobs.put_bytes(&rec.old_bytes);
        }
        if rec.existed_after {
            let _ = self.edit_blobs.put_bytes(&rec.new_bytes);
        }

        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());
        let now_ms = now_millis();
        let action_item_id = self.next_id("item");
        let detail = format!(
            "+{added_lines} / -{removed_lines} 行 · 已写入 `{}`（支持一键回退）",
            rec.file_path
        );
        let action_item = ConversationItem::Action {
            id: action_item_id.clone(),
            turn_id: latest_turn_id.clone(),
            assistant_item_id: None,
            tool_call_id: self.next_id("apply"),
            tool_name: Some("code_block_apply".into()),
            arguments_json: Some(
                serde_json::json!({ "path": rec.file_path }).to_string(),
            ),
            verb: if rec.existed_before {
                "应用代码块".into()
            } else {
                "应用新建文件".into()
            },
            target_label: rec.file_path.clone(),
            detail: Some(detail.clone()),
            output_text: Some(format!(
                "已受控写入工作区文件 `{}`（+{added_lines} / -{removed_lines} 行）",
                rec.file_path
            )),
            diff_preview: Some(unified_diff),
            exit_code: Some(0),
            state: ActionState::Succeeded,
            operation_id: None,
            artifact_ref: Some(rec.file_path.clone()),
            undo_token: Some(rec.undo_token.clone()),
            undone: false,
            created_at: now_ms,
        };

        let fchg = FileChangeRow {
            id: self.next_id("fchg"),
            thread_id: input.thread_id.clone(),
            turn_id: latest_turn_id,
            action_item_id: action_item_id.clone(),
            undo_token: Some(rec.undo_token),
            file_path: rec.file_path.clone(),
            existed_before: rec.existed_before,
            existed_after: rec.existed_after,
            old_sha256: rec.old_sha256,
            new_sha256: rec.new_sha256,
            source: FileChangeSource::FileEdit,
            undone: false,
            created_at: now_ms,
        };

        let (summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.store.upsert_item(&input.thread_id, &action_item)?;
            guard.store.insert_file_change(&fchg)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "应用代码块后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "应用代码块后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: action_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(ApplyFileContentResult {
            file_path: rec.file_path,
            added_lines,
            removed_lines,
            detail,
            snapshot,
        })
    }

    pub async fn wait_for_turn(&self, turn_id: &str) -> Result<TurnRecord, String> {
        loop {
            let notified = self.turn_done_notify.notified();
            {
                let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
                let threads = guard.store.list_thread_summaries(&HashSet::new())?;
                for t in threads {
                    if let Some(snap) = guard.store.load_snapshot(&t.id, self.current_seq())? {
                        if let Some(found) = snap.turns.into_iter().find(|tr| tr.id == turn_id) {
                            if found.status != TurnStatus::Running {
                                return Ok(found);
                            }
                        }
                    }
                }
            }
            notified.await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_turn_task(
        self: Arc<Self>,
        thread_id: String,
        turn_id: String,
        initial_assistant_item_id: String,
        provider: ProviderProfile,
        model_id: String,
        mut segment_id: String,
        reasoning_effort: ReasoningEffort,
        approval_mode: ApprovalMode,
        turn_workspace_root: Option<String>,
        mut cancel_rx: watch::Receiver<bool>,
        live_text: Arc<Mutex<String>>,
        live_reasoning: Arc<Mutex<String>>,
        live_action_output: Arc<Mutex<Option<(String, String)>>>,
    ) {
        let mut had_any_local_tool_calls = false;
        let mut turn_dirty_files: BTreeMap<String, (Option<String>, u64)> = BTreeMap::new();
        let mut last_verify: Option<(u64, bool, String)> = None;
        let mut action_seq = 0;
        let mut turn_bg_handles = Vec::<String>::new();
        let mut stop_gate_reminded = false;
        let mut retried_output_limit = false;
        let mut budget_call_id: Option<String> = None;
        let resolved_model_caps = sudex_protocol::resolve_model_capabilities(
            provider.protocol,
            &model_id,
            Some(&provider.capabilities),
        );
        let (thread_window_override, thread_worktree_base_root) = self
            .state
            .lock()
            .ok()
            .and_then(|g| g.store.get_thread_row(&thread_id).ok().flatten())
            .map(|r| (r.context_window_override, r.worktree_base_root))
            .unwrap_or((None, None));
        let model_context_window = thread_window_override.unwrap_or(resolved_model_caps.context_window);
        let model_supports_tools = resolved_model_caps.supports_tools;
        let max_tool_rounds = if reasoning_effort == ReasoningEffort::Ultra {
            ULTRA_MAX_TOOL_ROUNDS
        } else {
            MAX_TOOL_ROUNDS
        };

        let (sys_instructions, tool_specs, round_skills, round_mcp_map, round_mcp_servers) =
            self.compose_system_instructions_and_tools_for(turn_workspace_root.as_deref());
        let effective_tool_specs: &[ToolSpec] = if model_supports_tools {
            &tool_specs
        } else {
            &[]
        };

        let use_mcp_router = round_mcp_map.len() > MCP_DIRECT_TOOL_LIMIT;
        'turn_loop: for round in 0..max_tool_rounds {
            let step_assistant_id = if round == 0 {
                initial_assistant_item_id.clone()
            } else {
                let next_aid = self.next_id("item");
                let created_at = now_millis();
                let step_placeholder = ConversationItem::AssistantMessage {
                    id: next_aid.clone(),
                    turn_id: turn_id.clone(),
                    text: String::new(),
                    reasoning_text: None,
                    provider_id: provider.id.clone(),
                    model_id: model_id.clone(),
                    streaming: true,
                    interrupted: false,
                    usage: None,
                    created_at,
                };
                if let Ok(mut buf) = live_text.lock() {
                    buf.clear();
                }
                if let Ok(mut rbuf) = live_reasoning.lock() {
                    rbuf.clear();
                }
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.store.upsert_item(&thread_id, &step_placeholder);
                    if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                        active.assistant_item_id = Some(next_aid.clone());
                    }
                }
                self.emit_event(
                    &thread_id,
                    RuntimeEventPayload::ItemUpserted {
                        item: step_placeholder,
                    },
                );
                next_aid
            };

            // 1. Pre-step watermark check (~90% context occupancy): proactively compact prior history
            //    without mutating history below the threshold (preserving 100% KV cache prefix otherwise).
            {
                let needs_pressure_compact = self
                    .state
                    .lock()
                    .ok()
                    .and_then(|guard| {
                        let row = guard.store.get_thread_row(&thread_id).ok().flatten()?;
                        let snap = guard
                            .store
                            .load_snapshot(&thread_id, self.current_seq())
                            .ok()
                            .flatten()?;
                        let items_with_seq = guard.store.list_items_with_seq(&thread_id).ok()?;
                        let turn_contexts = guard.store.list_turn_contexts(&thread_id).ok()?;
                        let cutoff = row.compaction_cutoff_seq.unwrap_or(0);
                        let raw_active: Vec<ConversationItem> = items_with_seq
                            .into_iter()
                            .filter(|(seq, it)| *seq > cutoff && it.id() != step_assistant_id)
                            .map(|(_, it)| it)
                            .collect();
                        let active = filter_pure_failed_turn_items(&raw_active, &snap.turns);
                        let usage = estimate_context_usage_for_route(
                            sys_instructions.as_deref(),
                            row.compaction_summary.as_deref(),
                            &active,
                            &active,
                            Some(&turn_contexts),
                            model_context_window,
                            Some((provider.id.as_str(), model_id.as_str())),
                        );
                        let compact_threshold = resolved_model_caps.auto_compact_threshold(
                            model_context_window,
                            thread_window_override.is_some(),
                            None,
                        );
                        Some(
                            usage.estimated_tokens >= compact_threshold
                                || usage.usage_percent >= AUTO_COMPACT_PRESSURE_PERCENT,
                        )
                    })
                    .unwrap_or(false);

                if needs_pressure_compact {
                    if let Some(new_seg) = self
                        .try_auto_compact_in_turn(
                            &thread_id,
                            &turn_id,
                            &step_assistant_id,
                            &provider,
                            sys_instructions.as_deref(), effective_tool_specs, reasoning_effort,
                            AutoCompactTrigger::Pressure,
                            &mut cancel_rx,
                        )
                        .await
                    {
                        segment_id = new_seg;
                    }
                }
            }

            let mut assistant_created_at = now_millis();
            let mut stream_outcome_opt = None;

            for overflow_attempt in 0..=1u8 {
                let prep = {
                    let guard = match self.state.lock() {
                        Ok(g) => g,
                        Err(_) => break 'turn_loop,
                    };
                    let row = match guard.store.get_thread_row(&thread_id) {
                        Ok(Some(r)) => r,
                        _ => break 'turn_loop,
                    };
                    let snap = match guard.store.load_snapshot(&thread_id, self.current_seq()) {
                        Ok(Some(s)) => s,
                        _ => break 'turn_loop,
                    };
                    let items_with_seq = guard
                        .store
                        .list_items_with_seq(&thread_id)
                        .unwrap_or_default();
                    let continuations = guard.store.list_continuations(&thread_id).unwrap_or_default();
                    let seg_turns = guard
                        .store
                        .turn_ids_for_segment(&thread_id, &segment_id)
                        .unwrap_or_default();
                    let turn_contexts = guard.store.list_turn_contexts(&thread_id).unwrap_or_default();
                    let api_key = self.secrets.get_api_key(&provider.id).ok().flatten();
                    (
                        row.compaction_summary,
                        row.compaction_cutoff_seq,
                        row.fast_mode,
                        items_with_seq,
                        snap.turns,
                        continuations,
                        seg_turns,
                        turn_contexts,
                        api_key,
                    )
                };

                let (
                    compaction_summary,
                    compaction_cutoff_seq,
                    thread_fast_mode,
                    items_with_seq,
                    all_turns,
                    continuations,
                    seg_turns,
                    turn_contexts,
                    api_key,
                ) = prep;
                let active_items: Vec<ConversationItem> = items_with_seq
                    .into_iter()
                    .filter(|(seq, _)| compaction_cutoff_seq.map(|c| *seq > c).unwrap_or(true))
                    .map(|(_, item)| item)
                    .collect();
                let filtered_items = filter_pure_failed_turn_items(&active_items, &all_turns);
                let mut prior_items = Vec::new();
                let mut current_turn_items = Vec::new();

                for item in filtered_items {
                    if item.id() == step_assistant_id {
                        assistant_created_at = item.created_at();
                        continue;
                    }
                    if item.turn_id() == Some(turn_id.as_str()) {
                        current_turn_items.push(item);
                    } else {
                        prior_items.push(item);
                    }
                }

                let mut wire_items = std::borrow::Cow::Borrowed(current_turn_items.as_slice());
                if let Some(id) = &budget_call_id {
                    append_budget_hint(wire_items.to_mut(), id);
                }
                let mut compiled = compile_provider_request_full(
                    &provider,
                    &model_id,
                    &segment_id,
                    &prior_items,
                    &wire_items,
                    &continuations,
                    effective_tool_specs,
                    Some(&seg_turns),
                    sys_instructions.as_deref(),
                    Some(&turn_contexts),
                    reasoning_effort,
                    compaction_summary.as_deref(),
                    Some(&|id| self.load_request_image(id)),
                );
                crate::context::apply_fast_mode_to_request(
                    &provider,
                    &model_id,
                    &mut compiled.body,
                    thread_fast_mode,
                );

                let delta_item_id = step_assistant_id.clone();
                let reasoning_item_id = step_assistant_id.clone();
                let mut stream_options = StreamProviderOptions::default();
                let test_backoff_ms = self.retry_base_backoff_ms_for_tests.load(Ordering::Acquire);
                if test_backoff_ms > 0 {
                    stream_options.base_backoff_ms = test_backoff_ms;
                }
                let mut retry_notice_id: Option<String> = None;
                let mut retry_count: u32 = 0;
                let candidate_outcome = stream_provider_response_with_options_and_retry(
                    self.http_for(&provider),
                    self.http_fallback_for(&provider),
                    &provider,
                    api_key.as_deref().map(String::as_str),
                    &compiled.body,
                    stream_options,
                    &mut cancel_rx,
                    |delta| {
                        if let Ok(mut buf) = live_text.lock() {
                            buf.push_str(delta);
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::AssistantDelta {
                                turn_id: turn_id.clone(),
                                item_id: delta_item_id.clone(),
                                delta: delta.to_string(),
                                text: None,
                            },
                        );
                    },
                    |rdelta| {
                        if let Ok(mut buf) = live_reasoning.lock() {
                            buf.push_str(rdelta);
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::AssistantReasoningDelta {
                                turn_id: turn_id.clone(),
                                item_id: reasoning_item_id.clone(),
                                delta: rdelta.to_string(),
                                text: None,
                            },
                        );
                    },
                    |attempt, max_retries, delay_ms, reason| {
                        retry_count = attempt;
                        let nid = retry_notice_id
                            .get_or_insert_with(|| self.next_id("item"))
                            .clone();
                        let wait_label = if delay_ms >= 1000 {
                            format!("{:.1}s", (delay_ms as f64) / 1000.0)
                        } else {
                            format!("{delay_ms}ms")
                        };
                        let notice = ConversationItem::SystemNotice {
                            id: nid,
                            turn_id: Some(turn_id.clone()),
                            tone: NoticeTone::Warning,
                            text: format!(
                                "上游服务瞬态繁忙（{reason}），将在 {wait_label} 后自动进行第 {attempt}/{max_retries} 次重连…"
                            ),
                            created_at: now_millis(),
                        };
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &notice);
                        }
                        self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                    },
                )
                .await;

                if retry_count > 0 {
                    if let (Some(nid), Ok(ref res)) = (retry_notice_id.as_ref(), &candidate_outcome) {
                        if res.termination == StreamTermination::Completed {
                            let recovered_notice = ConversationItem::SystemNotice {
                                id: nid.clone(),
                                turn_id: Some(turn_id.clone()),
                                tone: NoticeTone::Info,
                                text: format!(
                                    "上游瞬态抖动已恢复（第 {retry_count} 次重试成功），继续生成回复"
                                ),
                                created_at: now_millis(),
                            };
                            if let Ok(mut guard) = self.state.lock() {
                                let _ = guard.store.upsert_item(&thread_id, &recovered_notice);
                            }
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::ItemUpserted {
                                    item: recovered_notice,
                                },
                            );
                        }
                    }
                }

                if let Ok(mut guard) = self.state.lock() {
                    if let Some(memory) = guard.memory.get_mut(&thread_id) {
                        memory.record_request(
                            &compiled.body,
                            &segment_id,
                            candidate_outcome.as_ref().ok().and_then(|r| r.usage.as_ref()),
                        );
                    }
                }

                // 2. Reactive overflow self-healing: if upstream rejected the request due to context length
                //    before any delta was streamed, compact once and retry this step seamlessly.
                let nothing_streamed = live_text.lock().map_or(true, |g| g.is_empty())
                    && live_reasoning.lock().map_or(true, |g| g.is_empty());
                let overflow_msg = match &candidate_outcome {
                    Err(e) if is_context_overflow_error(e) => Some(e.as_str()),
                    Ok(r) => match &r.termination {
                        StreamTermination::Interrupted(reason)
                            if r.full_text.is_empty()
                                && r.reasoning_text.is_empty()
                                && is_context_overflow_error(reason) =>
                        {
                            Some(reason.as_str())
                        }
                        _ => None,
                    },
                    _ => None,
                };

                if overflow_attempt == 0 && nothing_streamed && overflow_msg.is_some() {
                    if let Some(new_seg) = self
                        .try_auto_compact_in_turn(
                            &thread_id,
                            &turn_id,
                            &step_assistant_id,
                            &provider,
                            sys_instructions.as_deref(), effective_tool_specs, reasoning_effort,
                            AutoCompactTrigger::OverflowError,
                            &mut cancel_rx,
                        )
                        .await
                    {
                        segment_id = new_seg;
                        continue;
                    }
                }

                stream_outcome_opt = Some((candidate_outcome, prior_items, current_turn_items));
                break;
            }

            let Some((stream_outcome, mut prior_items, current_turn_items)) = stream_outcome_opt else {
                break 'turn_loop;
            };

            match stream_outcome {
                Ok(res) => match res.termination {
                    StreamTermination::Completed => {
                        let final_reasoning =
                            (!res.reasoning_text.trim().is_empty()).then_some(res.reasoning_text);
                        let final_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id.clone(),
                            turn_id: turn_id.clone(),
                            text: res.full_text.clone(),
                            reasoning_text: final_reasoning,
                            provider_id: provider.id.clone(),
                            model_id: model_id.clone(),
                            streaming: false,
                            interrupted: false,
                            usage: res.usage.map(|u| u.stats),
                            created_at: assistant_created_at,
                        };
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &final_assistant);
                            if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                                active.assistant_item_id = None;
                            }
                        }
                        if !res.tool_calls.is_empty() {
                            had_any_local_tool_calls = true;
                        }

                        let mut continuation_data = res.continuation;
                        if had_any_local_tool_calls {
                            continuation_data.response_id = None;
                        }
                        if !continuation_data.is_empty() {
                            prior_items.extend(current_turn_items);
                            prior_items.push(final_assistant.clone());
                            let prefix_hash = compute_portable_history_hash(&prior_items);
                            if let Ok(guard) = self.state.lock() {
                                let cont = StoredContinuation {
                                    id: self.next_id("cont"),
                                    thread_id: thread_id.clone(),
                                    turn_id: turn_id.clone(),
                                    assistant_item_id: Some(step_assistant_id.clone()),
                                    segment_id: segment_id.clone(),
                                    provider_id: provider.id.clone(),
                                    endpoint: provider.endpoint.clone(),
                                    protocol: provider.protocol,
                                    model_id: model_id.clone(),
                                    adapter_version: ADAPTER_VERSION.to_string(),
                                    history_prefix_hash: prefix_hash,
                                    data: continuation_data,
                                    created_at: now_millis(),
                                };
                                let _ = guard.store.insert_continuation(&cont);
                            }
                        }

                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: final_assistant,
                            },
                        );

                        // Natural turn completion when no tool calls were requested
                        // (unless a `Steer` arrived during streaming — if so, continue into next step!)
                        if res.tool_calls.is_empty() {
                            if round + 1 < max_tool_rounds
                                && !*cancel_rx.borrow()
                                && self.consume_pending_steers_for_turn(
                                    &thread_id,
                                    &turn_id,
                                    turn_workspace_root.as_deref(),
                                    &segment_id,
                                ) > 0
                            {
                                continue 'turn_loop;
                            }
                            if !stop_gate_reminded && round + 1 < max_tool_rounds && !*cancel_rx.borrow() {
                                let dirty = stop_gate_feedback(&turn_dirty_files, last_verify.as_ref(), |path| {
                                    self.tools.inspect_workspace_file_sha256(turn_workspace_root.as_deref(), path)
                                });
                                let background = background_stop_feedback(&turn_bg_handles, || {
                                    self.tools.list_background_processes(turn_workspace_root.as_deref())
                                });
                                let reasons: Vec<_> = dirty.into_iter().chain(background).collect();
                                if !reasons.is_empty() {
                                    let reason = reasons.join("。");
                                    let feedback = ConversationItem::SystemNotice {
                                        id: self.next_id("item"),
                                        turn_id: Some(turn_id.clone()),
                                        tone: NoticeTone::Info,
                                        text: format!("{}{reason}。请核对后继续。", context::STOP_REMINDER),
                                        created_at: now_millis(),
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        let _ = guard.store.upsert_item(&thread_id, &feedback);
                                    }
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::ItemUpserted { item: feedback },
                                    );
                                    stop_gate_reminded = true;
                                    continue 'turn_loop;
                                }
                            }
                            let updated_turn_opt = self
                                .state
                                .lock()
                                .ok()
                                .and_then(|g| {
                                    g.store
                                        .update_turn(
                                            &turn_id,
                                            TurnStatus::Completed,
                                            None,
                                            Some(now_millis()),
                                        )
                                        .ok()
                                });
                            if let Some(updated_turn) = updated_turn_opt {
                                self.emit_event(
                                    &thread_id,
                                    RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                                );
                            }
                            break 'turn_loop;
                        }

                        // Execute completed, well-formed tool calls with bounded parallel read-only batching:
                        // contiguous approval-free read-only tools (`skill_read`, `file_read`, `workspace_list`,
                        // `workspace_search`, `sukit_context`, or opt-in `readOnlyHint` MCP tools) run concurrently
                        // (capped at MAX_PARALLEL_READONLY_TOOLS = 4) while preserving deterministic SQLite row order;
                        // mutating or approval-gated calls act as strict sequential barriers.
                        let scoped_rules = self.state.lock().ok().map(|mut state| {
                            state.memory.entry(thread_id.clone()).or_default()
                                .scoped_rules(turn_workspace_root.as_deref(), &segment_id)
                        });
                        let total_tool_calls = res.tool_calls;
                        if round + 2 == max_tool_rounds {
                            budget_call_id = total_tool_calls.last().map(|tc| tc.call_id.clone());
                        }
                        let readonly_mcp = |name: &str| round_mcp_map.get(name).is_some_and(|(srv, tl)| {
                            mcp::is_approval_free_readonly(srv, tl)
                        });
                        let can_peek_parallel_name = |name: &str| -> bool {
                            if (use_mcp_router && name == "mcp_tool_search")
                                || name == "skill_read"
                                || name == "tool_output_read"
                                || name == "delegate_subagent"
                            {
                                return true;
                            }
                            if name.starts_with("mcp__") {
                                return !use_mcp_router && readonly_mcp(name);
                            }
                            !matches!(name, "mcp_tool_search" | "mcp_tool_call") && self.tools.is_read_only_tool_name(name)
                        };
                        let is_prepared_parallel_readonly =
                            |route: &ToolDispatchRoute,
                             req: &ToolCallRequest,
                             prepared: &PreparedAction|
                             -> bool {
                                if prepared.requires_approval {
                                    return false;
                                }
                                match route {
                                    ToolDispatchRoute::BuiltinSkillRead
                                    | ToolDispatchRoute::BuiltinToolOutputRead
                                    | ToolDispatchRoute::BuiltinSubagent
                                    | ToolDispatchRoute::BuiltinMcpSearch => true,
                                    ToolDispatchRoute::BuiltinTodoWrite
                                    | ToolDispatchRoute::BuiltinAskUser
                                    | ToolDispatchRoute::BuiltinWebFetch => false,
                                    ToolDispatchRoute::ExternalMcp { tool, .. } => {
                                        tool.read_only_hint && !tool.destructive_hint
                                    }
                                    ToolDispatchRoute::HostProvider => {
                                        self.tools.is_parallel_read_only(req, prepared)
                                    }
                                }
                            };
                        let check_plan_only_gate =
                            |tool_name: &str| -> Result<(), String> {
                                if approval_mode != ApprovalMode::PlanOnly {
                                    return Ok(());
                                }
                                let allowed = match tool_name {
                                    "skill_read" | "tool_output_read" | "todo_write" |
                                    "delegate_subagent" | "ask_user" | "web_fetch" => true,
                                    "mcp_tool_search" if use_mcp_router => true,
                                    name if name.starts_with("mcp__") => readonly_mcp(name),
                                    name => self.tools.is_read_only_tool_name(name),
                                };
                                if allowed {
                                    Ok(())
                                } else {
                                    Err(format!(
                                        "安全拦截（规划只读模式）：当前处于 Plan 只读模式，运行时已硬性禁止调用 `{tool_name}` 等写文件、运行命令或非只读工具。请仅使用只读工具、`delegate_subagent`、`ask_user` 与 `todo_write` 输出实施方案，待用户点击「确认方案并切换执行」后再落地修改。"
                                    ))
                                }
                            };

                        let mut tc_idx = 0usize;
                        while tc_idx < total_tool_calls.len() {
                            if *cancel_rx.borrow() {
                                self.cancel_remaining_tool_calls(
                                    &thread_id,
                                    &turn_id,
                                    &step_assistant_id,
                                    &total_tool_calls[tc_idx..],
                                );
                                let updated_turn_opt = self.state.lock().ok().and_then(|g| {
                                    g.store
                                        .update_turn(
                                            &turn_id,
                                            TurnStatus::Cancelled,
                                            Some("用户已停止生成"),
                                            Some(now_millis()),
                                        )
                                        .ok()
                                });
                                if let Some(updated_turn) = updated_turn_opt {
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                                    );
                                }
                                break 'turn_loop;
                            }

                            let tc = total_tool_calls[tc_idx].clone();
                            let args_json_str = serde_json::to_string(&tc.arguments)
                                .unwrap_or_else(|_| "{}".to_string());
                            let mut req = ToolCallRequest {
                                thread_id: thread_id.clone(),
                                turn_id: turn_id.clone(),
                                tool_call_id: tc.call_id.clone(),
                                name: tc.name.clone(),
                                arguments: tc.arguments.clone(),
                                workspace_root: turn_workspace_root.clone(),
                            };

                            let admission = match tc.name.as_str() {
                                "mcp_tool_call" if use_mcp_router => resolve_wrapped_mcp(&round_mcp_map, &mut req),
                                "mcp_tool_call" | "mcp_tool_search" if !use_mcp_router => Err("当前目录使用直接 MCP 工具名".into()),
                                name if use_mcp_router && name.starts_with("mcp__") => Err("请通过 mcp_tool_call 调用已检索的工具".into()),
                                _ => Ok(()),
                            };
                            // Keep tc and args_json_str in their original wire form for history replay.
                            let (dispatch_route, prep_result) = if let Err(err) = admission.and_then(|_| check_plan_only_gate(&req.name)) {
                                (ToolDispatchRoute::HostProvider, Err(err))
                            } else if tc.name == "skill_read" {
                                let prep = prepare_builtin_skill_read(&round_skills, &req);
                                (ToolDispatchRoute::BuiltinSkillRead, prep)
                            } else if tc.name == "tool_output_read" {
                                let prep =
                                    prepare_builtin_tool_output_read(self.spills.as_ref(), &req);
                                (ToolDispatchRoute::BuiltinToolOutputRead, prep)
                            } else if tc.name == "todo_write" {
                                let prep = prepare_builtin_todo_write(&req);
                                (ToolDispatchRoute::BuiltinTodoWrite, prep)
                            } else if tc.name == "delegate_subagent" {
                                let prep = prepare_builtin_subagent(&req);
                                (ToolDispatchRoute::BuiltinSubagent, prep)
                            } else if tc.name == "ask_user" {
                                let prep = prepare_builtin_ask_user(&req);
                                (ToolDispatchRoute::BuiltinAskUser, prep)
                            } else if tc.name == "web_fetch" {
                                let allow_lb = self
                                    .allow_loopback_web_fetch_for_tests
                                    .load(Ordering::Acquire);
                                let prep = prepare_builtin_web_fetch(&req, allow_lb);
                                (ToolDispatchRoute::BuiltinWebFetch, prep)
                            } else if tc.name == "mcp_tool_search" {
                                (ToolDispatchRoute::BuiltinMcpSearch, Ok(prepare_mcp_search(&req)))
                            } else if req.name.starts_with("mcp__") {
                                match resolve_round_mcp_tool(
                                    &round_mcp_map,
                                    &round_mcp_servers,
                                    &req.name,
                                ) {
                                    Ok((server, tool)) => {
                                        let prep = prepare_external_mcp_call(&server, &tool, &req.arguments.to_string());
                                        (ToolDispatchRoute::ExternalMcp { server, tool }, Ok(prep))
                                    }
                                    Err(err) => (ToolDispatchRoute::HostProvider, Err(err)),
                                }
                            } else {
                                (ToolDispatchRoute::HostProvider, self.tools.prepare(&req).await)
                            };
                            // Fast path: if this call is an approval-free read-only tool and followed by
                            // more read-only calls, collect the contiguous read-only batch and execute concurrently!
                            let mut deferred_prep_err: Option<(CompletedToolCall, String, String)> =
                                None;
                            if let Ok(ref first_prepared) = prep_result {
                                if is_prepared_parallel_readonly(
                                    &dispatch_route,
                                    &req,
                                    first_prepared,
                                ) && tc_idx + 1 < total_tool_calls.len()
                                    && can_peek_parallel_name(&total_tool_calls[tc_idx + 1].name)
                                {
                                    struct ParallelBatchEntry {
                                        tc: CompletedToolCall,
                                        args_json_str: String,
                                        req: ToolCallRequest,
                                        route: ToolDispatchRoute,
                                        prepared: PreparedAction,
                                        action_item_id: String,
                                        op_id: String,
                                        created_at: i64,
                                    }

                                    let base_ts = now_millis();
                                    let mut batch = vec![ParallelBatchEntry {
                                        tc: tc.clone(),
                                        args_json_str: args_json_str.clone(),
                                        req: req.clone(),
                                        route: dispatch_route.clone(),
                                        prepared: first_prepared.clone(),
                                        action_item_id: self.next_id("item"),
                                        op_id: self.next_id("op"),
                                        created_at: base_ts,
                                    }];

                                    let mut look_idx = tc_idx + 1;
                                    while look_idx < total_tool_calls.len() {
                                        let next_tc = &total_tool_calls[look_idx];
                                        if !can_peek_parallel_name(&next_tc.name) {
                                            break;
                                        }
                                        let next_args_str =
                                            serde_json::to_string(&next_tc.arguments)
                                                .unwrap_or_else(|_| "{}".to_string());
                                        let next_req = ToolCallRequest {
                                            thread_id: thread_id.clone(),
                                            turn_id: turn_id.clone(),
                                            tool_call_id: next_tc.call_id.clone(),
                                            name: next_tc.name.clone(),
                                            arguments: next_tc.arguments.clone(),
                                            workspace_root: turn_workspace_root.clone(),
                                        };
                                        let (next_route, next_prep) =
                                            if next_tc.name == "skill_read" {
                                                (
                                                    ToolDispatchRoute::BuiltinSkillRead,
                                                    prepare_builtin_skill_read(
                                                        &round_skills,
                                                        &next_req,
                                                    ),
                                                )
                                            } else if next_tc.name == "tool_output_read" {
                                                (
                                                    ToolDispatchRoute::BuiltinToolOutputRead,
                                                    prepare_builtin_tool_output_read(
                                                        self.spills.as_ref(),
                                                        &next_req,
                                                    ),
                                                )
                                            } else if next_tc.name == "delegate_subagent" {
                                                (
                                                    ToolDispatchRoute::BuiltinSubagent,
                                                    prepare_builtin_subagent(&next_req),
                                                )
                                            } else if next_tc.name == "mcp_tool_search" {
                                                (ToolDispatchRoute::BuiltinMcpSearch, Ok(prepare_mcp_search(&next_req)))
                                            } else if next_tc.name.starts_with("mcp__") {
                                                match resolve_round_mcp_tool(
                                                    &round_mcp_map,
                                                    &round_mcp_servers,
                                                    &next_tc.name,
                                                ) {
                                                    Ok((srv, tl)) => {
                                                        let p = prepare_external_mcp_call(
                                                            &srv,
                                                            &tl,
                                                            &next_args_str,
                                                        );
                                                        (
                                                            ToolDispatchRoute::ExternalMcp {
                                                                server: srv,
                                                                tool: tl,
                                                            },
                                                            Ok(p),
                                                        )
                                                    }
                                                    Err(e) => (ToolDispatchRoute::HostProvider, Err(e)),
                                                }
                                            } else {
                                                (
                                                    ToolDispatchRoute::HostProvider,
                                                    self.tools.prepare(&next_req).await,
                                                )
                                            };

                                        match next_prep {
                                            Ok(p)
                                                if is_prepared_parallel_readonly(
                                                    &next_route,
                                                    &next_req,
                                                    &p,
                                                ) =>
                                            {
                                                let offset = batch.len() as i64;
                                                batch.push(ParallelBatchEntry {
                                                    tc: next_tc.clone(),
                                                    args_json_str: next_args_str,
                                                    req: next_req,
                                                    route: next_route,
                                                    prepared: p,
                                                    action_item_id: self.next_id("item"),
                                                    op_id: self.next_id("op"),
                                                    created_at: base_ts + offset,
                                                });
                                                look_idx += 1;
                                            }
                                            Ok(_) => {
                                                // Requires approval or not parallel-certified; leave at `look_idx` for sequential handling.
                                                break;
                                            }
                                            Err(e) => {
                                                deferred_prep_err = Some((
                                                    next_tc.clone(),
                                                    next_args_str,
                                                    e,
                                                ));
                                                look_idx += 1;
                                                break;
                                            }
                                        }
                                    }

                                    if batch.len() >= 2 {
                                        // 1) Pre-insert all Running Action items in deterministic call order
                                        let mut running_items = Vec::with_capacity(batch.len());
                                        for entry in &batch {
                                            running_items.push((
                                                entry.op_id.clone(),
                                                ConversationItem::Action {
                                                    id: entry.action_item_id.clone(),
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(
                                                        step_assistant_id.clone(),
                                                    ),
                                                    tool_call_id: entry.tc.call_id.clone(),
                                                    tool_name: Some(entry.tc.name.clone()),
                                                    arguments_json: Some(
                                                        entry.args_json_str.clone(),
                                                    ),
                                                    verb: entry.prepared.verb.clone(),
                                                    target_label: entry
                                                        .prepared
                                                        .target_label
                                                        .clone(),
                                                    detail: entry.prepared.detail.clone(),
                                                    output_text: None,
                                                    diff_preview: entry
                                                        .prepared
                                                        .diff_preview
                                                        .clone(),
                                                    exit_code: None,
                                                    state: ActionState::Running,
                                                    operation_id: Some(entry.op_id.clone()),
                                                    artifact_ref: None,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: entry.created_at,
                                                },
                                            ));
                                        }
                                        if let Ok(mut guard) = self.state.lock() {
                                            let op_ts = now_millis();
                                            for (op_id, item) in &running_items {
                                                let _ = guard.store.upsert_item(&thread_id, item);
                                                let _ = guard.store.upsert_operation(
                                                    op_id,
                                                    &thread_id,
                                                    &turn_id,
                                                    item.id(),
                                                    OperationState::Running,
                                                    None,
                                                    op_ts,
                                                );
                                            }
                                        }
                                        for (_, item) in running_items {
                                            self.emit_event(
                                                &thread_id,
                                                RuntimeEventPayload::ItemUpserted { item },
                                            );
                                        }

                                        // 2) Execute batch concurrently bounded by MAX_PARALLEL_READONLY_TOOLS
                                        let sem = Arc::new(tokio::sync::Semaphore::new(
                                            MAX_PARALLEL_READONLY_TOOLS,
                                        ));
                                        let skills_arc = Arc::new(round_skills.clone());
                                        let provider_arc = Arc::new(provider.clone());
                                        let mut join_set = tokio::task::JoinSet::new();

                                        for entry in batch {
                                            let rt_task = Arc::clone(&self);
                                            let sem_task = Arc::clone(&sem);
                                            let skills_task = Arc::clone(&skills_arc);
                                            let catalog = Arc::clone(&round_mcp_map);
                                            let prov_task = Arc::clone(&provider_arc);
                                            let mdl_task = model_id.clone();
                                            let seg_task = segment_id.clone();
                                            let scoped_rules = scoped_rules.clone();
                                            let ws_task = turn_workspace_root.clone();
                                            let eff_task = reasoning_effort;
                                            let mut task_cancel = cancel_rx.clone();
                                            let th_task = thread_id.clone();
                                            let turn_task = turn_id.clone();
                                            let step_asst_task = step_assistant_id.clone();

                                            join_set.spawn(async move {
                                                let sem_permit = tokio::select! {
                                                    _ = wait_turn_cancelled(&mut task_cancel) => None,
                                                    p = sem_task.acquire_owned() => p.ok(),
                                                };

                                                let exec_res = if sem_permit.is_none()
                                                    || *task_cancel.borrow()
                                                {
                                                    Err("用户已停止，执行已中断".to_string())
                                                } else {
                                                    let permit = ExecutionPermit::mint(
                                                        &turn_task,
                                                        &entry.tc.call_id,
                                                    );
                                                    match entry.route {
                                                        ToolDispatchRoute::BuiltinSkillRead => {
                                                            let latest_disabled: HashSet<String> =
                                                                rt_task
                                                                    .extensions
                                                                    .lock()
                                                                    .ok()
                                                                    .map(|mut ext| {
                                                                        ext.sync_from_disk_graceful();
                                                                        ext.data
                                                                            .disabled_skill_ids
                                                                            .iter()
                                                                            .cloned()
                                                                            .collect()
                                                                    })
                                                                    .unwrap_or_default();
                                                            let live_skills: Vec<SkillEntry> =
                                                                skills_task
                                                                    .iter()
                                                                    .map(|s| {
                                                                        let mut c = s.clone();
                                                                        c.enabled = !latest_disabled
                                                                            .contains(&s.id);
                                                                        c
                                                                    })
                                                                    .collect();
                                                            execute_builtin_skill_read(
                                                                &live_skills,
                                                                &entry.req,
                                                            )
                                                        }
                                                        ToolDispatchRoute::BuiltinToolOutputRead => {
                                                            execute_builtin_tool_output_read(
                                                                rt_task.spills.as_ref(),
                                                                &entry.req,
                                                            )
                                                        }
                                                        ToolDispatchRoute::BuiltinSubagent => {
                                                            let par_accum = Arc::new(Mutex::new(String::new()));
                                                            let rt_emit = Arc::clone(&rt_task);
                                                            let th_emit = th_task.clone();
                                                            let tn_emit = turn_task.clone();
                                                            let item_emit = entry.action_item_id.clone();
                                                            let par_sink: OutputChunkSink = Arc::new(move |chunk: &str| {
                                                                if chunk.is_empty() {
                                                                    return;
                                                                }
                                                                let payload = {
                                                                    let Ok(mut acc) = par_accum.lock() else {
                                                                        return;
                                                                    };
                                                                    let appended = append_bounded_utf8_in_place(
                                                                        &mut acc,
                                                                        chunk,
                                                                        MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                                    );
                                                                    if appended.is_empty() {
                                                                        None
                                                                    } else {
                                                                        Some((appended.to_string(), acc.clone()))
                                                                    }
                                                                };
                                                                if let Some((delta, output_text)) = payload {
                                                                    rt_emit.emit_event(
                                                                        &th_emit,
                                                                        RuntimeEventPayload::ActionOutputDelta {
                                                                            turn_id: tn_emit.clone(),
                                                                            item_id: item_emit.clone(),
                                                                            delta,
                                                                            output_text,
                                                                        },
                                                                    );
                                                                }
                                                            });
                                                            rt_task
                                                                .execute_builtin_subagent(
                                                                    &prov_task,
                                                                    &mdl_task,
                                                                    &seg_task,
                                                                    eff_task,
                                                                    ws_task.as_deref(),
                                                                    &skills_task,
                                                                    &catalog,
                                                                    &entry.req,
                                                                    &mut task_cancel,
                                                                    Some(par_sink),
                                                                )
                                                                .await
                                                        }
                                                        ToolDispatchRoute::BuiltinMcpSearch => search_mcp_tools(&catalog, &entry.req.arguments),
                                                        ToolDispatchRoute::BuiltinTodoWrite
                                                        | ToolDispatchRoute::BuiltinAskUser
                                                        | ToolDispatchRoute::BuiltinWebFetch => {
                                                            Err("该内置工具不参与只读并行批次".into())
                                                        }
                                                        ToolDispatchRoute::ExternalMcp {
                                                            ref server,
                                                            ref tool,
                                                        } => {
                                                            rt_task.execute_external_mcp_call(server, tool, &entry.req.arguments, &mut task_cancel).await
                                                        }
                                                        ToolDispatchRoute::HostProvider => {
                                                            rt_task
                                                                .tools
                                                                .execute_streaming(
                                                                    &entry.req,
                                                                    permit,
                                                                    &mut task_cancel,
                                                                    None,
                                                                )
                                                                .await
                                                        }
                                                    }
                                                };

                                                drop(sem_permit);
                                                let cancelled_now = *task_cancel.borrow();
                                                let (
                                                    effective_op_id,
                                                    final_state,
                                                    op_state,
                                                    bounded_output,
                                                    detail_out,
                                                    diff_out,
                                                    exit_out,
                                                    artifact_out,
                                                ) = match exec_res {
                                                    Ok(out) => {
                                                        let chosen_op_id = out
                                                            .operation_id
                                                            .as_deref()
                                                            .map(str::trim)
                                                            .filter(|s| !s.is_empty())
                                                            .map(str::to_string)
                                                            .unwrap_or_else(|| entry.op_id.clone());
                                                        let a_state = if cancelled_now
                                                            || out.state == OperationState::Cancelled
                                                        {
                                                            ActionState::Cancelled
                                                        } else {
                                                            match out.state {
                                                                OperationState::Queued => {
                                                                    ActionState::Queued
                                                                }
                                                                OperationState::Running => {
                                                                    ActionState::Running
                                                                }
                                                                OperationState::Succeeded => {
                                                                    ActionState::Succeeded
                                                                }
                                                                OperationState::Failed => {
                                                                    ActionState::Failed
                                                                }
                                                                OperationState::Cancelled => {
                                                                    ActionState::Cancelled
                                                                }
                                                                OperationState::Unknown => {
                                                                    ActionState::Unknown
                                                                }
                                                            }
                                                        };
                                                        let eff_op_state = if cancelled_now {
                                                            OperationState::Cancelled
                                                        } else {
                                                            out.state
                                                        };
                                                        let (spilled_text, spill_ref) = rt_task
                                                            .spills
                                                            .persist_if_oversized(
                                                                &turn_task,
                                                                &entry.tc.call_id,
                                                                &out.output_text,
                                                            );
                                                        let mut clipped = truncate_tool_output_utf8(
                                                            &spilled_text,
                                                            MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                        );
                                                        if a_state == ActionState::Succeeded {
                                                            if let Some(rules) = &scoped_rules {
                                                                rules.append(&entry.req.name, &entry.req.arguments, &[], &mut clipped);
                                                            }
                                                        }
                                                        let d_out = out.detail.or_else(|| {
                                                            let preview: String =
                                                                clipped.chars().take(160).collect();
                                                            (!preview.trim().is_empty())
                                                                .then_some(preview)
                                                        });
                                                        (
                                                            chosen_op_id,
                                                            a_state,
                                                            eff_op_state,
                                                            Some(clipped),
                                                            d_out,
                                                            out.diff_preview
                                                                .or(entry.prepared.diff_preview),
                                                            out.exit_code,
                                                            out.artifact_ref.or(spill_ref),
                                                        )
                                                    }
                                                    Err(err) => {
                                                        if cancelled_now {
                                                            (
                                                                entry.op_id.clone(),
                                                                ActionState::Cancelled,
                                                                OperationState::Cancelled,
                                                                Some("用户已停止，执行已中断".into()),
                                                                Some("用户已停止，执行已中断".into()),
                                                                entry.prepared.diff_preview,
                                                                None,
                                                                None,
                                                            )
                                                        } else {
                                                            let formatted_err =
                                                                format!("工具执行失败：{err}");
                                                            (
                                                                entry.op_id.clone(),
                                                                ActionState::Failed,
                                                                OperationState::Failed,
                                                                Some(truncate_tool_output_utf8(
                                                                    &formatted_err,
                                                                    MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                                )),
                                                                Some(err),
                                                                entry.prepared.diff_preview,
                                                                None,
                                                                None,
                                                            )
                                                        }
                                                    }
                                                };

                                                let done_action = ConversationItem::Action {
                                                    id: entry.action_item_id.clone(),
                                                    turn_id: turn_task.clone(),
                                                    assistant_item_id: Some(step_asst_task),
                                                    tool_call_id: entry.tc.call_id,
                                                    tool_name: Some(entry.tc.name),
                                                    arguments_json: Some(entry.args_json_str),
                                                    verb: entry.prepared.verb,
                                                    target_label: entry.prepared.target_label,
                                                    detail: detail_out.clone(),
                                                    output_text: bounded_output,
                                                    diff_preview: diff_out,
                                                    exit_code: exit_out,
                                                    state: final_state,
                                                    operation_id: Some(effective_op_id.clone()),
                                                    artifact_ref: artifact_out,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: entry.created_at,
                                                };
                                                if let Ok(mut guard) = rt_task.state.lock() {
                                                    if let Some(m) = guard.memory.get_mut(&th_task) {
                                                        m.workspace.observe_read(&done_action);
                                                    }
                                                    if effective_op_id != entry.op_id {
                                                        let _ = guard
                                                            .store
                                                            .delete_operation(&entry.op_id);
                                                    }
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&th_task, &done_action);
                                                    let _ = guard.store.upsert_operation(
                                                        &effective_op_id,
                                                        &th_task,
                                                        &turn_task,
                                                        &entry.action_item_id,
                                                        op_state,
                                                        detail_out.as_deref(),
                                                        now_millis(),
                                                    );
                                                }
                                                rt_task.emit_event(
                                                    &th_task,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: done_action,
                                                    },
                                                );
                                            });
                                        }

                                        while join_set.join_next().await.is_some() {}

                                        if let Some((err_tc, err_args, prep_err)) =
                                            deferred_prep_err
                                        {
                                            let formatted_prep_err =
                                                format!("工具准备失败：{prep_err}");
                                            let failed_action = ConversationItem::Action {
                                                id: self.next_id("item"),
                                                turn_id: turn_id.clone(),
                                                assistant_item_id: Some(step_assistant_id.clone()),
                                                tool_call_id: err_tc.call_id,
                                                tool_name: Some(err_tc.name.clone()),
                                                arguments_json: Some(err_args),
                                                verb: "调用工具".into(),
                                                target_label: err_tc.name,
                                                detail: Some(prep_err),
                                                output_text: Some(truncate_tool_output_utf8(
                                                    &formatted_prep_err,
                                                    MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                )),
                                                diff_preview: None,
                                                exit_code: None,
                                                state: ActionState::Failed,
                                                operation_id: None,
                                                artifact_ref: None,
                                                undo_token: None,
                                                undone: false,
                                                created_at: now_millis(),
                                            };
                                            if let Ok(mut guard) = self.state.lock() {
                                                let _ = guard
                                                    .store
                                                    .upsert_item(&thread_id, &failed_action);
                                            }
                                            self.emit_event(
                                                &thread_id,
                                                RuntimeEventPayload::ItemUpserted {
                                                    item: failed_action,
                                                },
                                            );
                                        }

                                        if *cancel_rx.borrow() {
                                            self.cancel_remaining_tool_calls(
                                                &thread_id,
                                                &turn_id,
                                                &step_assistant_id,
                                                &total_tool_calls[look_idx..],
                                            );
                                            let updated_turn_opt =
                                                self.state.lock().ok().and_then(|g| {
                                                    g.store
                                                        .update_turn(
                                                            &turn_id,
                                                            TurnStatus::Cancelled,
                                                            Some("用户已停止生成"),
                                                            Some(now_millis()),
                                                        )
                                                        .ok()
                                                });
                                            if let Some(updated_turn) = updated_turn_opt {
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::TurnUpdated {
                                                        turn: updated_turn,
                                                    },
                                                );
                                            }
                                            break 'turn_loop;
                                        }

                                        tc_idx = look_idx;
                                        continue;
                                    }
                                }
                            }

                            let remaining_after_this = &total_tool_calls[tc_idx + 1..];
                            tc_idx += 1;

                            match prep_result {
                                Ok(prepared) => {
                                    let action_item_id = self.next_id("item");
                                    let op_id = self.next_id("op");
                                    let action_created_at = now_millis();
                                    let category = prepared
                                        .approval_category
                                        .clone()
                                        .unwrap_or_else(|| tc.name.clone());
                                    let ws_root = turn_workspace_root.clone();

                                    let already_approved_for_thread = self
                                        .state
                                        .lock()
                                        .ok()
                                        .map(|g| {
                                            g.thread_approvals.contains(&(
                                                thread_id.clone(),
                                                ws_root.clone(),
                                                category.clone(),
                                            ))
                                        })
                                        .unwrap_or(false);

                                    // SECURITY REDLINE: `WorkspaceAuto` / `FullAccess` MUST NEVER
                                    // auto-approve any external MCP tool call!
                                    let auto_approved_by_mode =
                                        matches!(dispatch_route, ToolDispatchRoute::HostProvider)
                                            && ws_root.is_some()
                                            && match approval_mode {
                                                ApprovalMode::WorkspaceAuto => {
                                                    self.tools.supports_workspace_auto(&req, &prepared)
                                                }
                                                ApprovalMode::FullAccess => {
                                                    self.tools.supports_full_access(&req, &prepared)
                                                }
                                                ApprovalMode::ConfirmWrites | ApprovalMode::PlanOnly => false,
                                            };

                                    let suggested_prefix =
                                        if matches!(dispatch_route, ToolDispatchRoute::HostProvider)
                                            && ws_root.is_some()
                                        {
                                            self.tools.suggest_command_prefix(&req, &prepared)
                                        } else {
                                            None
                                        };

                                    let auto_approved_by_prefix =
                                        matches!(dispatch_route, ToolDispatchRoute::HostProvider)
                                            && approval_mode != ApprovalMode::PlanOnly
                                            && ws_root.is_some()
                                            && {
                                                let allowed_list = self.allowed_prefixes_for_workspace(
                                                    ws_root.as_deref(),
                                                    thread_worktree_base_root.as_deref(),
                                                );
                                                self.tools
                                                    .matches_allowed_command_prefix(
                                                        &req,
                                                        &prepared,
                                                        &allowed_list,
                                                    )
                                                    .is_some()
                                            };

                                    if matches!(dispatch_route, ToolDispatchRoute::BuiltinAskUser) {
                                        let (q_title, questions) =
                                            match parse_ask_user_arguments(&tc.arguments) {
                                                Ok(parsed) => parsed,
                                                Err(err) => {
                                                    let failed_action = ConversationItem::Action {
                                                        id: action_item_id,
                                                        turn_id: turn_id.clone(),
                                                        assistant_item_id: Some(
                                                            step_assistant_id.clone(),
                                                        ),
                                                        tool_call_id: tc.call_id,
                                                        tool_name: Some(tc.name),
                                                        arguments_json: Some(args_json_str),
                                                        verb: "提问确认".into(),
                                                        target_label: "参数校验失败".into(),
                                                        detail: Some(err.clone()),
                                                        output_text: Some(format!(
                                                            "ask_user 参数无效：{err}"
                                                        )),
                                                        diff_preview: None,
                                                        exit_code: None,
                                                        state: ActionState::Failed,
                                                        operation_id: None,
                                                        artifact_ref: None,
                                                        undo_token: None,
                                                        undone: false,
                                                        created_at: action_created_at,
                                                    };
                                                    if let Ok(mut guard) = self.state.lock() {
                                                        let _ = guard
                                                            .store
                                                            .upsert_item(&thread_id, &failed_action);
                                                    }
                                                    self.emit_event(
                                                        &thread_id,
                                                        RuntimeEventPayload::ItemUpserted {
                                                            item: failed_action,
                                                        },
                                                    );
                                                    continue;
                                                }
                                            };

                                        let req_item_id = self.next_id("item");
                                        let request_id = self.next_id("ask");
                                        let req_created_at = action_created_at + 1;
                                        let (ask_tx, ask_rx) = oneshot::channel();

                                        let awaiting_action = ConversationItem::Action {
                                            id: action_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            assistant_item_id: Some(step_assistant_id.clone()),
                                            tool_call_id: tc.call_id.clone(),
                                            tool_name: Some(tc.name.clone()),
                                            arguments_json: Some(args_json_str.clone()),
                                            verb: prepared.verb.clone(),
                                            target_label: q_title.clone(),
                                            detail: prepared.detail.clone(),
                                            output_text: None,
                                            diff_preview: None,
                                            exit_code: None,
                                            state: ActionState::AwaitingApproval,
                                            operation_id: Some(op_id.clone()),
                                            artifact_ref: None,
                                            undo_token: None,
                                            undone: false,
                                            created_at: action_created_at,
                                        };
                                        let user_req_item = ConversationItem::UserInputRequest {
                                            id: req_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            request_id: request_id.clone(),
                                            title: q_title.clone(),
                                            questions: questions.clone(),
                                            answers: None,
                                            skipped: false,
                                            cancelled: false,
                                            created_at: req_created_at,
                                        };

                                        let pending_summary_opt = {
                                            let mut guard = match self.state.lock() {
                                                Ok(g) => g,
                                                Err(_) => break 'turn_loop,
                                            };
                                            let _ = guard
                                                .store
                                                .upsert_item(&thread_id, &awaiting_action);
                                            let _ = guard
                                                .store
                                                .upsert_item(&thread_id, &user_req_item);
                                            if let Some(active) =
                                                guard.running_turns.get_mut(&thread_id)
                                            {
                                                active.pending_user_input =
                                                    Some(PendingUserInputGate {
                                                        item_id: req_item_id.clone(),
                                                        request_id: request_id.clone(),
                                                        tx: ask_tx,
                                                    });
                                            }
                                            guard
                                                .store
                                                .get_thread_summary_ext(
                                                    &thread_id,
                                                    Some(turn_id.clone()),
                                                    true,
                                                )
                                                .ok()
                                                .flatten()
                                        };
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: awaiting_action,
                                            },
                                        );
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: user_req_item,
                                            },
                                        );
                                        if let Some(summary) = pending_summary_opt {
                                            self.emit_event(
                                                &thread_id,
                                                RuntimeEventPayload::ThreadSummaryUpdated {
                                                    summary,
                                                },
                                            );
                                        }

                                        let ask_outcome = tokio::select! {
                                            _ = wait_turn_cancelled(&mut cancel_rx) => None,
                                            res_ans = ask_rx => res_ans.ok(),
                                        };

                                        match ask_outcome {
                                            None => {
                                                let cancelled_req =
                                                    ConversationItem::UserInputRequest {
                                                        id: req_item_id,
                                                        turn_id: turn_id.clone(),
                                                        request_id,
                                                        title: q_title.clone(),
                                                        questions,
                                                        answers: None,
                                                        skipped: false,
                                                        cancelled: true,
                                                        created_at: req_created_at,
                                                    };
                                                let cancelled_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(
                                                        step_assistant_id.clone(),
                                                    ),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: q_title,
                                                    detail: Some(
                                                        "用户已停止轮次，待回答问题已取消".into(),
                                                    ),
                                                    output_text: Some("提问已取消".into()),
                                                    diff_preview: None,
                                                    exit_code: None,
                                                    state: ActionState::Cancelled,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    if let Some(active) =
                                                        guard.running_turns.get_mut(&thread_id)
                                                    {
                                                        active.pending_user_input = None;
                                                    }
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_req);
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_req,
                                                    },
                                                );
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_action,
                                                    },
                                                );
                                                self.cancel_remaining_tool_calls(
                                                    &thread_id,
                                                    &turn_id,
                                                    &step_assistant_id,
                                                    remaining_after_this,
                                                );
                                                let updated_turn_opt = self
                                                    .state
                                                    .lock()
                                                    .ok()
                                                    .and_then(|g| {
                                                        g.store
                                                            .update_turn(
                                                                &turn_id,
                                                                TurnStatus::Cancelled,
                                                                Some("用户已停止生成"),
                                                                Some(now_millis()),
                                                            )
                                                            .ok()
                                                    });
                                                if let Some(updated_turn) = updated_turn_opt {
                                                    self.emit_event(
                                                        &thread_id,
                                                        RuntimeEventPayload::TurnUpdated {
                                                            turn: updated_turn,
                                                        },
                                                    );
                                                }
                                                break 'turn_loop;
                                            }
                                            Some(user_resp) => {
                                                let (formatted_out, detail_summary) =
                                                    format_ask_user_tool_output(
                                                        &questions,
                                                        &user_resp.answers,
                                                        user_resp.skipped,
                                                    );
                                                let answered_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(
                                                        step_assistant_id.clone(),
                                                    ),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: q_title,
                                                    detail: Some(detail_summary),
                                                    output_text: Some(formatted_out),
                                                    diff_preview: None,
                                                    exit_code: Some(0),
                                                    state: ActionState::Succeeded,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &answered_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: answered_action,
                                                    },
                                                );
                                                continue;
                                            }
                                        }
                                    }

                                    if prepared.requires_approval
                                        && !already_approved_for_thread
                                        && !auto_approved_by_mode
                                        && !auto_approved_by_prefix
                                    {
                                        let approval_item_id = self.next_id("item");
                                        let approval_id = self.next_id("approval");
                                        let plan_digest = prepared
                                            .plan_digest
                                            .clone()
                                            .unwrap_or_else(|| "digest-pending".into());
                                        let approval_title_val = prepared
                                            .approval_title
                                            .clone()
                                            .unwrap_or_else(|| format!("确认执行 {}", tc.name));
                                        let approval_created_at = action_created_at + 1;
                                        let (approval_tx, approval_rx) = oneshot::channel();

                                        let awaiting_action = ConversationItem::Action {
                                            id: action_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            assistant_item_id: Some(step_assistant_id.clone()),
                                            tool_call_id: tc.call_id.clone(),
                                            tool_name: Some(tc.name.clone()),
                                            arguments_json: Some(args_json_str.clone()),
                                            verb: prepared.verb.clone(),
                                            target_label: prepared.target_label.clone(),
                                            detail: prepared.detail.clone(),
                                            output_text: None,
                                            diff_preview: prepared.diff_preview.clone(),
                                            exit_code: None,
                                            state: ActionState::AwaitingApproval,
                                            operation_id: Some(op_id.clone()),
                                            artifact_ref: None,
                                            undo_token: None,
                                            undone: false,
                                            created_at: action_created_at,
                                        };
                                        let approval_item = ConversationItem::Approval {
                                            id: approval_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            approval_id: approval_id.clone(),
                                            title: approval_title_val.clone(),
                                            scope_label: prepared.target_label.clone(),
                                            steps: prepared.approval_steps.clone(),
                                            plan_digest: plan_digest.clone(),
                                            diff_preview: prepared.diff_preview.clone(),
                                            suggested_prefix: suggested_prefix.clone(),
                                            decision: None,
                                            cancelled: false,
                                            created_at: approval_created_at,
                                        };

                                        let pending_summary_opt = {
                                            let mut guard = match self.state.lock() {
                                                Ok(g) => g,
                                                Err(_) => break 'turn_loop,
                                            };
                                            let _ = guard.store.upsert_item(&thread_id, &awaiting_action);
                                            let _ = guard.store.upsert_item(&thread_id, &approval_item);
                                            if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                                                active.pending_approval = Some(PendingApprovalGate {
                                                    approval_item_id: approval_item_id.clone(),
                                                    approval_id: approval_id.clone(),
                                                    plan_digest: plan_digest.clone(),
                                                    approval_category: category,
                                                    suggested_prefix: suggested_prefix.clone(),
                                                    workspace_root: ws_root,
                                                    worktree_base_root: thread_worktree_base_root.clone(),
                                                    tx: approval_tx,
                                                });
                                            }
                                            guard
                                                .store
                                                .get_thread_summary_ext(
                                                    &thread_id,
                                                    Some(turn_id.clone()),
                                                    true,
                                                )
                                                .ok()
                                                .flatten()
                                        };
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: awaiting_action,
                                            },
                                        );
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: approval_item,
                                            },
                                        );
                                        if let Some(summary) = pending_summary_opt {
                                            self.emit_event(
                                                &thread_id,
                                                RuntimeEventPayload::ThreadSummaryUpdated {
                                                    summary,
                                                },
                                            );
                                        }

                                        let approval_decision = tokio::select! {
                                            _ = wait_turn_cancelled(&mut cancel_rx) => None,
                                            res_choice = approval_rx => res_choice.ok(),
                                        };

                                        match approval_decision {
                                            None => {
                                                let cancelled_approval = ConversationItem::Approval {
                                                    id: approval_item_id,
                                                    turn_id: turn_id.clone(),
                                                    approval_id,
                                                    title: approval_title_val,
                                                    scope_label: prepared.target_label.clone(),
                                                    steps: prepared.approval_steps,
                                                    plan_digest,
                                                    diff_preview: prepared.diff_preview.clone(),
                                                    suggested_prefix,
                                                    decision: None,
                                                    cancelled: true,
                                                    created_at: approval_created_at,
                                                };
                                                let cancelled_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(step_assistant_id.clone()),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: prepared.target_label,
                                                    detail: Some("用户已停止轮次，待审批操作已取消".into()),
                                                    output_text: Some("操作已取消".into()),
                                                    diff_preview: prepared.diff_preview,
                                                    exit_code: None,
                                                    state: ActionState::Cancelled,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    if let Some(active) =
                                                        guard.running_turns.get_mut(&thread_id)
                                                    {
                                                        active.pending_approval = None;
                                                    }
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_approval);
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_approval,
                                                    },
                                                );
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_action,
                                                    },
                                                );

                                                self.cancel_remaining_tool_calls(
                                                    &thread_id,
                                                    &turn_id,
                                                    &step_assistant_id,
                                                    remaining_after_this,
                                                );

                                                let updated_turn_opt = self
                                                    .state
                                                    .lock()
                                                    .ok()
                                                    .and_then(|g| {
                                                        g.store
                                                            .update_turn(
                                                                &turn_id,
                                                                TurnStatus::Cancelled,
                                                                Some("用户已停止生成"),
                                                                Some(now_millis()),
                                                            )
                                                            .ok()
                                                    });
                                                if let Some(updated_turn) = updated_turn_opt {
                                                    self.emit_event(
                                                        &thread_id,
                                                        RuntimeEventPayload::TurnUpdated {
                                                            turn: updated_turn,
                                                        },
                                                    );
                                                }
                                                break 'turn_loop;
                                            }
                                            Some(ApprovalChoice::Reject) => {
                                                let rejected_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(step_assistant_id.clone()),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: prepared.target_label,
                                                    detail: Some("用户已拒绝执行该操作".into()),
                                                    output_text: Some(
                                                        "用户拒绝执行该操作。请勿重复提交该修改，直接向用户说明情况或提供替代方案。"
                                                            .into(),
                                                    ),
                                                    diff_preview: prepared.diff_preview,
                                                    exit_code: None,
                                                    state: ActionState::Cancelled,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    undo_token: None,
                                                    undone: false,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &rejected_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: rejected_action,
                                                    },
                                                );
                                                continue;
                                            }
                                            Some(
                                                ApprovalChoice::ApproveOnce
                                                | ApprovalChoice::ApproveForThread
                                                | ApprovalChoice::ApprovePrefix,
                                            ) => {}
                                        }
                                    }

                                    let running_action = ConversationItem::Action {
                                        id: action_item_id.clone(),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id.clone(),
                                        tool_name: Some(tc.name.clone()),
                                        arguments_json: Some(args_json_str.clone()),
                                        verb: prepared.verb.clone(),
                                        target_label: prepared.target_label.clone(),
                                        detail: prepared.detail.clone(),
                                        output_text: None,
                                        diff_preview: prepared.diff_preview.clone(),
                                        exit_code: None,
                                        state: ActionState::Running,
                                        operation_id: Some(op_id.clone()),
                                        artifact_ref: None,
                                        undo_token: None,
                                        undone: false,
                                        created_at: action_created_at,
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        let _ = guard.store.upsert_item(&thread_id, &running_action);
                                        let _ = guard.store.upsert_operation(
                                            &op_id,
                                            &thread_id,
                                            &turn_id,
                                            &action_item_id,
                                            OperationState::Running,
                                            None,
                                            now_millis(),
                                        );
                                    }
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::ItemUpserted {
                                            item: running_action,
                                        },
                                    );

                                    if let Ok(mut live_slot) = live_action_output.lock() {
                                        *live_slot = Some((action_item_id.clone(), String::new()));
                                    }

                                    struct ActionStreamThrottle {
                                        accumulated: String,
                                        pending_delta: String,
                                        last_emit: Option<Instant>,
                                        capped: bool,
                                        closed: bool,
                                    }
                                    let throttle = Arc::new(Mutex::new(ActionStreamThrottle {
                                        accumulated: String::new(),
                                        pending_delta: String::new(),
                                        last_emit: None,
                                        capped: false,
                                        closed: false,
                                    }));
                                    let chunk_sink: OutputChunkSink = {
                                        let rt_for_sink = Arc::clone(&self);
                                        let thread_for_sink = thread_id.clone();
                                        let turn_for_sink = turn_id.clone();
                                        let item_for_sink = action_item_id.clone();
                                        let live_slot_ref = Arc::clone(&live_action_output);
                                        let throttle_ref = Arc::clone(&throttle);
                                        Arc::new(move |chunk: &str| {
                                            if chunk.is_empty() {
                                                return;
                                            }
                                            let emit_payload = {
                                                let Ok(mut st) = throttle_ref.lock() else {
                                                    return;
                                                };
                                                if st.closed || st.capped {
                                                    return;
                                                }
                                                let appended = append_bounded_utf8_in_place(
                                                    &mut st.accumulated,
                                                    chunk,
                                                    MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                );
                                                if !appended.is_empty() {
                                                    st.pending_delta.push_str(appended);
                                                }
                                                if appended.len() < chunk.len() {
                                                    st.capped = true;
                                                    let marker = "\n...[工具输出已截断]";
                                                    st.accumulated.push_str(marker);
                                                    st.pending_delta.push_str(marker);
                                                }
                                                if let Ok(mut live_slot) = live_slot_ref.lock() {
                                                    *live_slot = Some((
                                                        item_for_sink.clone(),
                                                        st.accumulated.clone(),
                                                    ));
                                                }
                                                let should_emit = st.last_emit.is_none()
                                                    || st.capped
                                                    || st.pending_delta.len()
                                                        >= ACTION_DELTA_THROTTLE_BYTES
                                                    || st.last_emit.is_some_and(|t| {
                                                        t.elapsed()
                                                            >= Duration::from_millis(
                                                                ACTION_DELTA_THROTTLE_MS,
                                                            )
                                                    });
                                                if should_emit && !st.pending_delta.is_empty() {
                                                    let delta = std::mem::take(&mut st.pending_delta);
                                                    let output_text = st.accumulated.clone();
                                                    st.last_emit = Some(Instant::now());
                                                    Some((delta, output_text))
                                                } else {
                                                    None
                                                }
                                            };
                                            if let Some((delta, output_text)) = emit_payload {
                                                rt_for_sink.emit_event(
                                                    &thread_for_sink,
                                                    RuntimeEventPayload::ActionOutputDelta {
                                                        turn_id: turn_for_sink.clone(),
                                                        item_id: item_for_sink.clone(),
                                                        delta,
                                                        output_text,
                                                    },
                                                );
                                            }
                                        })
                                    };

                                    let pre_cmd_digest = if matches!(
                                        dispatch_route,
                                        ToolDispatchRoute::HostProvider
                                    ) && tc.name == "command_run"
                                    {
                                        self.tools.capture_workspace_dirty_digest(
                                            turn_workspace_root.as_deref(),
                                        )
                                    } else {
                                        None
                                    };

                                    let permit = ExecutionPermit::mint(&turn_id, &tc.call_id);
                                    let exec_res = match dispatch_route {
                                        ToolDispatchRoute::BuiltinSkillRead => {
                                            let latest_disabled: HashSet<String> = self
                                                .extensions
                                                .lock()
                                                .ok()
                                                .map(|mut ext| {
                                                    ext.sync_from_disk_graceful();
                                                    ext.data
                                                        .disabled_skill_ids
                                                        .iter()
                                                        .cloned()
                                                        .collect()
                                                })
                                                .unwrap_or_default();
                                            let live_skills: Vec<SkillEntry> = round_skills
                                                .iter()
                                                .map(|s| {
                                                    let mut copy = s.clone();
                                                    copy.enabled = !latest_disabled.contains(&s.id);
                                                    copy
                                                })
                                                .collect();
                                            execute_builtin_skill_read(&live_skills, &req)
                                        }
                                        ToolDispatchRoute::BuiltinToolOutputRead => {
                                            execute_builtin_tool_output_read(
                                                self.spills.as_ref(),
                                                &req,
                                            )
                                        }
                                        ToolDispatchRoute::BuiltinMcpSearch => search_mcp_tools(&round_mcp_map, &req.arguments),
                                        ToolDispatchRoute::BuiltinTodoWrite => {
                                            self.execute_builtin_todo_write(&thread_id, &req)
                                        }
                                        ToolDispatchRoute::BuiltinSubagent => {
                                            self.execute_builtin_subagent(
                                                &provider,
                                                &model_id,
                                                &segment_id,
                                                reasoning_effort,
                                                turn_workspace_root.as_deref(),
                                                &round_skills,
                                                &round_mcp_map,
                                                &req,
                                                &mut cancel_rx,
                                                Some(Arc::clone(&chunk_sink)),
                                            )
                                            .await
                                        }
                                        ToolDispatchRoute::BuiltinAskUser => {
                                            Err("ask_user 已由前置交互门禁处理".into())
                                        }
                                        ToolDispatchRoute::BuiltinWebFetch => {
                                            let allow_lb = self
                                                .allow_loopback_web_fetch_for_tests
                                                .load(Ordering::Acquire);
                                            let ws_for_domain = turn_workspace_root.clone();
                                            let th_for_domain = thread_id.clone();
                                            execute_builtin_web_fetch(
                                                &req,
                                                allow_lb,
                                                |domain| {
                                                    self.state
                                                        .lock()
                                                        .ok()
                                                        .is_some_and(|g| {
                                                            g.thread_approvals.contains(&(
                                                                th_for_domain.clone(),
                                                                ws_for_domain.clone(),
                                                                format!("web_fetch:{domain}"),
                                                            ))
                                                        })
                                                },
                                                &mut cancel_rx,
                                            )
                                            .await
                                        }
                                        ToolDispatchRoute::ExternalMcp {
                                            ref server,
                                            ref tool,
                                        } => {
                                            // SECURITY REDLINE: Always re-verify the live MCP Server config
                                            // right before execution (after approval wait / session-grant lookup)
                                            // so disabled, deleted, or modified servers NEVER execute or respawn.
                                            self.execute_external_mcp_call(server, tool, &req.arguments, &mut cancel_rx).await
                                        }
                                        ToolDispatchRoute::HostProvider => {
                                            self.tools
                                                .execute_streaming(
                                                    &req,
                                                    permit,
                                                    &mut cancel_rx,
                                                    Some(chunk_sink),
                                                )
                                                .await
                                        }
                                    };

                                    if matches!(tc.name.as_str(), "command_bg_start" | "command_bg_stop") {
                                        let handle = exec_res.as_ref().ok()
                                            .filter(|out| out.state == OperationState::Succeeded)
                                            .and_then(|out| serde_json::from_str::<serde_json::Value>(&out.output_text).ok())
                                            .and_then(|payload| payload["handleId"].as_str().map(str::to_owned));
                                        if let Some(handle) = handle {
                                            if tc.name == "command_bg_start" {
                                                turn_bg_handles.push(handle);
                                            } else {
                                                turn_bg_handles.retain(|id| id != &handle);
                                            }
                                        }
                                    }
                                    action_seq += 1;
                                    if matches!(tc.name.as_str(), "command_run" | "sukit_check")
                                        && exec_res.as_ref().map_or(true, |out| {
                                            matches!(
                                                out.state,
                                                OperationState::Succeeded | OperationState::Failed
                                            )
                                        })
                                    {
                                        let passed = exec_res
                                            .as_ref()
                                            .is_ok_and(|out| verification_passed(&tc.name, out.exit_code, &out.output_text));
                                        let target: String = prepared.target_label.chars().take(80).collect();
                                        last_verify = Some((action_seq, passed, format!("{} {target}", tc.name)));
                                    }
                                    // Mark throttle closed BEFORE clearing live_action_output so late chunks
                                    // from a timed-out/exiting child can never pollute terminal Action state.
                                    let final_flush = if let Ok(mut st) = throttle.lock() {
                                        st.closed = true;
                                        if !st.pending_delta.is_empty() {
                                            let delta = std::mem::take(&mut st.pending_delta);
                                            let output_text = st.accumulated.clone();
                                            Some((delta, output_text))
                                        } else {
                                            None
                                        }
                                    } else {
                                        None
                                    };
                                    if let Some((delta, output_text)) = final_flush {
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ActionOutputDelta {
                                                turn_id: turn_id.clone(),
                                                item_id: action_item_id.clone(),
                                                delta,
                                                output_text,
                                            },
                                        );
                                    }
                                    if let Ok(mut live_slot) = live_action_output.lock() {
                                        *live_slot = None;
                                    }

                                    let turn_was_cancelled = *cancel_rx.borrow();
                                    let (
                                        effective_op_id,
                                        final_state,
                                        op_state,
                                        mut bounded_output,
                                        detail_out,
                                        diff_out,
                                        exit_out,
                                        artifact_out,
                                        undo_token_out,
                                    ) = match exec_res {
                                        Ok(out) => {
                                            let had_host_op = out
                                                .operation_id
                                                .as_deref()
                                                .is_some_and(|s| !s.trim().is_empty());
                                            let chosen_op_id = out
                                                .operation_id
                                                .as_deref()
                                                .map(str::trim)
                                                .filter(|s| !s.is_empty())
                                                .map(str::to_string)
                                                .unwrap_or_else(|| op_id.clone());
                                            if turn_was_cancelled
                                                && had_host_op
                                                && out.state != OperationState::Cancelled
                                            {
                                                let _ = self.tools.cancel(&chosen_op_id).await;
                                            }
                                            let a_state = if turn_was_cancelled
                                                || out.state == OperationState::Cancelled
                                            {
                                                ActionState::Cancelled
                                            } else {
                                                match out.state {
                                                    OperationState::Queued => ActionState::Queued,
                                                    OperationState::Running => ActionState::Running,
                                                    OperationState::Succeeded => {
                                                        ActionState::Succeeded
                                                    }
                                                    OperationState::Failed => ActionState::Failed,
                                                    OperationState::Cancelled => {
                                                        ActionState::Cancelled
                                                    }
                                                    OperationState::Unknown => ActionState::Unknown,
                                                }
                                            };
                                            let effective_op_state = if turn_was_cancelled {
                                                OperationState::Cancelled
                                            } else {
                                                out.state
                                            };
                                            let (spilled_text, spill_ref) = self
                                                .spills
                                                .persist_if_oversized(
                                                    &turn_id,
                                                    &tc.call_id,
                                                    &out.output_text,
                                                );
                                            let clipped_out = truncate_tool_output_utf8(
                                                &spilled_text,
                                                MAX_ACTION_OUTPUT_TEXT_BYTES,
                                            );
                                            let d_out = out.detail.or_else(|| {
                                                let preview: String =
                                                    clipped_out.chars().take(160).collect();
                                                (!preview.trim().is_empty()).then_some(preview)
                                            });
                                            let undo_tok = if a_state == ActionState::Succeeded {
                                                self.tools
                                                    .take_edit_undo_token(&turn_id, &tc.call_id)
                                            } else {
                                                let _ = self
                                                    .tools
                                                    .take_edit_undo_token(&turn_id, &tc.call_id);
                                                None
                                            };
                                            (
                                                chosen_op_id,
                                                a_state,
                                                effective_op_state,
                                                Some(clipped_out),
                                                d_out,
                                                out.diff_preview.or(prepared.diff_preview),
                                                out.exit_code,
                                                out.artifact_ref.or(spill_ref),
                                                undo_tok,
                                            )
                                        }
                                        Err(err) => {
                                            let _ = self
                                                .tools
                                                .take_edit_undo_token(&turn_id, &tc.call_id);
                                            if turn_was_cancelled {
                                                (
                                                    op_id.clone(),
                                                    ActionState::Cancelled,
                                                    OperationState::Cancelled,
                                                    Some("用户已停止，执行已中断".into()),
                                                    Some("用户已停止，执行已中断".into()),
                                                    prepared.diff_preview,
                                                    None,
                                                    None,
                                                    None,
                                                )
                                            } else {
                                                let formatted_err = format!("工具执行失败：{err}");
                                                (
                                                    op_id.clone(),
                                                    ActionState::Failed,
                                                    OperationState::Failed,
                                                    Some(truncate_tool_output_utf8(
                                                        &formatted_err,
                                                        MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                    )),
                                                    Some(err),
                                                    prepared.diff_preview,
                                                    None,
                                                    None,
                                                    None,
                                                )
                                            }
                                        }
                                    };

                                    let recorded_edits = if final_state == ActionState::Succeeded {
                                        self.tools.take_edit_ledger_entries(&turn_id, &tc.call_id)
                                    } else {
                                        let _ = self
                                            .tools
                                            .take_edit_ledger_entries(&turn_id, &tc.call_id);
                                        Vec::new()
                                    };
                                    if final_state == ActionState::Succeeded {
                                        if let (Some(rules), Some(output)) = (&scoped_rules, &mut bounded_output) {
                                            rules.append(&req.name, &req.arguments, &recorded_edits, output);
                                        }
                                    }
                                    let is_file_write = matches!(tc.name.as_str(), "file_edit" | "apply_patch");
                                    for rec in &recorded_edits {
                                        if is_file_write {
                                            turn_dirty_files.insert(
                                                rec.file_path.clone(),
                                                (
                                                    rec.existed_after.then(|| rec.new_sha256.clone()),
                                                    action_seq,
                                                ),
                                            );
                                        }
                                        if rec.existed_before {
                                            let _ = self.edit_blobs.put_bytes(&rec.old_bytes);
                                        }
                                        if rec.existed_after {
                                            let _ = self.edit_blobs.put_bytes(&rec.new_bytes);
                                        }
                                    }

                                    let mut shell_dirty_rows: Vec<FileChangeRow> = Vec::new();
                                    if let Some(ref pre_map) = pre_cmd_digest {
                                        if let Some(post_map) = self
                                            .tools
                                            .capture_workspace_dirty_digest(
                                                turn_workspace_root.as_deref(),
                                            )
                                        {
                                            let mut candidate_paths: BTreeMap<&String, ()> =
                                                BTreeMap::new();
                                            for k in pre_map.keys() {
                                                candidate_paths.insert(k, ());
                                            }
                                            for k in post_map.keys() {
                                                candidate_paths.insert(k, ());
                                            }
                                            for path_key in candidate_paths.keys() {
                                                let before_entry = pre_map.get(*path_key);
                                                let after_entry = post_map.get(*path_key);
                                                if before_entry != after_entry {
                                                    let existed_before = before_entry
                                                        .and_then(|d| d.sha256.as_ref())
                                                        .is_some();
                                                    let existed_after = after_entry
                                                        .and_then(|d| d.sha256.as_ref())
                                                        .is_some();
                                                    let old_sha = before_entry
                                                        .and_then(|d| d.sha256.clone())
                                                        .unwrap_or_else(|| EMPTY_SHA256.to_string());
                                                    let new_sha = after_entry
                                                        .and_then(|d| d.sha256.clone())
                                                        .unwrap_or_else(|| EMPTY_SHA256.to_string());
                                                    shell_dirty_rows.push(FileChangeRow {
                                                        id: self.next_id("fchg"),
                                                        thread_id: thread_id.clone(),
                                                        turn_id: turn_id.clone(),
                                                        action_item_id: action_item_id.clone(),
                                                        undo_token: None,
                                                        file_path: (*path_key).clone(),
                                                        existed_before,
                                                        existed_after,
                                                        old_sha256: old_sha,
                                                        new_sha256: new_sha,
                                                        source: FileChangeSource::ShellDetected,
                                                        undone: false,
                                                        created_at: now_millis(),
                                                    });
                                                }
                                            }
                                        }
                                    }

                                    let detail_with_shell_note = if !shell_dirty_rows.is_empty() {
                                        let note = format!(
                                            "检测到命令改动 {} 个工作区文件",
                                            shell_dirty_rows.len()
                                        );
                                        Some(match detail_out {
                                            Some(prev) if !prev.trim().is_empty() => {
                                                format!("{prev} · {note}")
                                            }
                                            _ => note,
                                        })
                                    } else {
                                        detail_out
                                    };

                                    let done_action = ConversationItem::Action {
                                        id: action_item_id.clone(),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id,
                                        tool_name: Some(tc.name),
                                        arguments_json: Some(args_json_str),
                                        verb: prepared.verb,
                                        target_label: prepared.target_label,
                                        detail: detail_with_shell_note.clone(),
                                        output_text: bounded_output,
                                        diff_preview: diff_out,
                                        exit_code: exit_out,
                                        state: final_state,
                                        operation_id: Some(effective_op_id.clone()),
                                        artifact_ref: artifact_out,
                                        undo_token: undo_token_out.clone(),
                                        undone: false,
                                        created_at: action_created_at,
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        if effective_op_id != op_id {
                                            let _ = guard.store.delete_operation(&op_id);
                                        }
                                        let _ = guard.store.upsert_item(&thread_id, &done_action);
                                        if let Some(m) = guard.memory.get_mut(&thread_id) {
                                            m.workspace.observe_read(&done_action);
                                            if is_file_write {
                                                for rec in &recorded_edits {
                                                    m.workspace.observe(
                                                        &rec.file_path,
                                                        rec.existed_after.then(|| rec.new_sha256.clone()),
                                                    );
                                                }
                                            }
                                        }
                                        for rec in recorded_edits {
                                            let _ = guard.store.insert_file_change(&FileChangeRow {
                                                id: self.next_id("fchg"),
                                                thread_id: thread_id.clone(),
                                                turn_id: turn_id.clone(),
                                                action_item_id: action_item_id.clone(),
                                                undo_token: undo_token_out
                                                    .clone()
                                                    .or(Some(rec.undo_token)),
                                                file_path: rec.file_path,
                                                existed_before: rec.existed_before,
                                                existed_after: rec.existed_after,
                                                old_sha256: rec.old_sha256,
                                                new_sha256: rec.new_sha256,
                                                source: FileChangeSource::FileEdit,
                                                undone: false,
                                                created_at: action_created_at,
                                            });
                                        }
                                        for srow in &shell_dirty_rows {
                                            let _ = guard.store.insert_file_change(srow);
                                        }
                                        let _ = guard.store.upsert_operation(
                                            &effective_op_id,
                                            &thread_id,
                                            &turn_id,
                                            &action_item_id,
                                            op_state,
                                            detail_with_shell_note.as_deref(),
                                            now_millis(),
                                        );
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted { item: done_action },
                                        );
                                    } else {
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted { item: done_action },
                                        );
                                    }

                                    if turn_was_cancelled || final_state == ActionState::Cancelled {
                                        if turn_was_cancelled {
                                            self.cancel_remaining_tool_calls(
                                                &thread_id,
                                                &turn_id,
                                                &step_assistant_id,
                                                remaining_after_this,
                                            );
                                            let updated_turn_opt = self
                                                .state
                                                .lock()
                                                .ok()
                                                .and_then(|g| {
                                                    g.store
                                                        .update_turn(
                                                            &turn_id,
                                                            TurnStatus::Cancelled,
                                                            Some("用户已停止生成"),
                                                            Some(now_millis()),
                                                        )
                                                        .ok()
                                                });
                                            if let Some(updated_turn) = updated_turn_opt {
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::TurnUpdated {
                                                        turn: updated_turn,
                                                    },
                                                );
                                            }
                                            break 'turn_loop;
                                        }
                                    }
                                }
                                Err(prep_err) => {
                                    let formatted_prep_err = format!("工具准备失败：{prep_err}");
                                    let failed_action = ConversationItem::Action {
                                        id: self.next_id("item"),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id,
                                        tool_name: Some(tc.name.clone()),
                                        arguments_json: Some(args_json_str),
                                        verb: "调用工具".into(),
                                        target_label: tc.name,
                                        detail: Some(prep_err),
                                        output_text: Some(truncate_tool_output_utf8(
                                            &formatted_prep_err,
                                            MAX_ACTION_OUTPUT_TEXT_BYTES,
                                        )),
                                        diff_preview: None,
                                        exit_code: None,
                                        state: ActionState::Failed,
                                        operation_id: None,
                                        artifact_ref: None,
                                        undo_token: None,
                                        undone: false,
                                        created_at: now_millis(),
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        let _ = guard.store.upsert_item(&thread_id, &failed_action);
                                    }
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::ItemUpserted {
                                            item: failed_action,
                                        },
                                    );
                                }
                            }
                        }

                        if round + 1 < max_tool_rounds && !*cancel_rx.borrow() {
                            let _ = self.consume_pending_steers_for_turn(
                                &thread_id,
                                &turn_id,
                                turn_workspace_root.as_deref(),
                                &segment_id,
                            );
                        }

                        if round + 1 == max_tool_rounds {
                            let pause_reason = format!(
                                "已达到单轮工具调用上限（{max_tool_rounds} 步），已暂停自动执行"
                            );
                            let budget_notice = ConversationItem::SystemNotice {
                                id: self.next_id("item"),
                                turn_id: Some(turn_id.clone()),
                                tone: NoticeTone::Warning,
                                text: format!(
                                    "已达到单轮工具调用安全上限（{max_tool_rounds} 步），任务已自动暂停。请核对当前进展，可点击「继续执行」让助手接着完成剩余步骤。"
                                ),
                                created_at: now_millis(),
                            };
                            let mut updated_turn_opt = None;
                            if let Ok(mut guard) = self.state.lock() {
                                let _ = guard.store.upsert_item(&thread_id, &budget_notice);
                                updated_turn_opt = guard
                                    .store
                                    .update_turn(
                                        &turn_id,
                                        TurnStatus::Interrupted,
                                        Some(&pause_reason),
                                        Some(now_millis()),
                                    )
                                    .ok();
                            }
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::ItemUpserted {
                                    item: budget_notice,
                                },
                            );
                            if let Some(updated_turn) = updated_turn_opt {
                                self.emit_event(
                                    &thread_id,
                                    RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                                );
                            }
                            break 'turn_loop;
                        }
                    }
                    StreamTermination::Cancelled => {
                        let partial_reasoning =
                            (!res.reasoning_text.trim().is_empty()).then_some(res.reasoning_text);
                        let cancelled_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id,
                            turn_id: turn_id.clone(),
                            text: res.full_text,
                            reasoning_text: partial_reasoning,
                            provider_id: provider.id,
                            model_id,
                            streaming: false,
                            interrupted: true,
                            usage: res.usage.map(|u| u.stats),
                            created_at: assistant_created_at,
                        };
                        let mut updated_turn_opt = None;
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &cancelled_assistant);
                            updated_turn_opt = guard
                                .store
                                .update_turn(
                                    &turn_id,
                                    TurnStatus::Cancelled,
                                    Some("用户已停止生成"),
                                    Some(now_millis()),
                                )
                                .ok();
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: cancelled_assistant,
                            },
                        );
                        if let Some(updated_turn) = updated_turn_opt {
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                            );
                        }
                        break 'turn_loop;
                    }
                    termination @ (StreamTermination::OutputLimit | StreamTermination::Interrupted(_)) => {
                        if termination == StreamTermination::OutputLimit
                            && !retried_output_limit && round + 1 < max_tool_rounds && !*cancel_rx.borrow()
                        {
                            // Replace the streaming placeholder in both history and the live transcript.
                            let notice = ConversationItem::SystemNotice {
                                id: step_assistant_id,
                                turn_id: Some(turn_id.clone()),
                                tone: NoticeTone::Warning,
                                text: format!("{}上一步达到输出长度上限，请拆小补丁或分段输出后重试。", context::LENGTH_REMINDER),
                                created_at: assistant_created_at,
                            };
                            if let Ok(mut guard) = self.state.lock() {
                                if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                                    active.assistant_item_id = None;
                                    if let Ok(mut text) = active.live_text.lock() {
                                        text.clear();
                                    }
                                    if let Ok(mut reasoning) = active.live_reasoning.lock() {
                                        reasoning.clear();
                                    }
                                }
                                let _ = guard.store.upsert_item(&thread_id, &notice);
                            }
                            self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                            retried_output_limit = true;
                            continue 'turn_loop;
                        }
                        let reason = match termination {
                            StreamTermination::Interrupted(reason) => reason,
                            _ => "上一步达到输出长度上限".into(),
                        };
                        let partial_reasoning =
                            (!res.reasoning_text.trim().is_empty()).then_some(res.reasoning_text);
                        let interrupted_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id,
                            turn_id: turn_id.clone(),
                            text: res.full_text,
                            reasoning_text: partial_reasoning,
                            provider_id: provider.id.clone(),
                            model_id: model_id.clone(),
                            streaming: false,
                            interrupted: true,
                            usage: res.usage.map(|u| u.stats),
                            created_at: assistant_created_at,
                        };
                        let notice = ConversationItem::SystemNotice {
                            id: self.next_id("item"),
                            turn_id: Some(turn_id.clone()),
                            tone: NoticeTone::Warning,
                            text: reason.clone(),
                            created_at: now_millis(),
                        };
                        let mut updated_turn_opt = None;
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &interrupted_assistant);
                            let _ = guard.store.upsert_item(&thread_id, &notice);
                            updated_turn_opt = guard
                                .store
                                .update_turn(
                                    &turn_id,
                                    TurnStatus::Interrupted,
                                    Some(&reason),
                                    Some(now_millis()),
                                )
                                .ok();
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: interrupted_assistant,
                            },
                        );
                        self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                        if let Some(updated_turn) = updated_turn_opt {
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                            );
                        }
                        break 'turn_loop;
                    }
                },
                Err(err_msg) => {
                    let partial = live_text
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_default();
                    let partial_reasoning = live_reasoning
                        .lock()
                        .ok()
                        .map(|g| g.clone())
                        .filter(|s| !s.trim().is_empty());
                    let failed_assistant = ConversationItem::AssistantMessage {
                        id: step_assistant_id,
                        turn_id: turn_id.clone(),
                        text: partial,
                        reasoning_text: partial_reasoning,
                        provider_id: provider.id,
                        model_id,
                        streaming: false,
                        interrupted: true,
                        usage: None,
                        created_at: assistant_created_at,
                    };
                    let notice = ConversationItem::SystemNotice {
                        id: self.next_id("item"),
                        turn_id: Some(turn_id.clone()),
                        tone: NoticeTone::Danger,
                        text: err_msg.clone(),
                        created_at: now_millis(),
                    };
                    let mut updated_turn_opt = None;
                    if let Ok(mut guard) = self.state.lock() {
                        let _ = guard.store.upsert_item(&thread_id, &failed_assistant);
                        let _ = guard.store.upsert_item(&thread_id, &notice);
                        updated_turn_opt = guard
                            .store
                            .update_turn(
                                &turn_id,
                                TurnStatus::Failed,
                                Some(&err_msg),
                                Some(now_millis()),
                            )
                            .ok();
                    }
                    self.emit_event(
                        &thread_id,
                        RuntimeEventPayload::ItemUpserted {
                            item: failed_assistant,
                        },
                    );
                    self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                    if let Some(updated_turn) = updated_turn_opt {
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                        );
                    }
                    break 'turn_loop;
                }
            }
        }

        // Atomic teardown inside single lock: remove running turn, consume pending_model_switch,
        // and pop at most one FIFO `FollowUp` item if this turn completed cleanly.
        let (post_switch_item, final_summary, next_followup_opt, remaining_queue_opt) = {
            let mut post_switch_item = None;
            let mut final_summary = None;
            let mut next_followup_opt = None;
            let mut remaining_queue_opt = None;
            if let Ok(mut guard) = self.state.lock() {
                guard.running_turns.remove(&thread_id);
                // Convert any unclaimed `Steer` items that arrived right at turn completion into `FollowUp`
                // if the turn did not complete normally; if it DID complete cleanly, pop next follow-up!
                let turn_completed_cleanly = !*cancel_rx.borrow()
                    && guard
                        .store
                        .load_snapshot(&thread_id, 0)
                        .ok()
                        .flatten()
                        .and_then(|s| s.turns.into_iter().find(|t| t.id == turn_id))
                        .is_some_and(|t| t.status == TurnStatus::Completed);

                if let Ok(late_steers) = guard.store.pop_steer_prompts(&thread_id) {
                    for mut late in late_steers {
                        late.mode = InboxDeliveryMode::FollowUp;
                        let _ = guard.store.enqueue_prompt_item(&late);
                    }
                }

                if let Ok(Some(row)) = guard.store.get_thread_row(&thread_id) {
                    if let Some(pending) = row.pending_model_switch {
                        if let Ok(providers) = guard.store.list_providers(self.secrets.as_ref()) {
                            let from_label = format_model_label(
                                &providers,
                                &row.active_provider_id,
                                &row.active_model_id,
                            );
                            let to_label = format_model_label(
                                &providers,
                                &pending.provider_id,
                                &pending.model_id,
                            );
                            let next_seg = self.next_id("seg");
                            let _ = guard.store.update_thread_model_state(
                                &thread_id,
                                &pending.provider_id,
                                &pending.model_id,
                                &next_seg,
                                None,
                                row.has_local_history,
                                now_millis(),
                            );
                            let sw = ConversationItem::ModelSwitch {
                                id: self.next_id("item"),
                                turn_id: None,
                                from_label,
                                to_label,
                                note: "上一轮已完成，预约切换的模型现已生效".into(),
                                created_at: now_millis(),
                            };
                            let _ = guard.store.upsert_item(&thread_id, &sw);
                            post_switch_item = Some(sw);
                        }
                    }
                }

                if turn_completed_cleanly {
                    if let Ok(Some(popped_fu)) = guard.store.pop_next_followup_prompt(&thread_id) {
                        next_followup_opt = Some(popped_fu);
                        remaining_queue_opt =
                            Some(guard.store.list_queued_prompts(&thread_id).unwrap_or_default());
                    }
                }
                final_summary = guard.store.get_thread_summary(&thread_id, None).ok().flatten();
            }
            (
                post_switch_item,
                final_summary,
                next_followup_opt,
                remaining_queue_opt,
            )
        };

        if let Some(sw) = post_switch_item {
            self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
        }
        if let Some(mut rem_q) = remaining_queue_opt {
            for q in &mut rem_q {
                for att in &mut q.attachments {
                    if att.preview_data_url.is_none() {
                        att.preview_data_url =
                            self.attachments.load_data_url(&att.id, &att.mime_type);
                    }
                }
            }
            self.emit_event(
                &thread_id,
                RuntimeEventPayload::QueueUpdated {
                    thread_id: thread_id.clone(),
                    queued_prompts: rem_q,
                },
            );
        }
        if let Some(summary) = final_summary {
            self.emit_event(
                &thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
        }

        // Wake any waiter waiting on THIS completed turn BEFORE auto-dispatching next follow-up!
        self.turn_done_notify.notify_waiters();

        if let Some(fu) = next_followup_opt {
            let _ = self.start_turn_with_saved_attachments(
                fu.thread_id,
                fu.client_command_id,
                fu.text,
                None,
                None,
                None,
                fu.referenced_files,
                fu.pinned_skills,
                fu.attachments,
                fu.text_attachments,
            );
        }
    }

    fn cancel_remaining_tool_calls(
        &self,
        thread_id: &str,
        turn_id: &str,
        step_assistant_id: &str,
        remaining: &[CompletedToolCall],
    ) {
        if remaining.is_empty() {
            return;
        }
        let mut emitted = Vec::with_capacity(remaining.len());
        for rem in remaining {
            let rem_args_json =
                serde_json::to_string(&rem.arguments).unwrap_or_else(|_| "{}".to_string());
            let cancelled_sibling = ConversationItem::Action {
                id: self.next_id("item"),
                turn_id: turn_id.to_string(),
                assistant_item_id: Some(step_assistant_id.to_string()),
                tool_call_id: rem.call_id.clone(),
                tool_name: Some(rem.name.clone()),
                arguments_json: Some(rem_args_json),
                verb: "调用工具".into(),
                target_label: rem.name.clone(),
                detail: Some("前序操作已取消，未执行后续工具调用".into()),
                output_text: Some("操作已随轮次取消".into()),
                diff_preview: None,
                exit_code: None,
                state: ActionState::Cancelled,
                operation_id: None,
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: now_millis(),
            };
            if let Ok(mut guard) = self.state.lock() {
                let _ = guard.store.upsert_item(thread_id, &cancelled_sibling);
            }
            emitted.push(cancelled_sibling);
        }
        for item in emitted {
            self.emit_event(thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
    }

    // -----------------------------------------------------------------------
    // Battle 3: Skills, System Prompt Presets, and External MCP Client APIs
    // -----------------------------------------------------------------------

    fn current_workspace_path(&self) -> Option<PathBuf> {
        self.tools
            .workspace_info()
            .root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    }

    fn scan_skills_bundle(&self, disabled_skill_ids: &[String]) -> ScannedSkillsBundle {
        let ws_path = self.current_workspace_path();
        scan_skills_and_rules(ws_path.as_deref(), &self.global_skill_roots, disabled_skill_ids)
    }

    fn scan_skills_bundle_for(
        &self,
        workspace_root_override: Option<&str>,
        disabled_skill_ids: &[String],
    ) -> ScannedSkillsBundle {
        let ws_path = match workspace_root_override.map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => Some(PathBuf::from(explicit)),
            None => self.current_workspace_path(),
        };
        scan_skills_and_rules(
            ws_path.as_deref(),
            &self.global_skill_roots,
            disabled_skill_ids,
        )
    }

    fn skills_overview(&self, ws: Option<&Path>, disabled_ids: &[String]) -> SkillsOverview {
        let mut overview = scan_skills_and_rules(ws, &self.global_skill_roots, disabled_ids).overview;
        overview.commands = skills::list_commands(ws, &self.global_skill_roots);
        overview
    }

    pub fn list_skills(&self) -> Result<SkillsOverview, String> {
        self.list_skills_in_scope(None)
    }

    pub fn list_skills_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<SkillsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let disabled_ids = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            ext.data.disabled_skill_ids.clone()
        };
        Ok(self.skills_overview(root.as_deref().map(Path::new), &disabled_ids))
    }

    /// Clears all session-scoped MCP approvals (`mcp:<server_id>:*`) across active threads.
    /// LOCK ORDER INVARIANT: MUST ONLY be called AFTER `self.extensions` lock has been released.
    fn clear_mcp_thread_approvals(&self, server_id: &str) {
        let prefix = format!("mcp:{server_id}:");
        if let Ok(mut guard) = self.state.lock() {
            guard
                .thread_approvals
                .retain(|(_, _, cat)| !cat.starts_with(&prefix));
        }
    }

    pub fn set_skill_enabled(&self, skill_id: &str, enabled: bool) -> Result<SkillsOverview, String> {
        self.set_skill_enabled_in_scope(skill_id, enabled, None)
    }

    pub fn set_skill_enabled_in_scope(
        &self,
        skill_id: &str,
        enabled: bool,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<SkillsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let clean_id = skill_id.trim();
        if clean_id.is_empty() {
            return Err("Skill 标识不能为空".into());
        }
        let disabled_ids = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                if enabled {
                    data.disabled_skill_ids.retain(|id| id != clean_id);
                } else if !data.disabled_skill_ids.iter().any(|id| id == clean_id) {
                    data.disabled_skill_ids.push(clean_id.to_string());
                }
                Ok(data.disabled_skill_ids.clone())
            })?
        };
        Ok(self.skills_overview(root.as_deref().map(Path::new), &disabled_ids))
    }

    pub fn list_prompts(&self) -> Result<PromptsOverview, String> {
        self.list_prompts_in_scope(None)
    }

    pub fn list_prompts_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<PromptsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            let presets = merged_prompt_presets(&ext.data.prompt_presets);
            let active = resolve_active_prompt_preset(&ext.data).map(|p| p.id);
            (presets, active, ext.data.disabled_skill_ids.clone())
        };
        let bundle = scan_skills_and_rules(root.as_deref().map(Path::new), &self.global_skill_roots, &disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn save_prompt_preset(&self, input: SavePromptPresetInput) -> Result<PromptsOverview, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("系统提示词预设名称不能为空".into());
        }
        if name.chars().count() > 80 {
            return Err("系统提示词预设名称不能超过 80 个字符".into());
        }
        let content = input.content.trim();
        if content.is_empty() {
            return Err("系统提示词正文内容不能为空".into());
        }
        if content.chars().count() > MAX_PROMPT_PRESET_CHARS {
            return Err(format!(
                "系统提示词正文超出上限（最多 {MAX_PROMPT_PRESET_CHARS} 个字符）"
            ));
        }
        let description: String = input.description.trim().chars().take(200).collect();

        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(existing_id) => {
                        if is_builtin_preset_id(existing_id) {
                            return Err("内置系统提示词预设为只读，请另建自定义预设".into());
                        }
                        existing_id.to_string()
                    }
                    None => self.next_id("prompt"),
                };

                let record = PromptPreset {
                    id: id.clone(),
                    name: name.to_string(),
                    description: description.clone(),
                    content: content.to_string(),
                    is_builtin: false,
                };
                if let Some(slot) = data.prompt_presets.iter_mut().find(|p| p.id == id) {
                    *slot = record;
                } else {
                    data.prompt_presets.push(record);
                }

                let presets = merged_prompt_presets(&data.prompt_presets);
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((presets, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn delete_prompt_preset(&self, preset_id: &str) -> Result<PromptsOverview, String> {
        let clean_id = preset_id.trim();
        if clean_id.is_empty() {
            return Err("预设标识不能为空".into());
        }
        if is_builtin_preset_id(clean_id) {
            return Err("内置系统提示词预设不允许删除".into());
        }
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let before_len = data.prompt_presets.len();
                data.prompt_presets.retain(|p| p.id != clean_id);
                if data.prompt_presets.len() == before_len {
                    return Err(format!("未找到指定的自定义提示词预设：{clean_id}"));
                }
                if data.active_prompt_preset_id.as_deref() == Some(clean_id) {
                    data.active_prompt_preset_id = None;
                }
                let presets = merged_prompt_presets(&data.prompt_presets);
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((presets, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn set_active_prompt_preset(
        &self,
        preset_id: Option<String>,
    ) -> Result<PromptsOverview, String> {
        let cleaned = preset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let all = merged_prompt_presets(&data.prompt_presets);
                if let Some(ref target_id) = cleaned {
                    if !all.iter().any(|p| p.id == *target_id) {
                        return Err(format!("未找到指定的系统提示词预设：{target_id}"));
                    }
                }
                data.active_prompt_preset_id = cleaned.clone();
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((all, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn list_mcp_servers(&self) -> Result<Vec<McpServerProfile>, String> {
        let mut ext = self
            .extensions
            .lock()
            .map_err(|_| "扩展配置存储锁异常".to_string())?;
        ext.sync_from_disk_graceful();
        Ok(ext
            .data
            .mcp_servers
            .iter()
            .map(|rec| rec.to_profile(self.secrets.as_ref()))
            .collect())
    }

    pub fn save_mcp_server(&self, input: SaveMcpServerInput) -> Result<McpServerProfile, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("MCP Server 名称不能为空".into());
        }
        let mut clean_env = BTreeMap::new();
        for (k, v) in input.env {
            let kt = k.trim();
            if kt.is_empty() {
                continue;
            }
            clean_env.insert(kt.to_string(), v);
        }
        let clean_args: Vec<String> = input
            .args
            .into_iter()
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty())
            .collect();
        let clean_disabled: Vec<String> = {
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for item in input.disabled_tools {
                let t = item.trim();
                if !t.is_empty() && seen.insert(t.to_string()) {
                    out.push(t.to_string());
                }
            }
            out
        };

        let (command, endpoint) = match input.transport {
            McpTransportKind::Stdio => (
                input
                    .command
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                None,
            ),
            McpTransportKind::StreamableHttp => {
                let raw_ep = input
                    .endpoint
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Streamable HTTP MCP Server 必须填写服务地址".to_string())?;
                let validated = validate_endpoint(raw_ep)?;
                (None, Some(validated.normalized))
            }
        };

        let submitted_token = input
            .auth_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        enum SecretMutation {
            None,
            Set(String),
            Delete,
        }

        let (candidate, secret_mutation, disconnect_id, clear_approvals_id) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(existing_id) => {
                        if data.mcp_servers.iter().any(|s| s.id == existing_id) {
                            existing_id.to_string()
                        } else {
                            sanitize_mcp_server_id(existing_id)
                        }
                    }
                    None => {
                        let base = sanitize_mcp_server_id(name);
                        if !data.mcp_servers.iter().any(|s| s.id == base) {
                            base
                        } else {
                            sanitize_mcp_server_id(&self.next_id("mcp"))
                        }
                    }
                };

                let existing = data.mcp_servers.iter().find(|s| s.id == id).cloned();
                let mut candidate = McpServerRecord {
                    id: id.clone(),
                    name: name.to_string(),
                    transport: input.transport,
                    enabled: input.enabled,
                    command: command.clone(),
                    args: clean_args.clone(),
                    env: clean_env.clone(),
                    endpoint: endpoint.clone(),
                    approval_policy: input.approval_policy,
                    disabled_tools: clean_disabled.clone(),
                    cached_tools: Vec::new(),
                    last_checked_at: None,
                    last_error: None,
                };
                validate_mcp_server_record(&candidate)?;

                let fp_changed = existing.as_ref().is_some_and(|prev| {
                    server_config_fingerprint(prev) != server_config_fingerprint(&candidate)
                });
                if let Some(ref prev) = existing {
                    if !fp_changed {
                        candidate.cached_tools = prev
                            .cached_tools
                            .iter()
                            .map(|t| {
                                let mut copy = t.clone();
                                copy.qualified_name = qualify_mcp_tool_name(&id, &copy.name);
                                copy
                            })
                            .collect();
                        candidate.last_checked_at = prev.last_checked_at;
                        candidate.last_error = prev.last_error.clone();
                    }
                }

                let switched_to_stdio = candidate.transport == McpTransportKind::Stdio;
                let endpoint_changed = existing
                    .as_ref()
                    .is_some_and(|prev| prev.endpoint != candidate.endpoint);

                let secret_mutation = if switched_to_stdio || input.clear_auth_token {
                    SecretMutation::Delete
                } else if let Some(ref tok) = submitted_token {
                    SecretMutation::Set(tok.clone())
                } else if endpoint_changed {
                    // Endpoint changed without submitting a new token -> clear old site's secret
                    SecretMutation::Delete
                } else {
                    SecretMutation::None
                };

                if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == id) {
                    *slot = candidate.clone();
                } else {
                    data.mcp_servers.push(candidate.clone());
                }

                let should_disconnect = existing.as_ref().is_some_and(|_prev| {
                    !candidate.enabled
                        || fp_changed
                        || input.clear_auth_token
                        || submitted_token.is_some()
                        || switched_to_stdio
                        || endpoint_changed
                });
                let should_clear_approvals = existing.as_ref().is_some_and(|prev| {
                    fp_changed
                        || prev.approval_policy != candidate.approval_policy
                        || prev.enabled != candidate.enabled
                        || !candidate.enabled
                });
                Ok((
                    candidate,
                    secret_mutation,
                    should_disconnect.then_some(id.clone()),
                    should_clear_approvals.then_some(id),
                ))
            })?
        };

        // Update OS credential vault AFTER transactional config persistence & lock release
        match secret_mutation {
            SecretMutation::None => {}
            SecretMutation::Set(tok) => self.secrets.set_mcp_secret(&candidate.id, &tok)?,
            SecretMutation::Delete => self.secrets.delete_mcp_secret(&candidate.id)?,
        }
        // Clear session approvals AFTER `self.extensions` lock is released (strict lock order!)
        if let Some(sid) = clear_approvals_id {
            self.clear_mcp_thread_approvals(&sid);
        }
        if let Some(sid) = disconnect_id {
            self.mcp.disconnect_server(&sid);
        }
        Ok(candidate.to_profile(self.secrets.as_ref()))
    }

    pub fn delete_mcp_server(&self, server_id: &str) -> Result<(), String> {
        let clean_id = server_id.trim();
        if clean_id.is_empty() {
            return Err("MCP Server 标识不能为空".into());
        }
        // 1. Transactionally remove from config and persist first
        {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let before = data.mcp_servers.len();
                data.mcp_servers.retain(|s| s.id != clean_id);
                if data.mcp_servers.len() == before {
                    return Err(format!("未找到指定的 MCP Server：{clean_id}"));
                }
                Ok(())
            })?;
        }
        // 2. Release `extensions` lock -> clear session approvals -> disconnect/kill processes -> clear secret
        self.clear_mcp_thread_approvals(clean_id);
        self.mcp.disconnect_server(clean_id);
        self.secrets.delete_mcp_secret(clean_id)?;
        Ok(())
    }

    pub async fn test_mcp_server(&self, server_id: &str) -> Result<McpServerTestResult, String> {
        let clean_id = server_id.trim();
        let record = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            ext.data
                .mcp_servers
                .iter()
                .find(|s| s.id == clean_id)
                .cloned()
                .ok_or_else(|| format!("未找到指定的 MCP Server：{clean_id}"))?
        };
        let probed_fp = server_config_fingerprint(&record);

        let mut res = self
            .mcp
            .test_and_list_tools(&record, self.secrets.as_ref(), &self.http, &self.http_loopback)
            .await;
        let checked_at = now_millis();
        res.checked_at = Some(checked_at);

        if let Ok(mut ext) = self.extensions.lock() {
            let _ = ext.update_and_persist(|data| {
                if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == clean_id) {
                    // Only write back probe results if the server config fingerprint has not changed
                    if server_config_fingerprint(slot) == probed_fp {
                        slot.last_checked_at = Some(checked_at);
                        if res.ok {
                            slot.cached_tools = res.tools.clone();
                            slot.last_error = None;
                        } else {
                            slot.last_error = Some(res.message.clone());
                        }
                    }
                }
                Ok(())
            });
        }
        Ok(res)
    }

    pub fn import_codex_mcp(&self) -> Result<ImportCodexMcpResult, String> {
        self.import_codex_mcp_in_scope(None)
    }

    pub fn import_codex_mcp_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<ImportCodexMcpResult, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        self.import_local_mcp(root.as_deref().map(Path::new), default_codex_dir().as_deref(), home.as_deref())
    }

    pub fn import_codex_mcp_from_dir(&self, codex_dir: &Path) -> Result<ImportCodexMcpResult, String> {
        self.import_local_mcp(None, Some(codex_dir), None)
    }

    fn import_local_mcp(&self, workspace: Option<&Path>, codex_dir: Option<&Path>, home: Option<&Path>) -> Result<ImportCodexMcpResult, String> {
        let parsed = parse_local_mcp_sources(workspace, codex_dir, home)?;

        let (imported_ids, imported_names, secrets_to_clear) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let mut ids = Vec::new();
                let mut names = Vec::new();
                let mut clear_secrets = Vec::new();

                for item in &parsed.servers {
                    // Imported servers stay disabled until reviewed, regardless of their source.
                    let record = McpServerRecord {
                        id: item.sudex_id.clone(),
                        name: item.name.clone(),
                        transport: item.transport,
                        enabled: false,
                        command: item.command.clone(),
                        args: item.args.clone(),
                        env: BTreeMap::new(),
                        endpoint: item.endpoint.clone(),
                        approval_policy: McpApprovalPolicy::AlwaysAsk,
                        disabled_tools: Vec::new(),
                        cached_tools: Vec::new(),
                        last_checked_at: None,
                        last_error: None,
                    };
                    if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == record.id) {
                        if record.transport == McpTransportKind::Stdio
                            || slot.endpoint != record.endpoint
                        {
                            clear_secrets.push(record.id.clone());
                        }
                        *slot = record;
                    } else {
                        data.mcp_servers.push(record);
                    }
                    ids.push(item.sudex_id.clone());
                    names.push(item.name.clone());
                }
                Ok((ids, names, clear_secrets))
            })?
        };

        for sid in &imported_ids {
            self.clear_mcp_thread_approvals(sid);
            self.mcp.disconnect_server(sid);
        }
        for sid in &secrets_to_clear {
            let _ = self.secrets.delete_mcp_secret(sid);
        }

        let count = imported_ids.len();
        let skip_note = if parsed.skipped_notices.is_empty() {
            String::new()
        } else {
            format!("；{}", parsed.skipped_notices.join("；"))
        };
        let message = format!(
            "已只读导入 {count} 个本地 MCP Server（全部默认禁用，请核对配置后手动开启）：{}{skip_note}",
            imported_names.join("、")
        );

        Ok(ImportCodexMcpResult {
            imported_count: count,
            imported_server_ids: imported_ids,
            imported_server_names: imported_names,
            skipped_notices: parsed.skipped_notices,
            message,
        })
    }

    async fn execute_external_mcp_call(
        &self,
        server: &McpServerRecord,
        tool: &McpToolInfo,
        arguments: &serde_json::Value,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<ToolExecutionOutput, String> {
        // The advertised catalog is frozen. Recheck the live destination and tool policy after approval.
        let live = {
            let mut ext = self.extensions.lock().map_err(|_| "扩展配置存储锁异常")?;
            ext.sync_from_disk_graceful();
            let latest = ext
                .data
                .mcp_servers
                .iter()
                .find(|s| s.id == server.id)
                .ok_or_else(|| format!("外部 MCP Server「{}」已被删除", server.name))?;
            if !latest.enabled {
                return Err(format!("外部 MCP Server「{}」已被禁用", latest.name));
            }
            if latest.disabled_tools.contains(&tool.name) {
                return Err(format!("外部 MCP 工具 `{}` 已被禁用", tool.name));
            }
            if server_config_fingerprint(latest) != server_config_fingerprint(server)
                || latest.approval_policy != server.approval_policy
                || !latest.cached_tools.iter().any(|t| {
                    t.name == tool.name
                        && t.read_only_hint == tool.read_only_hint
                        && t.destructive_hint == tool.destructive_hint
                })
            {
                return Err(format!(
                    "外部 MCP Server「{}」配置已变更，拒绝执行旧快照",
                    latest.name
                ));
            }
            latest.clone()
        };
        let out = self
            .mcp
            .call_tool(
                &live,
                &tool.name,
                arguments,
                self.secrets.as_ref(),
                &self.http,
                &self.http_loopback,
                cancel,
            )
            .await?;
        Ok(ToolExecutionOutput {
            operation_id: None,
            state: out.state,
            output_text: out.output_text,
            detail: out.detail,
            diff_preview: None,
            exit_code: None,
            artifact_ref: Some(tool.qualified_name.clone()),
        })
    }

    pub fn shutdown_mcp_servers(&self) {
        self.mcp.shutdown_all();
    }

    pub fn shutdown_background_processes(&self) {
        self.tools.shutdown_background_processes();
    }

    pub fn compose_system_instructions(&self) -> Option<String> {
        self.compose_system_instructions_and_tools_for(None).0
    }

    pub fn compose_system_instructions_for(&self, workspace_root: Option<&str>) -> Option<String> {
        self.compose_system_instructions_and_tools_for(workspace_root).0
    }

    #[cfg(test)]
    fn compose_system_instructions_and_tools(
        &self,
    ) -> (
        Option<String>,
        Vec<ToolSpec>,
        Vec<SkillEntry>,
        Arc<McpCatalog>,
        Vec<McpServerRecord>,
    ) {
        self.compose_system_instructions_and_tools_for(None)
    }

    fn compose_system_instructions_and_tools_for(
        &self,
        workspace_root_override: Option<&str>,
    ) -> (
        Option<String>,
        Vec<ToolSpec>,
        Vec<SkillEntry>,
        Arc<McpCatalog>,
        Vec<McpServerRecord>,
    ) {
        let (disabled_skill_ids, active_preset, mut enabled_mcp_servers) = {
            if let Ok(mut ext) = self.extensions.lock() {
                ext.sync_from_disk_graceful();
                let preset = resolve_active_prompt_preset(&ext.data);
                let servers: Vec<McpServerRecord> = ext
                    .data
                    .mcp_servers
                    .iter()
                    .filter(|s| s.enabled)
                    .cloned()
                    .collect();
                (ext.data.disabled_skill_ids.clone(), preset, servers)
            } else {
                (Vec::new(), None, Vec::new())
            }
        };

        let bundle = self.scan_skills_bundle_for(workspace_root_override, &disabled_skill_ids);
        let enabled_skills: Vec<SkillEntry> = bundle
            .overview
            .skills
            .iter()
            .filter(|s| s.enabled)
            .cloned()
            .collect();

        let mut sections: Vec<String> = Vec::new();

        // 1. Host ToolProvider system instructions (scoped to the thread's workspace if bound)
        if let Some(host_sys) = self
            .tools
            .system_instructions_for(workspace_root_override)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            sections.push(host_sys);
        }

        // 2. Active PromptPreset content (if selected)
        if let Some(preset) = active_preset {
            let body = preset.content.trim();
            if !body.is_empty() {
                sections.push(format!("[系统提示词预设：{}]\n{body}", preset.name));
            }
        }

        // 3. Workspace AGENTS.md / CLAUDE.md project rules (bounded 16 KiB each)
        for rule in &bundle.rules {
            sections.push(format!(
                "[项目规则文件：{} ({})]\n{}",
                rule.info.filename, rule.info.path, rule.content
            ));
        }

        // 4. Compact enabled Skills index (NEVER dump full SKILL.md bodies into system prompt!)
        if !enabled_skills.is_empty() {
            let mut lines = vec![
                "[已启用 Skills 索引（按需加载）]".to_string(),
                "当任务命中以下任一 Skill 场景时，请先调用内置只读工具 `skill_read` 读取对应 `SKILL.md` 完整指引，再严格遵循执行：".to_string(),
            ];
            for sk in &enabled_skills {
                let desc = if sk.description.trim().is_empty() {
                    "按需读取以查看详细规范".to_string()
                } else {
                    sk.description.trim().chars().take(180).collect()
                };
                lines.push(format!("- {} (id={}): {desc}", sk.name, sk.id));
            }
            sections.push(lines.join("\n"));
        }

        // Assemble tool specs: host tools + built-in `tool_output_read` + `todo_write` + `skill_read` + enabled MCP tools
        let mut tool_specs = self.tools.tools();
        if (!tool_specs.is_empty() || !enabled_mcp_servers.is_empty())
            && !tool_specs.iter().any(|t| t.name == "tool_output_read")
        {
            tool_specs.push(tool_output_read_spec());
        }
        if !tool_specs.iter().any(|t| t.name == "todo_write") {
            tool_specs.push(todo_write_spec());
        }
        if tool_specs
            .iter()
            .any(|t| self.tools.is_read_only_tool_name(&t.name))
            && !tool_specs.iter().any(|t| t.name == "delegate_subagent")
        {
            tool_specs.push(delegate_subagent_spec());
        }
        if !tool_specs.iter().any(|t| t.name == "ask_user") {
            tool_specs.push(ask_user_spec());
        }
        if !tool_specs.iter().any(|t| t.name == "web_fetch") {
            tool_specs.push(web_fetch_spec());
        }
        if !enabled_skills.is_empty() && !tool_specs.iter().any(|t| t.name == "skill_read") {
            tool_specs.push(ToolSpec {
                name: "skill_read".into(),
                description: "按需读取当前已启用 Skill 目录内的 SKILL.md 或参考文件（只读免审批，单文件上限 32 KiB）。".into(),
                input_schema: serde_json::json!({
                    "type": "object",
                    "properties": {
                        "skill_id": {
                            "type": "string",
                            "description": "已启用 Skill 的唯一标识 id（例如 project:sukit-ui）"
                        },
                        "relative_path": {
                            "type": "string",
                            "description": "Skill 目录内相对文件路径，默认 SKILL.md"
                        }
                    },
                    "required": ["skill_id"]
                }),
            });
        }

        let mut mcp_summary_lines: Vec<String> = Vec::new();
        let mut seen_tool_names: HashSet<String> =
            tool_specs.iter().map(|t| t.name.clone()).collect();
        enabled_mcp_servers.sort_by_cached_key(|s| (sanitize_mcp_server_id(&s.id), s.id.clone()));
        let mut round_mcp_map = McpCatalog::new();
        for server in &enabled_mcp_servers {
            let disabled_set: HashSet<&str> =
                server.disabled_tools.iter().map(String::as_str).collect();
            let mut active_count = 0usize;
            let shared_server = Arc::new(server.clone());
            for tool in &server.cached_tools {
                if disabled_set.contains(tool.name.as_str()) {
                    continue;
                }
                // Always recompute qualified name & normalize input schema at runtime; never blindly trust disk JSON
                let qname = qualify_mcp_tool_name(&server.id, &tool.name);
                if !seen_tool_names.insert(qname.clone()) {
                    continue;
                }
                let mut runtime_tool = tool.clone();
                runtime_tool.qualified_name = qname.clone();
                runtime_tool.input_schema = normalize_mcp_input_schema(Some(&tool.input_schema));
                round_mcp_map.insert(qname, (Arc::clone(&shared_server), runtime_tool));
                active_count += 1;
            }
            if active_count > 0 {
                mcp_summary_lines.push(format!(
                    "- {} (id={}, {}, {} 个可用工具)",
                    server.name,
                    server.id,
                    describe_mcp_target_sanitized(server),
                    active_count
                ));
            }
        }

        append_mcp_tool_specs(&mut tool_specs, &round_mcp_map);

        // 5. Enabled external MCP tools note
        if !mcp_summary_lines.is_empty() {
            let mut block = vec![
                "[已启用外部 MCP 工具]".to_string(),
                if round_mcp_map.len() > MCP_DIRECT_TOOL_LIMIT {
                    "当前已启用按需目录模式：请先调用 `mcp_tool_search` 检索工具定义，再通过 `mcp_tool_call` 发起调用（同样受用户内联审批策略保护，不会在 WorkspaceAuto 下自动绕过确认）。"
                } else {
                    "外部 MCP 工具统一使用 `mcp__<server_id>__<tool_name>` 命名空间，调用受用户内联审批策略保护，不会在 WorkspaceAuto 下自动绕过确认："
                }.to_string(),
            ];
            block.extend(mcp_summary_lines);
            sections.push(block.join("\n"));
        }

        let composed = if sections.is_empty() {
            None
        } else {
            Some(sections.join("\n\n"))
        };
        (
            composed,
            tool_specs,
            bundle.overview.skills,
            Arc::new(round_mcp_map),
            enabled_mcp_servers,
        )
    }

    fn execute_builtin_todo_write(
        &self,
        thread_id: &str,
        call: &ToolCallRequest,
    ) -> Result<ToolExecutionOutput, String> {
        let todos = parse_todo_write_arguments(&call.arguments)?;
        let now_ms = now_millis();
        {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard
                .store
                .update_thread_todos(thread_id, &todos, now_ms)?;
        }
        self.emit_event(
            thread_id,
            RuntimeEventPayload::PlanUpdated {
                thread_id: thread_id.to_string(),
                todos: todos.clone(),
            },
        );
        let done_cnt = todos
            .iter()
            .filter(|t| t.status == TodoStatus::Completed)
            .count();
        let active_label = todos
            .iter()
            .find(|t| t.status == TodoStatus::InProgress)
            .map(|t| format!(" · 当前：{}", t.content))
            .unwrap_or_default();
        let out_json = serde_json::to_string_pretty(&serde_json::json!({
            "ok": true,
            "total": todos.len(),
            "completed": done_cnt,
            "todos": todos,
        }))
        .unwrap_or_default();
        Ok(ToolExecutionOutput {
            operation_id: None,
            state: OperationState::Succeeded,
            output_text: out_json,
            detail: Some(format!(
                "已完成 {done_cnt}/{} 步{active_label}",
                todos.len()
            )),
            diff_preview: None,
            exit_code: Some(0),
            artifact_ref: None,
        })
    }
}

fn todo_write_spec() -> ToolSpec {
    ToolSpec {
        name: "todo_write".into(),
        description: "创建或更新当前会话的结构化任务进度清单（只读安全免审批，每次传入完整步骤列表以同步进度）。".into(),
        input_schema: serde_json::json!({
            "type": "object",
            "properties": {
                "todos": {
                    "type": "array",
                    "description": "完整有序的任务步骤列表（最多 24 项）",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "步骤标识，例如 step-1" },
                            "content": { "type": "string", "description": "简明清晰的步骤标题" },
                            "status": {
                                "type": "string",
                                "enum": ["pending", "inProgress", "completed", "blocked"],
                                "description": "当前步骤状态"
                            }
                        },
                        "required": ["content", "status"]
                    }
                }
            },
            "required": ["todos"]
        }),
    }
}

fn parse_todo_write_arguments(args: &serde_json::Value) -> Result<Vec<TodoItem>, String> {
    let arr = args
        .get("todos")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| "todo_write 缺少必填数组参数 todos".to_string())?;
    if arr.len() > 24 {
        return Err("todo_write 单次最多支持 24 个步骤项".into());
    }
    let mut items = Vec::with_capacity(arr.len());
    for (idx, raw) in arr.iter().enumerate() {
        let content = raw
            .get("content")
            .or_else(|| raw.get("title"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("第 {} 个 todo 项缺少非空 content", idx + 1))?;
        let id = raw
            .get("id")
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("todo-{}", idx + 1));
        let status = raw
            .get("status")
            .and_then(serde_json::Value::as_str)
            .map(TodoStatus::from_loose)
            .unwrap_or(TodoStatus::Pending);
        items.push(TodoItem {
            id,
            content: content.chars().take(200).collect(),
            status,
        });
    }
    Ok(items)
}

fn prepare_builtin_todo_write(call: &ToolCallRequest) -> Result<PreparedAction, String> {
    let todos = parse_todo_write_arguments(&call.arguments)?;
    let done_cnt = todos
        .iter()
        .filter(|t| t.status == TodoStatus::Completed)
        .count();
    let target = todos
        .iter()
        .find(|t| t.status == TodoStatus::InProgress)
        .map(|t| t.content.clone())
        .unwrap_or_else(|| format!("共 {} 项任务步骤", todos.len()));
    Ok(PreparedAction {
        verb: "更新计划".into(),
        target_label: target,
        detail: Some(format!("进度 {done_cnt}/{}", todos.len())),
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    })
}

fn simple_fallback_unified_diff(rel_path: &str, old_text: &str, new_text: &str) -> (String, u32, u32) {
    let old_norm = old_text.replace("\r\n", "\n");
    let new_norm = new_text.replace("\r\n", "\n");
    if old_norm == new_norm {
        return (
            format!("--- a/{rel_path}\n+++ b/{rel_path}\n@@ 无行内容变更 @@\n"),
            0,
            0,
        );
    }
    let old_lines: Vec<&str> = old_norm.lines().collect();
    let new_lines: Vec<&str> = new_norm.lines().collect();
    let mut out = format!(
        "--- a/{rel_path}\n+++ b/{rel_path}\n@@ -1,{} +1,{} @@\n",
        old_lines.len(),
        new_lines.len()
    );
    for l in &old_lines {
        out.push('-');
        out.push_str(l);
        out.push('\n');
    }
    for l in &new_lines {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    (out, new_lines.len() as u32, old_lines.len() as u32)
}

fn build_net_file_diffs(
    ledger_rows: &[FileChangeRow],
    workspace_root: Option<&str>,
    tools: &dyn ToolProvider,
    edit_blobs: &EditBlobStore,
) -> Vec<FileNetDiffEntry> {
    let mut order: Vec<String> = Vec::new();
    let mut grouped: HashMap<String, Vec<&FileChangeRow>> = HashMap::new();
    for r in ledger_rows {
        if r.undone {
            continue;
        }
        if !grouped.contains_key(&r.file_path) {
            order.push(r.file_path.clone());
        }
        grouped.entry(r.file_path.clone()).or_default().push(r);
    }

    let mut entries = Vec::with_capacity(order.len());
    for file_path in order {
        let Some(rows) = grouped.get(&file_path) else {
            continue;
        };
        let mut turn_ids: Vec<String> = Vec::new();
        for r in rows {
            if !turn_ids.contains(&r.turn_id) {
                turn_ids.push(r.turn_id.clone());
            }
        }
        let edit_rows: Vec<&&FileChangeRow> = rows
            .iter()
            .filter(|r| r.source == FileChangeSource::FileEdit)
            .collect();

        if edit_rows.is_empty() {
            entries.push(FileNetDiffEntry {
                file_path,
                source: FileChangeSource::ShellDetected,
                edit_count: rows.len() as u32,
                added_lines: 0,
                removed_lines: 0,
                unified_diff: None,
                can_revert_file: false,
                conflict_reason: Some(
                    "由命令行工具产生的变更，未托管编辑前基线快照，请人工核查工作区".into(),
                ),
                turn_ids,
            });
            continue;
        }

        let first = edit_rows[0];
        let last = *edit_rows.last().unwrap();
        let live_sha = tools
            .inspect_workspace_file_sha256(workspace_root, &file_path)
            .ok()
            .flatten();

        // If net edits returned file to exact baseline AND disk matches baseline, omit zero-net-change noise
        if first.existed_before
            && last.existed_after
            && first.old_sha256.eq_ignore_ascii_case(&last.new_sha256)
            && live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&first.old_sha256))
        {
            continue;
        }
        if !first.existed_before && live_sha.is_none() {
            continue;
        }
        // Also omit if user already manually reverted disk file back to exact baseline
        if first.existed_before
            && live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&first.old_sha256))
        {
            continue;
        }

        let has_baseline_blob = !first.existed_before || edit_blobs.has_blob(&first.old_sha256);
        let shell_after_last_edit = rows
            .last()
            .is_some_and(|r| r.source == FileChangeSource::ShellDetected);

        let (can_revert_file, conflict_reason) = if !has_baseline_blob {
            (false, Some("缺少初始基线快照，无法自动回退".into()))
        } else if shell_after_last_edit {
            (
                false,
                Some("该文件在编辑后又被命令行工具修改，回退已锁定以防覆盖".into()),
            )
        } else if last.existed_after {
            if live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&last.new_sha256))
            {
                (true, None)
            } else if live_sha.is_none() {
                (false, Some("文件已在工作区外部被移除".into()))
            } else {
                (
                    false,
                    Some("文件已在外部被修改，回退已锁定以保护最新内容".into()),
                )
            }
        } else if live_sha.is_none() {
            (true, None)
        } else {
            (
                false,
                Some("已删除文件路径下已被外部新建文件，回退已锁定以保护新内容".into()),
            )
        };

        let old_bytes_opt = if first.existed_before {
            edit_blobs.get_bytes(&first.old_sha256)
        } else {
            Some(Vec::new())
        };
        let new_bytes_opt = if last.existed_after {
            edit_blobs.get_bytes(&last.new_sha256)
        } else {
            Some(Vec::new())
        };

        let (unified_diff, added_lines, removed_lines) = match (old_bytes_opt, new_bytes_opt) {
            (Some(ob), Some(nb)) => match (std::str::from_utf8(&ob), std::str::from_utf8(&nb)) {
                (Ok(os), Ok(ns)) => {
                    let oc = os.strip_prefix('\u{FEFF}').unwrap_or(os);
                    let nc = ns.strip_prefix('\u{FEFF}').unwrap_or(ns);
                    let (diff_str, add_n, rem_n) = tools
                        .compute_unified_diff(&file_path, oc, nc)
                        .unwrap_or_else(|| simple_fallback_unified_diff(&file_path, oc, nc));
                    (Some(diff_str), add_n, rem_n)
                }
                _ => (None, 0, 0),
            },
            _ => (None, 0, 0),
        };

        entries.push(FileNetDiffEntry {
            file_path,
            source: FileChangeSource::FileEdit,
            edit_count: edit_rows.len() as u32,
            added_lines,
            removed_lines,
            unified_diff,
            can_revert_file,
            conflict_reason,
            turn_ids,
        });
    }

    entries
}

fn prepare_builtin_skill_read(
    skills: &[SkillEntry],
    call: &ToolCallRequest,
) -> Result<PreparedAction, String> {
    let skill_id = call
        .arguments
        .get("skill_id")
        .or_else(|| call.arguments.get("skillId"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "skill_read 缺少必填参数 skill_id".to_string())?;
    let rel = call
        .arguments
        .get("relative_path")
        .or_else(|| call.arguments.get("relativePath"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("SKILL.md");

    // Pre-validate enabled state and path boundary cleanly during prepare phase WITHOUT reading file body
    let (skill_name, norm_rel, _) = validate_enabled_skill_path(skills, skill_id, Some(rel))?;

    Ok(PreparedAction {
        verb: "读取 Skill".into(),
        target_label: format!("{skill_name} / {norm_rel}"),
        detail: Some(format!("id: {skill_id}")),
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    })
}

fn execute_builtin_skill_read(
    skills: &[SkillEntry],
    call: &ToolCallRequest,
) -> Result<ToolExecutionOutput, String> {
    let skill_id = call
        .arguments
        .get("skill_id")
        .or_else(|| call.arguments.get("skillId"))
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "skill_read 缺少必填参数 skill_id".to_string())?;
    let rel = call
        .arguments
        .get("relative_path")
        .or_else(|| call.arguments.get("relativePath"))
        .and_then(serde_json::Value::as_str);

    let (skill_name, norm_rel, content) = read_enabled_skill_file(skills, skill_id, rel)?;
    Ok(ToolExecutionOutput {
        operation_id: None,
        state: OperationState::Succeeded,
        output_text: content,
        detail: Some(format!("已读取 Skill「{skill_name}」的 {norm_rel}")),
        diff_preview: None,
        exit_code: Some(0),
        artifact_ref: Some(format!("{skill_id}/{norm_rel}")),
    })
}

fn prepare_mcp_search(req: &ToolCallRequest) -> PreparedAction {
    PreparedAction {
        verb: "检索 MCP 工具".into(),
        target_label: req.arguments["query"].as_str().unwrap_or("").into(),
        detail: None,
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    }
}

fn resolve_wrapped_mcp(catalog: &McpCatalog, request: &mut ToolCallRequest) -> Result<(), String> {
    let name = request.arguments["tool"]
        .as_str()
        .ok_or("mcp_tool_call 缺少 tool 名称")?;
    let qualified = match name.split_once('/') {
        Some((server, tool)) => qualify_mcp_tool_name(server, tool),
        None => name.to_owned(),
    };
    if !catalog.contains_key(&qualified) {
        return Err(format!("未找到已启用的外部 MCP 工具：{name}"));
    }
    if !request.arguments["arguments"].is_object() {
        return Err("mcp_tool_call 的 arguments 必须是对象".into());
    }
    request.name = qualified;
    request.arguments = request.arguments["arguments"].take();
    Ok(())
}

fn resolve_round_mcp_tool(
    round_map: &McpCatalog,
    enabled_servers: &[McpServerRecord],
    qualified_name: &str,
) -> Result<(Arc<McpServerRecord>, McpToolInfo), String> {
    if let Some((server, tool)) = round_map.get(qualified_name) {
        return Ok((Arc::clone(server), tool.clone()));
    }
    for server in enabled_servers {
        if !server.enabled {
            continue;
        }
        let disabled_set: HashSet<&str> =
            server.disabled_tools.iter().map(String::as_str).collect();
        for tool in &server.cached_tools {
            if qualify_mcp_tool_name(&server.id, &tool.name) == qualified_name
                && disabled_set.contains(tool.name.as_str())
            {
                return Err(format!(
                    "外部 MCP 工具 `{}` 已被用户禁用，无法调用",
                    tool.name
                ));
            }
        }
    }
    Err(format!(
        "未找到已启用的外部 MCP 工具：{qualified_name}（请确认对应 Server 已开启并已拉取工具列表）"
    ))
}

fn prepare_external_mcp_call(
    server: &McpServerRecord,
    tool: &McpToolInfo,
    args_json_str: &str,
) -> PreparedAction {
    let requires_approval = mcp_tool_requires_approval(server, tool);
    let target_desc = describe_mcp_target_sanitized(server);
    let hint_note = if tool.destructive_hint {
        "安全注解：服务端声明该工具可能产生破坏性变更，必须人工确认"
    } else if tool.read_only_hint {
        "安全注解：服务端声明为只读工具"
    } else {
        "安全注解：未声明只读属性，按审慎确认策略执行"
    };

    let pretty_args = serde_json::from_str::<serde_json::Value>(args_json_str)
        .ok()
        .and_then(|v| serde_json::to_string_pretty(&v).ok())
        .unwrap_or_else(|| args_json_str.to_string());
    let clipped_args: String = pretty_args.chars().take(1200).collect();
    let cfg_fp = server_config_fingerprint(server);
    let runtime_qname = qualify_mcp_tool_name(&server.id, &tool.name);

    let mut hasher = Sha256::new();
    hasher.update(server.id.as_bytes());
    hasher.update(b"\n");
    hasher.update(tool.name.as_bytes());
    hasher.update(b"\n");
    hasher.update(cfg_fp.as_bytes());
    hasher.update(b"\n");
    hasher.update(args_json_str.as_bytes());
    let digest: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    PreparedAction {
        verb: format!("MCP · {}", server.name),
        target_label: tool.name.clone(),
        detail: Some(target_desc.clone()),
        requires_approval,
        approval_category: Some(format!("mcp:{}:{}:{}", server.id, cfg_fp, tool.name)),
        approval_title: Some(format!(
            "确认调用外部 MCP 工具 {} / {}",
            server.name, tool.name
        )),
        approval_steps: vec![
            format!("外部 MCP 服务：{} ({target_desc})", server.name),
            format!("调用工具：{}（命名空间 {}）", tool.name, runtime_qname),
            hint_note.to_string(),
        ],
        plan_digest: Some(digest),
        diff_preview: Some(format!(
            "# MCP {} ({})\n# 工具: {}\n{}",
            server.name, target_desc, tool.name, clipped_args
        )),
    }
}

fn format_model_label(providers: &[ProviderProfile], provider_id: &str, model_id: &str) -> String {
    if let Some(p) = providers.iter().find(|p| p.id == provider_id) {
        let model_label = p
            .models
            .iter()
            .find(|m| m.id == model_id)
            .map(|m| m.label.as_str())
            .unwrap_or(model_id);
        format!("{} · {}", p.name, model_label)
    } else {
        model_id.to_string()
    }
}

fn sanitize_pinned_skill_tokens(raw_list: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in raw_list {
        let clean = item.trim().trim_start_matches('$').trim();
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_lowercase();
        if seen.insert(lower) {
            out.push(clean.to_string());
            if out.len() >= 4 {
                break;
            }
        }
    }
    out
}

fn extract_inline_skill_tokens(prompt_text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let chars: Vec<char> = prompt_text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '$' {
            let prev_ok = i == 0
                || chars[i - 1].is_whitespace()
                || matches!(chars[i - 1], '(' | '[' | '{' | ',' | '，' | '。' | '：' | ':' | '"' | '\'');
            if prev_ok && i + 1 < chars.len() && chars[i + 1].is_ascii_alphabetic() {
                let start = i + 1;
                let mut end = start;
                while end < chars.len()
                    && (chars[end].is_ascii_alphanumeric() || matches!(chars[end], '-' | '_' | ':'))
                {
                    end += 1;
                }
                let tok: String = chars[start..end].iter().collect();
                let lower = tok.to_ascii_lowercase();
                if seen.insert(lower) {
                    out.push(tok);
                    if out.len() >= 6 {
                        break;
                    }
                }
                i = end;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn parse_slash_command_arg<'a>(prompt_text: &'a str, cmd: &str) -> Option<&'a str> {
    let trimmed = prompt_text.trim();
    if trimmed == cmd {
        return Some("");
    }
    let rest = trimmed.strip_prefix(cmd)?;
    let first = rest.chars().next()?;
    if first.is_whitespace() {
        Some(rest.trim())
    } else {
        None
    }
}

fn merge_context_label_with_skills(
    base: Option<String>,
    skill_names: &[String],
) -> Option<String> {
    if skill_names.is_empty() {
        return base;
    }
    let tags = skill_names
        .iter()
        .map(|n| format!("${n}"))
        .collect::<Vec<_>>()
        .join(" ");
    match base {
        Some(existing) if !existing.trim().is_empty() => {
            if existing.contains(&tags) {
                Some(existing)
            } else {
                Some(format!("{existing} · 技能 {tags}"))
            }
        }
        _ => Some(format!("技能 {tags}")),
    }
}

fn derive_thread_title(prompt: &str) -> String {
    if let Some(extra) = parse_slash_command_arg(prompt, "/review") {
        return if extra.is_empty() {
            "代码审查 (/review)".to_string()
        } else {
            let clipped: String = extra.chars().take(18).collect();
            format!("代码审查 · {clipped}")
        };
    }
    if let Some(extra) = parse_slash_command_arg(prompt, "/init") {
        return if extra.is_empty() {
            "初始化项目规范 (/init)".to_string()
        } else {
            let clipped: String = extra.chars().take(16).collect();
            format!("初始化规范 · {clipped}")
        };
    }
    let first_line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("新对话");
    let chars: Vec<char> = first_line.chars().collect();
    if chars.len() <= 26 {
        first_line.to_string()
    } else {
        let head: String = chars.into_iter().take(26).collect();
        format!("{head}…")
    }
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn wait_turn_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

fn truncate_tool_output_utf8(raw: &str, max_bytes: usize) -> String {
    if raw.len() <= max_bytes {
        return raw.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n...[工具输出已截断]", &raw[..end])
}

fn append_bounded_utf8_in_place<'a>(
    target: &mut String,
    chunk: &'a str,
    max_bytes: usize,
) -> &'a str {
    let remain = max_bytes.saturating_sub(target.len());
    if remain == 0 {
        return "";
    }
    let slice = if chunk.len() <= remain {
        chunk
    } else {
        let mut end = remain;
        while end > 0 && !chunk.is_char_boundary(end) {
            end -= 1;
        }
        &chunk[..end]
    };
    target.push_str(slice);
    slice
}

fn hydrate_item_attachments(item: &mut ConversationItem, store: &AttachmentStore) {
    if let ConversationItem::UserMessage { attachments, .. } = item {
        for att in attachments {
            if att.preview_data_url.is_none() {
                att.preview_data_url = store.load_data_url(&att.id, &att.mime_type);
            }
        }
    }
}

fn hydrate_snapshot_attachments(snapshot: &mut ThreadSnapshot, store: &AttachmentStore) {
    for item in &mut snapshot.items {
        hydrate_item_attachments(item, store);
    }
}

fn append_budget_hint(items: &mut [ConversationItem], id: &str) {
    for item in items.iter_mut().rev() {
        if let ConversationItem::Action { tool_call_id, output_text, .. } = item {
            if tool_call_id == id {
                output_text.get_or_insert_with(String::new).push_str("\n[步数预算提示：本轮仅剩最后 1 次工具调用机会，请优先完成必要验证并收束给出明确结论]");
                break;
            }
        }
    }
}

fn sukit_report_passed(output: &str) -> Option<bool> {
    let report: serde_json::Value = serde_json::from_str(output).ok()?;
    Some(report["ok"].as_bool()? && report["activeFindingsCount"].as_u64()? == 0)
}

fn verification_passed(tool: &str, code: Option<i32>, output: &str) -> bool {
    code == Some(0) && (tool != "sukit_check" || sukit_report_passed(output) == Some(true))
}

fn background_stop_feedback(
    handles: &[String],
    list: impl FnOnce() -> Result<Vec<BackgroundProcessInfo>, String>,
) -> Option<String> {
    if handles.is_empty() {
        return None;
    }
    let running: Vec<_> = list()
        .ok()?
        .into_iter()
        .filter(|p| p.status == "running" && handles.contains(&p.handle_id))
        .map(|p| p.handle_id)
        .collect();
    (!running.is_empty()).then(|| format!(
        "本轮启动的后台进程仍在运行：{}。临时验证请调用 command_bg_stop 释放端口与句柄；若用户明确要求保留，请向用户说明", running.join("、")
    ))
}

fn stop_gate_feedback(
    dirty: &BTreeMap<String, (Option<String>, u64)>,
    verification: Option<&(u64, bool, String)>,
    mut inspect: impl FnMut(&str) -> Result<Option<String>, String>,
) -> Option<String> {
    let last_write = dirty.values().map(|(_, seq)| seq).max()?;
    let changed: Vec<_> = dirty
        .iter()
        .filter_map(|(path, (written, _))| {
            inspect(path)
                .is_ok_and(|current| &current != written)
                .then_some(path.as_str())
        })
        .collect();
    if !changed.is_empty() {
        return Some(format!("文件已被外部改写：{}", changed.join("、")));
    }
    match verification {
        Some((_, false, check)) => Some(format!("验证未通过：{check}")),
        Some((seq, true, check)) if last_write > seq => {
            Some(format!("通过 {check} 后又修改了文件，请重新验证"))
        }
        _ => None,
    }
}

fn build_deterministic_compaction_summary(
    prev_summary: Option<&str>,
    items: &[ConversationItem],
    focus_note: Option<&str>,
) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(prev) = prev_summary.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = prev.chars().take(600).collect();
        lines.push(format!("### 历史摘要继承\n{clipped}"));
    }

    let mut goals: Vec<String> = Vec::new();
    let mut actions: Vec<String> = Vec::new();
    let mut conclusions: Vec<String> = Vec::new();
    let mut failures = Vec::new();

    for item in items {
        match item {
            ConversationItem::UserMessage {
                text,
                referenced_files,
                attachments,
                text_attachments,
                ..
            } => {
                let brief: String = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(140)
                    .collect();
                let mut entry = brief;
                if !referenced_files.is_empty() {
                    entry.push_str(&format!("（引用文件：{}）", referenced_files.join(", ")));
                }
                if !attachments.is_empty() {
                    entry.push_str(&format!("（附图片 {} 张）", attachments.len()));
                }
                if !text_attachments.is_empty() {
                    entry.push_str(&format!("（附文本 {} 份）", text_attachments.len()));
                }
                if !entry.trim().is_empty() && goals.len() < 6 {
                    goals.push(format!("- {entry}"));
                }
            }
            ConversationItem::Action {
                verb,
                target_label,
                state,
                detail,
                undone, id, tool_name, exit_code, output_text,
                ..
            } => {
                let output = output_text.as_deref().unwrap_or_default();
                let failed = *state == ActionState::Failed
                    || exit_code.is_some_and(|code| code != 0)
                    || (tool_name.as_deref() == Some("sukit_check")
                        && *state == ActionState::Succeeded
                        && (sukit_report_passed(output) == Some(false)
                            || detail
                                .as_deref()
                                .is_some_and(|d| d.starts_with("检出 ") || d.starts_with("依赖身份门禁失败"))));
                if failed {
                    let diagnostic = if tool_name.as_deref() == Some("sukit_check") {
                        detail.as_deref()
                    } else {
                        output
                            .lines()
                            .find(|line| line.to_ascii_lowercase().contains("error"))
                            .or_else(|| output.lines().rev().find(|line| !line.trim().is_empty()))
                    }
                    .or(detail.as_deref())
                    .unwrap_or_default();
                    let spill = output
                        .split_once("spill_id=`")
                        .and_then(|(_, s)| s.split_once('`'))
                        .map(|(id, _)| format!(" · Spill {id}"))
                        .unwrap_or_default();
                    let code = exit_code.map(|c| format!(" exit={c}")).unwrap_or_default();
                    failures.push(format!(
                        "- {verb} {target_label}（Action {id}{spill}{code}）：{}",
                        diagnostic.chars().take(140).collect::<String>()
                    ));
                }
                if actions.len() < 10 {
                    let state_str = if *undone {
                        "已撤销".to_string()
                    } else {
                        format!("{state:?}")
                    };
                    let extra = detail
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| format!("：{}", s.chars().take(80).collect::<String>()))
                        .unwrap_or_default();
                    actions.push(format!("- [{state_str}] {verb} `{target_label}`{extra}"));
                }
            }
            ConversationItem::AssistantMessage { text, .. } => {
                let cleaned: String = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(180)
                    .collect();
                if !cleaned.is_empty() {
                    conclusions.push(format!("- {cleaned}"));
                }
            }
            _ => {}
        }
    }

    if !goals.is_empty() {
        lines.push(format!("### 目标与提问\n{}", goals.join("\n")));
    }
    if !actions.is_empty() {
        lines.push(format!("### 已执行操作与关键文件\n{}", actions.join("\n")));
    }
    if !conclusions.is_empty() {
        let tail_start = conclusions.len().saturating_sub(4);
        lines.push(format!(
            "### 关键结论\n{}",
            conclusions[tail_start..].join("\n")
        ));
    }
    if let Some(focus) = focus_note.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("### 后续关注重点\n- {focus}"));
    }

    let joined = lines.join("\n\n");
    if !failures.is_empty() {
        let tail = failures.len().saturating_sub(4);
        let section: String = failures[tail..].join("\n").chars().take(900).collect();
        let body: String = joined.chars().take(2380 - section.chars().count()).collect();
        return format!("{body}\n\n### 已排除方向与关键报错\n{section}");
    }
    if joined.trim().is_empty() {
        "此前已进行若干轮对话与排查。".to_string()
    } else {
        joined.chars().take(2400).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context::ContinuationData;
    use crate::credentials::MemorySecretStore;
    use crate::tools::{BoxToolFuture, PreparedAction, ToolExecutionOutput, ToolSpec};
    use serde_json::{json, Value};
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;
    use sudex_protocol::{ModelOption, SearchStrategy, WireProtocol};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[derive(Debug, Clone)]
    struct RecordedHttpRequest {
        path: String,
        headers: HashMap<String, String>,
        body: Value,
    }

    async fn read_http_request(stream: &mut TcpStream) -> RecordedHttpRequest {
        let mut buf = Vec::new();
        let mut temp = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut temp).await.unwrap();
            assert!(n > 0, "unexpected EOF while reading HTTP headers");
            buf.extend_from_slice(&temp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };

        let header_str = std::str::from_utf8(&buf[..header_end]).unwrap();
        let mut lines = header_str.split("\r\n");
        let req_line = lines.next().unwrap_or("");
        let path = req_line
            .split_whitespace()
            .nth(1)
            .unwrap_or("/")
            .to_string();

        let mut headers = HashMap::new();
        let mut content_length = 0usize;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().to_string();
                if key == "content-length" {
                    content_length = val.parse().unwrap_or(0);
                }
                headers.insert(key, val);
            }
        }

        while buf.len() < header_end + content_length {
            let n = stream.read(&mut temp).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&temp[..n]);
        }

        let body_bytes = &buf[header_end..header_end + content_length];
        let body: Value = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);
        RecordedHttpRequest {
            path,
            headers,
            body,
        }
    }

    async fn write_sse_headers(stream: &mut TcpStream) {
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        stream.flush().await.unwrap();
    }

    struct CountingToolProvider {
        prepare_calls: AtomicUsize,
        execute_calls: AtomicUsize,
    }

    impl CountingToolProvider {
        fn new() -> Self {
            Self {
                prepare_calls: AtomicUsize::new(0),
                execute_calls: AtomicUsize::new(0),
            }
        }
    }

    impl ToolProvider for CountingToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            vec![ToolSpec {
                name: "inspect_nginx".into(),
                description: "Inspect nginx config".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": { "path": { "type": "string" } },
                    "required": ["path"]
                }),
            }]
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            self.prepare_calls.fetch_add(1, Ordering::SeqCst);
            let target = call
                .arguments
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            Box::pin(async move {
                Ok(PreparedAction {
                    verb: "读取配置".into(),
                    target_label: target,
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                })
            })
        }

        fn execute<'a>(
            &'a self,
            _call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Ok(ToolExecutionOutput {
                    operation_id: None,
                    state: OperationState::Succeeded,
                    output_text: "server { listen 443 ssl; }".into(),
                    detail: Some("已完成配置读取".into()),
                    diff_preview: None,
                    exit_code: None,
                    artifact_ref: None,
                })
            })
        }

        fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Succeeded) })
        }

        fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test]
    async fn test_1_split_tcp_chunks_chinese_utf8_streaming_zero_garbled_chars() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _req = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;

            let event_1 = "data: {\"choices\":[{\"delta\":{\"content\":\"证书网关端口核验正常\"}}]}\n\n";
            let raw = event_1.as_bytes();
            // Find the 3-byte UTF-8 sequence of '证' (0xE8, 0xAF, 0x81) and split 1 + 2 bytes across TCP flushes!
            let zheng_pos = raw.windows(3).position(|w| w == "证".as_bytes()).unwrap();
            let split_at_1 = zheng_pos + 1;
            // Also split '端' (3 bytes) 2 + 1 bytes across another boundary!
            let duan_pos = raw.windows(3).position(|w| w == "端".as_bytes()).unwrap();
            let split_at_2 = duan_pos + 2;

            sock.write_all(&raw[..split_at_1]).await.unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(12)).await;

            sock.write_all(&raw[split_at_1..split_at_2]).await.unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(12)).await;

            sock.write_all(&raw[split_at_2..]).await.unwrap();
            sock.write_all(b"data: [DONE]\n\n").await.unwrap();
            sock.flush().await.unwrap();
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("local-split".into()),
                name: "Local Split SSE".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "qwen-local".into(),
                    label: "Qwen Local".into(),
                }],
                default_model: "qwen-local".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: Some("D:\\SuMeshing".into()),
                provider_id: Some(p.id),
                model_id: Some("qwen-local".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-utf8-1".into(),
                text: "请检查证书状态".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected turn to start");
        };

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        server.await.unwrap();

        let snap = rt.open_thread(&thread.id).unwrap();
        let assistant_texts: Vec<&str> = snap
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(assistant_texts, vec!["证书网关端口核验正常"]);
        assert!(!assistant_texts[0].contains('\u{FFFD}'));
    }

    #[tokio::test]
    async fn test_2_claude_gpt_deepseek_claude_cross_protocol_multi_turn_switching() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1: Claude (with signed thinking block)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_1\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\",\"signature\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Claude私密签名思考内容\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig_claude_secret_001\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"第一轮来自Claude的架构建议。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 2: OpenAI Responses (switched from Claude -> GPT)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"第二轮来自GPT的补充方案。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 3: DeepSeek Chat Completions (switched from GPT -> DeepSeek)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"DeepSeek内部推理不外泄\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"第三轮来自DeepSeek的压测参数。\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 4: Switched BACK to Claude after GPT & DeepSeek spoke!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_4\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"第四轮回到Claude完成最终收敛。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

        let claude = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-claude".into()),
                name: "Claude Mock".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: Some("sk-ant-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude Sonnet 4.5".into(),
                }],
                default_model: "claude-sonnet-4-5".into(),
                capabilities: None,
            })
            .unwrap();

        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-openai".into()),
                name: "OpenAI Mock".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: Some("sk-oai-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let deepseek = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-deepseek".into()),
                name: "DeepSeek Mock".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: Some("sk-ds-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "deepseek-chat".into(),
                    label: "DeepSeek V3".into(),
                }],
                default_model: "deepseek-chat".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: Some("多协议连续切换联调".into()),
                scope_label: None,
                provider_id: Some(claude.id.clone()),
                model_id: Some("claude-sonnet-4-5".into()),
                ..Default::default()
            })
            .unwrap();

        // Turn 1: Claude
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c1".into(),
                text: "第一问：请给出网关架构草案".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

        // Switch to GPT
        let sw1 = rt
            .select_model(SelectModelInput {
                thread_id: thread.id.clone(),
                provider_id: gpt.id.clone(),
                model_id: "gpt-5.4".into(),
                reasoning_effort: None,
                approval_mode: None,
            })
            .unwrap();
        assert!(sw1.applied_immediately);

        // Turn 2: GPT
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c2".into(),
                text: "第二问：请补充高可用故障切换".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

        // Switch to DeepSeek
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: deepseek.id.clone(),
            model_id: "deepseek-chat".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();

        // Turn 3: DeepSeek
        let StartTurnOutcome::Started { turn: t3, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c3".into(),
                text: "第三问：给出连接池压测阈值".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

        // Switch BACK to Claude
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: claude.id.clone(),
            model_id: "claude-sonnet-4-5".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();

        // Turn 4: Claude again
        let StartTurnOutcome::Started { turn: t4, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c4".into(),
                text: "第四问：汇总三轮结论".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t4.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        let requests = captured.lock().unwrap();
        assert_eq!(requests.len(), 4);

        // Verify Turn 1..4 request paths and headers
        assert_eq!(requests[0].path, "/v1/messages");
        assert_eq!(requests[1].path, "/v1/responses");
        assert_eq!(requests[2].path, "/v1/chat/completions");
        assert_eq!(requests[3].path, "/v1/messages");
        assert_eq!(requests[0].headers.get("x-api-key").map(String::as_str), Some("sk-ant-mock"));
        assert_eq!(
            requests[0].headers.get("anthropic-version").map(String::as_str),
            Some("2023-06-01")
        );

        // Verify Turn 2 (GPT): contains portable history, NO Anthropic thinking/signature, NO previous_response_id
        let gpt_body_str = serde_json::to_string(&requests[1].body).unwrap();
        assert!(gpt_body_str.contains("第一轮来自Claude的架构建议。"));
        assert!(!gpt_body_str.contains("Claude私密签名思考内容"));
        assert!(!gpt_body_str.contains("sig_claude_secret_001"));
        assert!(requests[1].body.get("previous_response_id").is_none());

        // Verify Turn 3 (DeepSeek): contains portable history from Claude & GPT, NO previous_response_id, NO thinking
        let ds_body_str = serde_json::to_string(&requests[2].body).unwrap();
        assert!(ds_body_str.contains("第一轮来自Claude的架构建议。"));
        assert!(ds_body_str.contains("第二轮来自GPT的补充方案。"));
        assert!(!ds_body_str.contains("previous_response_id"));
        assert!(!ds_body_str.contains("resp_openai_002"));
        assert!(!ds_body_str.contains("Claude私密签名思考内容"));

        // Verify Turn 4 (Back to Claude): new segment after foreign turns -> NO stale Turn 1 thinking block, valid alternating roles!
        let claude4_str = serde_json::to_string(&requests[3].body).unwrap();
        assert!(claude4_str.contains("第三轮来自DeepSeek的压测参数。"));
        assert!(!claude4_str.contains("Claude私密签名思考内容"));
        assert!(!claude4_str.contains("sig_claude_secret_001"));
        assert!(!claude4_str.contains("DeepSeek内部推理不外泄"));
        let msgs = requests[3].body["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 7); // U1, A1, U2, A2, U3, A3, U4
        for (idx, m) in msgs.iter().enumerate() {
            let expected_role = if idx % 2 == 0 { "user" } else { "assistant" };
            assert_eq!(m["role"].as_str(), Some(expected_role));
        }

        // Verify portable items in final ThreadSnapshot are 100% preserved
        let final_snap = rt.open_thread(&thread.id).unwrap();
        let assistant_replies: Vec<&str> = final_snap
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            assistant_replies,
            vec![
                "第一轮来自Claude的架构建议。",
                "第二轮来自GPT的补充方案。",
                "第三轮来自DeepSeek的压测参数。",
                "第四轮回到Claude完成最终收敛。",
            ]
        );
    }

    #[tokio::test]
    async fn test_3_truncated_tool_json_never_executes_and_user_interrupt_cleanly_stops() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Request 1: Tool call arguments cut off mid-JSON without [DONE] or finish_reason
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let partial_tool = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_half\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf\"}}]}}]}\n\n";
                sock.write_all(partial_tool.as_bytes()).await.unwrap();
                sock.flush().await.unwrap();
                // Drop TCP socket abruptly!
            }

            // Request 2: Slow stream cancelled mid-way by user interrupt_turn + pending model switch
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                sock.write_all(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\xAD\xA3\xE5\x9C\xA8\xE8\xBE\x93\xE5\x87\xBA\xE5\x89\x8D\xE5\x8D\x8A\xE6\xAE\xB5\"}}]}\n\n",
                )
                .await
                .unwrap();
                sock.flush().await.unwrap();
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("local-tool-mock".into()),
                name: "Local Tool Mock".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![
                    ModelOption {
                        id: "m1".into(),
                        label: "Model 1".into(),
                    },
                    ModelOption {
                        id: "m2".into(),
                        label: "Model 2".into(),
                    },
                ],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id.clone()),
                model_id: Some("m1".into()),
                ..Default::default()
            })
            .unwrap();

        // Subtest A: Disconnected mid-JSON tool call
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-trunc-tool".into(),
                text: "读取配置".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        let done_1 = rt.wait_for_turn(&t1.id).await.unwrap();
        assert_eq!(done_1.status, TurnStatus::Interrupted);
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        // Subtest B: Mid-stream model switch (next-turn pending) + interrupt_turn
        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-cancel".into(),
                text: "开始长输出".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };

        // Wait until first delta arrives
        loop {
            if let Ok(ev) = rx.recv().await {
                if matches!(ev.payload, RuntimeEventPayload::AssistantDelta { .. }) {
                    break;
                }
            }
        }

        // Switch model while turn is still streaming -> pending_model_switch
        let sw = rt
            .select_model(SelectModelInput {
                thread_id: thread.id.clone(),
                provider_id: p.id.clone(),
                model_id: "m2".into(),
                reasoning_effort: None,
                approval_mode: None,
            })
            .unwrap();
        assert!(!sw.applied_immediately);
        assert_eq!(
            sw.snapshot.pending_model_switch.as_ref().map(|s| s.model_id.as_str()),
            Some("m2")
        );

        // Interrupt turn
        rt.interrupt_turn(&thread.id).unwrap();
        let done_2 = rt.wait_for_turn(&t2.id).await.unwrap();
        assert_eq!(done_2.status, TurnStatus::Cancelled);

        let snap = rt.open_thread(&thread.id).unwrap();
        assert_eq!(snap.active_model_id, "m2");
        assert!(snap.pending_model_switch.is_none());
        let last_assistant = snap
            .items
            .iter()
            .rev()
            .find_map(|it| match it {
                ConversationItem::AssistantMessage {
                    text,
                    streaming,
                    interrupted,
                    ..
                } => Some((text.as_str(), *streaming, *interrupted)),
                _ => None,
            })
            .unwrap();
        assert_eq!(last_assistant, ("正在输出前半段", false, true));

        server.abort();
    }

    #[tokio::test]
    async fn test_4_crash_recovery_reconciles_running_turns_and_operations_without_replay() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("sudex-crash.sqlite3");
        let secrets = Arc::new(MemorySecretStore::new());

        {
            let mut store = HistoryStore::open(&db_path, secrets.as_ref(), 1_000).unwrap();
            store
                .create_thread(
                    "th-1",
                    "崩溃恢复测试",
                    None,
                    None,
                    "ollama",
                    "qwen2.5-coder:14b",
                    "seg-1",
                    ReasoningEffort::Auto,
                    ApprovalMode::ConfirmWrites,
                    None,
                    1_000,
                )
                .unwrap();
            store
                .insert_turn(
                    &TurnRecord {
                        id: "turn-crash-1".into(),
                        thread_id: "th-1".into(),
                        client_command_id: "cmd-1".into(),
                        provider_id: "ollama".into(),
                        model_id: "qwen2.5-coder:14b".into(),
                        status: TurnStatus::Running,
                        error: None,
                        started_at: 1_010,
                        finished_at: None,
                    },
                    "seg-1",
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::AssistantMessage {
                        id: "item-stream-1".into(),
                        turn_id: "turn-crash-1".into(),
                        text: "生成到一半的回复".into(),
                        reasoning_text: None,
                        provider_id: "ollama".into(),
                        model_id: "qwen2.5-coder:14b".into(),
                        streaming: true,
                        interrupted: false,
                        usage: None,
                        created_at: 1_015,
                    },
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::Action {
                        id: "item-act-1".into(),
                        turn_id: "turn-crash-1".into(),
                        assistant_item_id: Some("item-stream-1".into()),
                        tool_call_id: "tc-1".into(),
                        tool_name: None,
                        arguments_json: None,
                        verb: "重启服务".into(),
                        target_label: "nginx.service".into(),
                        detail: Some("正在执行 systemctl reload".into()),
                        output_text: None,
                        diff_preview: None,
                        exit_code: None,
                        state: ActionState::Running,
                        operation_id: Some("op-1".into()),
                        artifact_ref: None,
                        undo_token: None,
                        undone: false,
                        created_at: 1_020,
                    },
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::Approval {
                        id: "item-app-1".into(),
                        turn_id: "turn-crash-1".into(),
                        approval_id: "approval-crash-1".into(),
                        title: "确认修改配置".into(),
                        scope_label: "nginx.conf".into(),
                        steps: vec!["写入配置".into()],
                        plan_digest: "digest-1".into(),
                        diff_preview: None,
                        suggested_prefix: None,
                        decision: None,
                        cancelled: false,
                        created_at: 1_025,
                    },
                )
                .unwrap();
            store
                .upsert_operation(
                    "op-1",
                    "th-1",
                    "turn-crash-1",
                    "item-act-1",
                    OperationState::Running,
                    None,
                    1_020,
                )
                .unwrap();
        }

        // Reopen via SuDexRuntime — no HTTP server running anywhere, must recover purely locally
        let rt = SuDexRuntime::open(&db_path, secrets, Arc::new(NoopToolProvider)).unwrap();
        let snap = rt.open_thread("th-1").unwrap();
        assert_eq!(snap.turns.len(), 1);
        assert_eq!(snap.turns[0].status, TurnStatus::Interrupted);

        let recovered_msg = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::AssistantMessage {
                    id,
                    streaming,
                    interrupted,
                    text,
                    ..
                } if id == "item-stream-1" => Some((*streaming, *interrupted, text.as_str())),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_msg, (false, true, "生成到一半的回复"));

        let recovered_approval_cancelled = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Approval {
                    id,
                    decision,
                    cancelled,
                    ..
                } if id == "item-app-1" => Some((decision.is_none(), *cancelled)),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_approval_cancelled, (true, true));

        let recovered_action = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Action {
                    id, state, detail, ..
                } if id == "item-act-1" => Some((*state, detail.as_deref().unwrap_or(""))),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_action.0, ActionState::Unknown);
        assert!(recovered_action.1.contains("上次运行中断，结果待核实"));
    }

    #[test]
    fn test_5_sqlite_chinese_short_and_long_queries_and_private_continuation_isolation() {
        let secrets = MemorySecretStore::new();
        let mut store = HistoryStore::open_in_memory(&secrets, 10_000).unwrap();

        store
            .create_thread(
                "th-a",
                "网关证书与端口排查",
                Some("SuTerm"),
                None,
                "openai",
                "gpt-5.4",
                "seg-a",
                ReasoningEffort::Auto,
                ApprovalMode::ConfirmWrites,
                None,
                10_000,
            )
            .unwrap();
        store
            .upsert_item(
                "th-a",
                &ConversationItem::UserMessage {
                    id: "msg-u1".into(),
                    turn_id: "t-1".into(),
                    text: "帮我检查反向代理配置以及 443 端口的 TLS 证书有效期".into(),
                    context_label: None,
                    referenced_files: Vec::new(),
                    attachments: Vec::new(),
                    text_attachments: Vec::new(),
                    created_at: 10_010,
                },
            )
            .unwrap();
        store
            .upsert_item(
                "th-a",
                &ConversationItem::AssistantMessage {
                    id: "msg-a1".into(),
                    turn_id: "t-1".into(),
                    text: "已定位死锁原因：互斥锁顺序反转，同时采样率 100%命中 阈值且包含 user_token_key 字段。".into(),
                    reasoning_text: Some("思考过程私有令牌翡翠词绝不可进检索索引".into()),
                    provider_id: "openai".into(),
                    model_id: "gpt-5.4".into(),
                    streaming: false,
                    interrupted: false,
                    created_at: 10_020,
                    usage: None,
                },
            )
            .unwrap();

        // Store private continuation blocks that MUST NEVER appear in search results
        store
            .insert_continuation(&StoredContinuation {
                id: "cont-secret-1".into(),
                thread_id: "th-a".into(),
                turn_id: "t-1".into(),
                assistant_item_id: Some("msg-a1".into()),
                segment_id: "seg-a".into(),
                provider_id: "anthropic".into(),
                endpoint: "https://api.anthropic.com/v1/messages".into(),
                protocol: WireProtocol::AnthropicMessages,
                model_id: "claude-sonnet-4-5".into(),
                adapter_version: ADAPTER_VERSION.into(),
                history_prefix_hash: "abc".into(),
                data: ContinuationData {
                    response_id: Some("resp_secret_id".into()),
                    reasoning_items: Vec::new(),
                    anthropic_thinking: vec![crate::context::AnthropicThinkingBlock {
                        thinking: "绝密内部签名推理琥珀词".into(),
                        signature: "sig_secret".into(),
                    }],
                    reasoning_content: Some("绝密思维链珊瑚词".into()),
                    ..Default::default()
                },
                created_at: 10_025,
            })
            .unwrap();

        // 1-char Chinese query ("锁") -> SubstringFallback
        let r_1 = store.search_history("锁", 20).unwrap();
        assert_eq!(r_1.match_strategy, SearchStrategy::SubstringFallback);
        assert_eq!(r_1.hits.len(), 1);
        assert_eq!(r_1.hits[0].item_id.as_deref(), Some("msg-a1"));
        assert!(r_1.hits[0].snippet.contains("锁"));

        // 2-char Chinese queries ("证书", "端口") -> SubstringFallback
        let r_2a = store.search_history("证书", 20).unwrap();
        assert_eq!(r_2a.match_strategy, SearchStrategy::SubstringFallback);
        assert_eq!(r_2a.hits[0].item_id.as_deref(), Some("msg-u1"));
        assert!(r_2a.hits[0].snippet.contains("证书"));

        let r_2b = store.search_history("端口", 20).unwrap();
        assert_eq!(r_2b.hits[0].item_id.as_deref(), Some("msg-u1"));

        // 3+ char Chinese query ("反向代理配置") -> Fts5Trigram
        let r_3 = store.search_history("反向代理配置", 20).unwrap();
        assert_eq!(r_3.match_strategy, SearchStrategy::Fts5Trigram);
        assert_eq!(r_3.hits.len(), 1);
        assert_eq!(r_3.hits[0].item_id.as_deref(), Some("msg-u1"));
        assert!(r_3.hits[0].snippet.contains("反向代理配置"));

        // Special characters `%` and `_` must match literally, not as SQL LIKE wildcards
        let r_pct = store.search_history("100%命中", 20).unwrap();
        assert_eq!(r_pct.hits.len(), 1);
        assert_eq!(r_pct.hits[0].item_id.as_deref(), Some("msg-a1"));

        let r_pct_miss = store.search_history("99%命中", 20).unwrap();
        assert!(r_pct_miss.hits.is_empty());

        let r_under = store.search_history("user_token_key", 20).unwrap();
        assert_eq!(r_under.hits.len(), 1);
        assert_eq!(r_under.hits[0].item_id.as_deref(), Some("msg-a1"));

        let r_under_miss = store.search_history("userXtokenYkey", 20).unwrap();
        assert!(r_under_miss.hits.is_empty());

        // Private continuation blocks & reasoning_text must NEVER be searchable
        assert!(store.search_history("琥珀词", 20).unwrap().hits.is_empty());
        assert!(store.search_history("珊瑚词", 20).unwrap().hits.is_empty());
        assert!(store.search_history("翡翠词", 20).unwrap().hits.is_empty());
    }

    #[tokio::test]
    async fn test_6_local_loopback_to_public_provider_requires_one_time_consent() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            sock.write_all(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\x9C\xAC\xE5\x9C\xB0\xE6\xA8\xA1\xE5\x9E\x8B\xE5\x9B\x9E\xE5\xA4\x8D\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            )
            .await
            .unwrap();
        });

        let secrets = Arc::new(MemorySecretStore::new());
        secrets.set_api_key("openai", "sk-public-test").unwrap();
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

        let local_ollama = rt
            .save_provider(SaveProviderInput {
                id: Some("ollama".into()),
                name: "Ollama 本地".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "qwen2.5-coder:14b".into(),
                    label: "Qwen Local".into(),
                }],
                default_model: "qwen2.5-coder:14b".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(local_ollama.id),
                model_id: Some("qwen2.5-coder:14b".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "local-1".into(),
                text: "本地包含内网拓扑说明".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        // Switch to public cloud provider (`openai` -> https://api.openai.com/v1, external_consent_granted == false)
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: "openai".into(),
            model_id: "gpt-5.4".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();

        // First attempt MUST block before sending any network traffic!
        let blocked = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "pub-1".into(),
                text: "继续总结拓扑".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap();

        match blocked {
            StartTurnOutcome::DestinationConsentRequired {
                provider_id,
                endpoint,
                ..
            } => {
                assert_eq!(provider_id, "openai");
                assert_eq!(endpoint, "https://api.openai.com/v1");
            }
            other => panic!("expected DestinationConsentRequired, got {other:?}"),
        }

        // Grant consent -> provider flag becomes true
        let granted = rt.grant_external_destination("openai").unwrap();
        assert!(granted.external_consent_granted);
    }

    #[tokio::test]
    async fn test_7_stateless_openai_responses_sends_full_typed_history_and_store_false() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1: OpenAI Responses via Base URL (`/v1` -> `/v1/responses`)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"首轮GPT回复\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: Stateless mode (`store: false`) sends full typed history without `previous_response_id`
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"二轮GPT完整上下文回复\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("chain-gpt".into()),
                name: "Chain GPT".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: Some("sk-chain".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(gpt.id),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "chain-1".into(),
                text: "第一问".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        rt.wait_for_turn(&t1.id).await.unwrap();

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "chain-2".into(),
                text: "第二问".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        rt.wait_for_turn(&t2.id).await.unwrap();
        server.await.unwrap();

        let reqs = captured.lock().unwrap();
        assert_eq!(reqs[0].path, "/v1/responses");
        assert_eq!(reqs[1].path, "/v1/responses");
        assert_eq!(reqs[0].body["store"], false);
        assert_eq!(reqs[1].body["store"], false);
        assert!(reqs[0].body["instructions"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(reqs[0].body.get("previous_response_id").is_none());
        assert!(reqs[1].body.get("previous_response_id").is_none());
        let turn2_input = reqs[1].body["input"].as_array().unwrap();
        assert_eq!(turn2_input.len(), 3);
        assert_eq!(turn2_input[0]["content"][0]["type"], "input_text");
        assert_eq!(turn2_input[0]["content"][0]["text"], "第一问");
        assert_eq!(turn2_input[1]["content"][0]["type"], "output_text");
        assert_eq!(turn2_input[1]["content"][0]["text"], "首轮GPT回复");
        assert_eq!(turn2_input[2]["content"][0]["text"], "第二问");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn test_8_concurrent_start_turn_same_and_distinct_command_ids_are_atomic() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Serve two turns total (one for same-cmd test, one for distinct-cmd test)
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                tokio::time::sleep(Duration::from_millis(80)).await;
                sock.write_all(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
                )
                .await
                .unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("conc-local".into()),
                name: "Concurrent Local".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("m1".into()),
                ..Default::default()
            })
            .unwrap();

        // 1. Two concurrent calls with the EXACT SAME client_command_id -> 1 Started + 1 Deduplicated, 0 SQLite UNIQUE error
        let barrier1 = Arc::new(std::sync::Barrier::new(2));
        let rt_a = Arc::clone(&rt);
        let rt_b = Arc::clone(&rt);
        let th_a = th.id.clone();
        let th_b = th.id.clone();
        let b1_a = Arc::clone(&barrier1);
        let b1_b = Arc::clone(&barrier1);

        let (res_a, res_b) = tokio::join!(
            tokio::task::spawn_blocking(move || {
                b1_a.wait();
                rt_a.start_turn(StartTurnInput {
                    thread_id: th_a,
                    client_command_id: "same-cmd-1".into(),
                    text: "并发同幂等号".into(),
                    context_label: None,
                    reasoning_effort: None,
                    approval_mode: None,
                    ..Default::default()
                })
            }),
            tokio::task::spawn_blocking(move || {
                b1_b.wait();
                rt_b.start_turn(StartTurnInput {
                    thread_id: th_b,
                    client_command_id: "same-cmd-1".into(),
                    text: "并发同幂等号".into(),
                    context_label: None,
                    reasoning_effort: None,
                    approval_mode: None,
                    ..Default::default()
                })
            }),
        );

        let out_a = res_a.unwrap().unwrap();
        let out_b = res_b.unwrap().unwrap();
        let mut started_ids = Vec::new();
        let mut dedup_count = 0;
        for out in [out_a, out_b] {
            match out {
                StartTurnOutcome::Started { turn, .. } => started_ids.push(turn.id),
                StartTurnOutcome::Deduplicated { .. } => dedup_count += 1,
                other => panic!("unexpected outcome: {other:?}"),
            }
        }
        assert_eq!(started_ids.len(), 1);
        assert_eq!(dedup_count, 1);
        assert_eq!(
            rt.wait_for_turn(&started_ids[0]).await.unwrap().status,
            TurnStatus::Completed
        );

        // 2. Two concurrent calls with DIFFERENT client_command_ids -> 1 Started + 1 busy Err, 0 double-turn
        let barrier2 = Arc::new(std::sync::Barrier::new(2));
        let rt_c = Arc::clone(&rt);
        let rt_d = Arc::clone(&rt);
        let th_c = th.id.clone();
        let th_d = th.id.clone();
        let b2_c = Arc::clone(&barrier2);
        let b2_d = Arc::clone(&barrier2);

        let (res_c, res_d) = tokio::join!(
            tokio::task::spawn_blocking(move || {
                b2_c.wait();
                rt_c.start_turn(StartTurnInput {
                    thread_id: th_c,
                    client_command_id: "diff-cmd-1".into(),
                    text: "请求 A".into(),
                    context_label: None,
                    reasoning_effort: None,
                    approval_mode: None,
                    ..Default::default()
                })
            }),
            tokio::task::spawn_blocking(move || {
                b2_d.wait();
                rt_d.start_turn(StartTurnInput {
                    thread_id: th_d,
                    client_command_id: "diff-cmd-2".into(),
                    text: "请求 B".into(),
                    context_label: None,
                    reasoning_effort: None,
                    approval_mode: None,
                    ..Default::default()
                })
            }),
        );

        let out_c = res_c.unwrap();
        let out_d = res_d.unwrap();
        assert_eq!(usize::from(out_c.is_ok()) + usize::from(out_d.is_ok()), 1);
        assert_eq!(usize::from(out_c.is_err()) + usize::from(out_d.is_err()), 1);

        let winning_turn = match (out_c, out_d) {
            (Ok(StartTurnOutcome::Started { turn, .. }), Err(msg))
            | (Err(msg), Ok(StartTurnOutcome::Started { turn, .. })) => {
                assert!(msg.contains("当前对话正在生成中"));
                turn
            }
            other => panic!("expected 1 Started and 1 busy Err, got {other:?}"),
        };

        assert_eq!(
            rt.wait_for_turn(&winning_turn.id).await.unwrap().status,
            TurnStatus::Completed
        );
        let snap = rt.open_thread(&th.id).unwrap();
        assert_eq!(snap.turns.len(), 2);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn test_9_openai_responses_tool_turn_clears_unclosed_response_id_and_preserves_action_in_next_turn() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1 Step 1: OpenAI Responses emits a function_call -> executed locally into ConversationItem::Action
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"\"}}\n\n",
                    "event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_1\",\"delta\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}\n\n",
                    "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 1 Step 2: Multi-step loop feeds function_call + function_call_output back to close the tool turn
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"配置已读取：监听 443 SSL。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: Next user turn MUST NOT pass bare previous_response_id and MUST preserve aligned tool history
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"已结合配置给出优化方案。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("oai-tool".into()),
                name: "OpenAI Tool".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: Some("sk-oai".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(gpt.id),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "oai-t1".into(),
                text: "检查 app.conf".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 1);

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "oai-t2".into(),
                text: "现在根据结果分析".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        let reqs = captured.lock().unwrap();
        assert_eq!(reqs.len(), 3);
        assert!(reqs[1].body.get("previous_response_id").is_none());
        let step2_input_str = serde_json::to_string(&reqs[1].body["input"]).unwrap();
        assert!(step2_input_str.contains("function_call_output"));
        assert!(step2_input_str.contains("listen 443 ssl"));

        assert!(reqs[2].body.get("previous_response_id").is_none());
        let turn2_body_str = serde_json::to_string(&reqs[2].body["input"]).unwrap();
        assert!(turn2_body_str.contains("/etc/nginx/conf.d/app.conf"));
        assert!(turn2_body_str.contains("listen 443 ssl"));
    }

    #[test]
    fn overwriting_streamed_text_with_a_notice_clears_its_fts_entry() {
        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let thread = rt.create_thread(CreateThreadInput::default()).unwrap();
        let mut state = rt.state.lock().unwrap();
        let item = ConversationItem::AssistantMessage {
            id: "draft".into(),
            turn_id: "turn".into(),
            text: "discarded-draft-key".into(),
            provider_id: thread.active_provider_id,
            model_id: thread.active_model_id,
            reasoning_text: None,
            streaming: true,
            interrupted: false,
            usage: None,
            created_at: 1,
        };
        state.store.upsert_item(&thread.id, &item).unwrap();
        assert_eq!(
            state
                .store
                .search_history("discarded-draft-key", 5)
                .unwrap()
                .hits
                .len(),
            1
        );
        let notice = ConversationItem::SystemNotice {
            id: item.id().into(),
            turn_id: Some("turn".into()),
            text: "[输出长度复验] 重试".into(),
            tone: NoticeTone::Warning,
            created_at: 1,
        };
        state.store.upsert_item(&thread.id, &notice).unwrap();
        assert!(state
            .store
            .search_history("discarded-draft-key", 5)
            .unwrap()
            .hits
            .is_empty());
    }

    #[tokio::test]
    async fn test_10_truncated_finish_reason_length_and_anthropic_max_tokens_never_execute_tools() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. Chat Completions with finish_reason: "length" and empty/partial tool_calls
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"partial reply\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_len\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"\"}}]},\"finish_reason\":\"length\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                assert!(req.body["messages"].to_string().contains(context::LENGTH_REMINDER));
                write_sse_headers(&mut sock).await;
                sock.write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
            }
            // A second length limit ends the turn.
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_trunc_1\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_trunc\",\"name\":\"inspect_nginx\",\"input\":{}}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let chat_prov = rt
            .save_provider(SaveProviderInput {
                id: Some("trunc-chat".into()),
                name: "Trunc Chat".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let ant_prov = rt
            .save_provider(SaveProviderInput {
                id: Some("trunc-ant".into()),
                name: "Trunc Anthropic".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: Some("sk-ant".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude".into(),
                }],
                default_model: "claude-sonnet-4-5".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(chat_prov.id),
                model_id: Some("m1".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "len-1".into(),
                text: "触发 length 截断".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            rt.wait_for_turn(&t1.id).await.unwrap().status,
            TurnStatus::Completed
        );
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        let recovered = rt.open_thread(&th.id).unwrap();
        let assistants: Vec<_> = recovered.items.iter().filter_map(|item| match item {
            ConversationItem::AssistantMessage { text, interrupted, streaming, .. } =>
                Some((text.as_str(), *interrupted, *streaming)),
            _ => None,
        }).collect();
        assert_eq!(assistants, [("done", false, false)]);
        assert_eq!(recovered.items.iter().filter(|item| matches!(item,
            ConversationItem::SystemNotice { text, .. } if text.starts_with(context::LENGTH_REMINDER))).count(), 1);

        rt.select_model(SelectModelInput {
            thread_id: th.id.clone(),
            provider_id: ant_prov.id,
            model_id: "claude-sonnet-4-5".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "max-tok-1".into(),
                text: "触发 max_tokens 截断".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            rt.wait_for_turn(&t2.id).await.unwrap().status,
            TurnStatus::Interrupted
        );
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        let stopped = rt.open_thread(&th.id).unwrap();
        assert_eq!(stopped.items.iter().filter(|item| matches!(item,
            ConversationItem::AssistantMessage { interrupted: true, .. })).count(), 1);

        server.await.unwrap();
    }

    #[tokio::test]
    async fn test_11_interrupt_during_approval_cancels_approval_and_sibling_tools_and_blocks_workspace_switch() {
        struct ApprovalMockToolProvider;

        impl ToolProvider for ApprovalMockToolProvider {
            fn tools(&self) -> Vec<ToolSpec> {
                vec![ToolSpec {
                    name: "file_edit".into(),
                    description: "Edit file".into(),
                    input_schema: json!({"type": "object"}),
                }]
            }

            fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
                Ok(WorkspaceInfo {
                    root_path,
                    display_name: Some("MockWS".into()),
                    is_git_repo: true,
                    git_branch: None,
                    has_sukit_skill: false,
                    has_sukit_checker: false,
                    recent_workspaces: Vec::new(),
                })
            }

            fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
                let target = call
                    .arguments
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                Box::pin(async move {
                    Ok(PreparedAction {
                        verb: "修改文件".into(),
                        target_label: target.clone(),
                        detail: Some("+1 / -0 行".into()),
                        requires_approval: true,
                        approval_category: Some("file_edit".into()),
                        approval_title: Some(format!("确认修改 {target}")),
                        approval_steps: vec![format!("写入 {target}")],
                        plan_digest: Some("digest-fixed".into()),
                        diff_preview: Some("@@ -1 +1,2 @@".into()),
                    })
                })
            }

            fn execute<'a>(
                &'a self,
                _call: &'a ToolCallRequest,
                _permit: ExecutionPermit,
                _cancel_rx: &'a mut watch::Receiver<bool>,
            ) -> BoxToolFuture<'a, ToolExecutionOutput> {
                Box::pin(async {
                    panic!("execute must never run when turn is interrupted at approval");
                })
            }

            fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Unknown) })
            }

            fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Turn 1: emits TWO parallel file_edit calls -> first pauses at Approval -> interrupted!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_app_cancel\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_1\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"a.tsx\\\"}\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_2\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"b.tsx\\\"}\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: after interrupt_turn, user can immediately send a fresh prompt cleanly!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let msgs = req.body["messages"].as_array().unwrap();
                // Both cancelled tool_use calls from Turn 1 are closed with is_error=true tool_results!
                assert_eq!(msgs[1]["role"], "assistant");
                assert_eq!(msgs[1]["content"].as_array().unwrap().len(), 2);
                assert_eq!(msgs[2]["role"], "user");
                assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
                assert_eq!(msgs[2]["content"][0]["is_error"], true);
                assert_eq!(msgs[2]["content"][1]["type"], "tool_result");
                assert_eq!(msgs[2]["content"][1]["is_error"], true);

                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_next_ok\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"已恢复正常对话。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::new(ApprovalMockToolProvider) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("ant-cancel-test".into()),
                name: "Claude Cancel Test".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude".into(),
                    label: "Claude".into(),
                }],
                default_model: "claude".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("claude".into()),
                ..Default::default()
            })
            .unwrap();

        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-app-cancel-1".into(),
                text: "同时编辑两个文件".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };

        // Wait until first Approval item arrives
        loop {
            let ev = rx.recv().await.unwrap();
            if matches!(
                ev.payload,
                RuntimeEventPayload::ItemUpserted {
                    item: ConversationItem::Approval {
                        decision: None,
                        cancelled: false,
                        ..
                    }
                }
            ) {
                break;
            }
        }

        // Switching workspace while turn is awaiting approval MUST be blocked (P1-2)!
        let ws_switch_err = rt
            .set_workspace(SetWorkspaceInput {
                root_path: Some("D:\\OtherWorkspace".into()),
            })
            .unwrap_err();
        assert!(ws_switch_err.contains("等待审批") || ws_switch_err.contains("正在运行"));

        // Click Stop (`interrupt_turn`) while awaiting approval (P0-1)!
        rt.interrupt_turn(&th.id).unwrap();
        let finished_t1 = rt.wait_for_turn(&t1.id).await.unwrap();
        assert_eq!(finished_t1.status, TurnStatus::Cancelled);

        let snap_after_cancel = rt.open_thread(&th.id).unwrap();
        // Approval must be marked cancelled=true!
        let app_cancelled = snap_after_cancel
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Approval {
                    decision,
                    cancelled,
                    ..
                } => Some((decision.is_none(), *cancelled)),
                _ => None,
            })
            .unwrap();
        assert_eq!(app_cancelled, (true, true));

        // Both tu_1 and tu_2 Actions must be Cancelled!
        let cancelled_actions: Vec<_> = snap_after_cancel
            .items
            .iter()
            .filter(|it| {
                matches!(
                    it,
                    ConversationItem::Action {
                        state: ActionState::Cancelled,
                        ..
                    }
                )
            })
            .collect();
        assert_eq!(cancelled_actions.len(), 2);

        // Workspace switch now succeeds once turn is stopped!
        rt.set_workspace(SetWorkspaceInput {
            root_path: Some("D:\\CleanWorkspace".into()),
        })
        .unwrap();

        // Next user turn immediately starts and completes cleanly with 0 protocol errors!
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-app-cancel-2".into(),
                text: "继续对话".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        let finished_t2 = rt.wait_for_turn(&t2.id).await.unwrap();
        if let Err(join_err) = server.await {
            panic!("mock server panicked: {join_err:?} | t2 error: {:?}", finished_t2.error);
        }
        assert_eq!(
            finished_t2.status,
            TurnStatus::Completed,
            "t2 error: {:?}",
            finished_t2.error
        );
    }

    #[tokio::test]
    async fn test_12_http_redirect_307_is_never_followed() {
        use std::sync::atomic::AtomicBool;
        let target_hit = Arc::new(AtomicBool::new(false));
        let target_hit_clone = Arc::clone(&target_hit);

        let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if target_listener.accept().await.is_ok() {
                target_hit_clone.store(true, Ordering::SeqCst);
            }
        });

        let redirect_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let redirect_addr = redirect_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = redirect_listener.accept().await.unwrap();
            let _ = read_http_request(&mut s).await;
            let resp = format!(
                "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target_addr}/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("loop-redirect".into()),
                name: "Loop Redirect".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{redirect_addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![sudex_protocol::ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();
        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("m1".into()),
                ..Default::default()
            })
            .unwrap();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id,
                client_command_id: "cmd-redir-307".into(),
                text: "测试重定向拦截".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected started");
        };

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Failed);
        assert!(done.error.unwrap_or_default().contains("307"));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !target_hit.load(Ordering::SeqCst),
            "HTTP client must never follow 307 redirects"
        );
    }

    #[tokio::test]
    async fn test_13_responses_reasoning_stream_effort_and_fts_exclusion() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_r1\"}}\n\n",
                "event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"先分析需求：\"}\n\n",
                "event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"专属推理暗语青金石\"}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"最终公开答复内容\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_r1\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("codex-relay".into()),
                name: "Codex Relay".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: Some("sk-relay".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(p.id),
                model_id: Some("gpt-5.4".into()),
                reasoning_effort: Some(ReasoningEffort::High),
                ..Default::default()
            })
            .unwrap();

        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-reasoning-1".into(),
                text: "请规划重构方案".into(),
                context_label: None,
                reasoning_effort: Some(ReasoningEffort::Xhigh),
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };

        let mut saw_reasoning_delta = false;
        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        while let Ok(ev) = rx.try_recv() {
            if matches!(ev.payload, RuntimeEventPayload::AssistantReasoningDelta { .. }) {
                saw_reasoning_delta = true;
            }
        }
        server.await.unwrap();

        assert!(saw_reasoning_delta);
        let reqs = captured.lock().unwrap();
        assert_eq!(reqs[0].path, "/v1/responses");
        assert_eq!(reqs[0].body["reasoning"]["effort"], "xhigh");
        assert_eq!(reqs[0].body["store"], false);

        let snap = rt.open_thread(&th.id).unwrap();
        assert_eq!(snap.reasoning_effort, ReasoningEffort::Xhigh);
        let asst = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::AssistantMessage {
                    text,
                    reasoning_text,
                    ..
                } => Some((text.as_str(), reasoning_text.as_deref())),
                _ => None,
            })
            .unwrap();
        assert_eq!(asst.0, "最终公开答复内容");
        assert_eq!(asst.1, Some("先分析需求：专属推理暗语青金石"));

        // Reasoning text MUST NEVER appear in history search
        assert!(rt.search_history("青金石").unwrap().hits.is_empty());
        assert!(!rt.search_history("公开答复").unwrap().hits.is_empty());
    }

    #[tokio::test]
    async fn test_14_draft_probe_model_fetch_and_clear_empty_404_diagnostics() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // 1. GET /v1/models
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                let body = r#"{"data":[{"id":"gpt-5.4"},{"id":"gpt-5.4-mini"}]}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 2. POST /v1/responses (draft test succeeds with stored vault key + default model)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                sock.write_all(b"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"ok\"}}\n\n").await.unwrap();
            }
            // 3. POST /v1/responses returns empty 404 -> actionable Chinese error
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        secrets.set_api_key("openai", "sk-vault-saved-key").unwrap();
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

        // 1) Fetch models directly from unsaved draft Base URL (falling back to vault key for `openai`)
        let fetched = rt
            .fetch_provider_models(FetchProviderModelsInput {
                provider_id: Some("openai".into()),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: None,
                clear_api_key: false,
            })
            .await
            .unwrap();
        assert_eq!(fetched.models.len(), 2);
        assert_eq!(fetched.models[0].id, "gpt-5.4");
        assert!(fetched.resolved_url.ends_with("/v1/models"));

        // 2) Test unsaved draft directly (no save_provider needed!)
        let draft_ok = rt
            .test_provider_draft(TestProviderDraftInput {
                provider_id: Some("openai".into()),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: None,
                clear_api_key: false,
                model_id: Some("gpt-5.4-mini".into()),
            })
            .await
            .unwrap();
        assert!(draft_ok.ok, "unexpected failure: {}", draft_ok.message);
        assert!(draft_ok.resolved_url.as_deref().unwrap().ends_with("/v1/responses"));

        // 3) Empty HTTP 404 returns clear Chinese diagnosis
        let draft_404 = rt
            .test_provider_draft(TestProviderDraftInput {
                provider_id: None,
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: Some("sk-inline".into()),
                clear_api_key: false,
                model_id: Some("gpt-5.4".into()),
            })
            .await
            .unwrap();
        assert!(!draft_404.ok);
        assert!(draft_404.message.contains("HTTP 404"));
        assert!(draft_404.message.contains("服务端未返回正文"));
        assert!(draft_404.message.contains("/v1/responses"));
        assert!(!draft_404.message.contains("sk-inline"));

        server.await.unwrap();
        let reqs = captured.lock().unwrap();
        assert_eq!(reqs[0].path, "/v1/models");
        assert_eq!(
            reqs[0].headers.get("authorization").map(String::as_str),
            Some("Bearer sk-vault-saved-key")
        );
        assert_eq!(reqs[1].path, "/v1/responses");
        assert_eq!(reqs[1].body["model"], "gpt-5.4-mini");
        assert!(reqs[1].body.get("max_output_tokens").is_none());
        assert_eq!(reqs[1].body["store"], false);
    }

    #[test]
    fn test_15_shared_providers_file_syncs_across_runtimes_and_imports_codex_readonly() {
        let dir = tempfile::tempdir().unwrap();
        let db1 = dir.path().join("app1.sqlite3");
        let db2 = dir.path().join("app2.sqlite3");
        let shared = dir.path().join("SuDex").join("providers-v1.json");
        let secrets = Arc::new(MemorySecretStore::new());

        let rt1 = SuDexRuntime::open_with_shared_providers(
            &db1,
            Some(&shared),
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
            Arc::new(NoopToolProvider),
        )
        .unwrap();
        let rt2 = SuDexRuntime::open_with_shared_providers(
            &db2,
            Some(&shared),
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
            Arc::new(NoopToolProvider),
        )
        .unwrap();

        // Save custom provider on rt1 -> immediately visible on rt2 via shared providers-v1.json!
        rt1.save_provider(SaveProviderInput {
            id: Some("relay-shared".into()),
            name: "共享中转站".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://zzz.suyi92.com/v1".into(),
            api_key: Some("sk-super-secret-do-not-write-json".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

        let shared_raw = std::fs::read_to_string(&shared).unwrap();
        assert!(shared_raw.contains("https://zzz.suyi92.com/v1"));
        assert!(!shared_raw.contains("sk-super-secret-do-not-write-json"));

        let list2 = rt2.list_providers().unwrap();
        let synced = list2.iter().find(|p| p.id == "relay-shared").unwrap();
        assert_eq!(synced.name, "共享中转站");
        assert!(synced.has_api_key);

        // Read-only import from mocked ~/.codex directory
        let codex_dir = dir.path().join("codex-home");
        std::fs::create_dir_all(&codex_dir).unwrap();
        let cfg_raw = "model = \"gpt-5.4\"\nmodel_provider = \"relay\"\nmodel_reasoning_effort = \"high\"\n\n[model_providers.relay]\nname = \"Codex Relay\"\nbase_url = \"https://zzz.suyi92.com/v1\"\nwire_api = \"responses\"\n";
        let auth_raw = r#"{ "OPENAI_API_KEY": "sk-codex-readonly-key" }"#;
        std::fs::write(codex_dir.join("config.toml"), cfg_raw).unwrap();
        std::fs::write(codex_dir.join("auth.json"), auth_raw).unwrap();

        let imported = rt1.import_codex_config_from_dir(&codex_dir).unwrap();
        assert_eq!(imported.imported_count, 1);
        assert_eq!(imported.active_provider_id.as_deref(), Some("codex-relay"));
        assert_eq!(imported.reasoning_effort, Some(ReasoningEffort::High));
        assert!(!imported.message.contains("sk-codex-readonly-key"));
        assert_eq!(
            secrets
                .get_api_key("codex-relay")
                .unwrap()
                .unwrap()
                .as_str(),
            "sk-codex-readonly-key"
        );
        // Source files untouched & shared file still zero plaintext keys
        assert_eq!(
            std::fs::read_to_string(codex_dir.join("config.toml")).unwrap(),
            cfg_raw
        );
        assert!(!std::fs::read_to_string(&shared)
            .unwrap()
            .contains("sk-codex-readonly-key"));
        assert!(rt2
            .list_providers()
            .unwrap()
            .iter()
            .any(|p| p.id == "codex-relay"));
    }

    #[test]
    fn test_16_recent_workspaces_deduplicates_moves_to_top_and_caps_at_8() {
        struct SimpleWsTool(Mutex<Option<String>>);
        impl ToolProvider for SimpleWsTool {
            fn tools(&self) -> Vec<ToolSpec> {
                Vec::new()
            }
            fn workspace_info(&self) -> WorkspaceInfo {
                let root = self.0.lock().unwrap().clone();
                WorkspaceInfo {
                    display_name: root.clone(),
                    root_path: root,
                    ..Default::default()
                }
            }
            fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
                *self.0.lock().unwrap() = root_path.clone();
                Ok(WorkspaceInfo {
                    display_name: root_path.clone(),
                    root_path,
                    ..Default::default()
                })
            }
            fn prepare<'a>(&'a self, _c: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
                Box::pin(async { Err("noop".into()) })
            }
            fn execute<'a>(
                &'a self,
                _c: &'a ToolCallRequest,
                _p: ExecutionPermit,
                _r: &'a mut watch::Receiver<bool>,
            ) -> BoxToolFuture<'a, ToolExecutionOutput> {
                Box::pin(async { Err("noop".into()) })
            }
            fn query<'a>(&'a self, _o: &'a str) -> BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Unknown) })
            }
            fn cancel<'a>(&'a self, _o: &'a str) -> BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(SimpleWsTool(Mutex::new(None)))),
        )
        .unwrap();

        for i in 1..=10 {
            let ws = rt
                .set_workspace(SetWorkspaceInput {
                    root_path: Some(format!("D:\\Projects\\Repo{i}")),
                })
                .unwrap();
            assert!(ws.recent_workspaces.len() <= 8);
        }
        let moved = rt
            .set_workspace(SetWorkspaceInput {
                root_path: Some("D:\\Projects\\Repo5".into()),
            })
            .unwrap();
        assert_eq!(moved.recent_workspaces.len(), 8);
        assert_eq!(moved.recent_workspaces[0], "D:\\Projects\\Repo5");
        assert_eq!(
            rt.get_workspace().recent_workspaces[0],
            "D:\\Projects\\Repo5"
        );
    }

    #[test]
    fn test_17_corrupt_shared_providers_recovers_gracefully_with_corrupt_backup() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("recover.sqlite3");
        let shared = dir.path().join("providers-v1.json");
        std::fs::write(&shared, "{ corrupt json !!!").unwrap();

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_with_shared_providers(
            &db,
            Some(&shared),
            secrets,
            Arc::new(NoopToolProvider),
        )
        .expect("corrupt providers-v1.json must NOT crash startup");

        // Startup quarantined the corrupt file and kept SQLite defaults usable
        let list = rt.list_providers().unwrap();
        assert!(!list.is_empty());
        assert!(!shared.exists());
        let has_corrupt_backup = || {
            std::fs::read_dir(dir.path())
                .unwrap()
                .filter_map(Result::ok)
                .any(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with("providers-v1.json.corrupt.")
                })
        };
        assert!(has_corrupt_backup());

        // Write an unsupported version file later -> list_providers and save_provider still recover
        std::fs::write(&shared, r#"{"version":99,"providers":[]}"#).unwrap();
        let list2 = rt.list_providers().unwrap();
        assert!(!list2.is_empty());

        std::fs::write(&shared, "not-json-at-all").unwrap();
        let saved = rt
            .save_provider(SaveProviderInput {
                id: Some("recovered-relay".into()),
                name: "恢复中转".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: "https://zzz.suyi92.com/v1".into(),
                api_key: Some("sk-recover-secret".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();
        assert_eq!(saved.id, "recovered-relay");
        assert!(shared.exists());
        let raw_shared = std::fs::read_to_string(&shared).unwrap();
        assert!(raw_shared.contains("recovered-relay"));
        assert!(!raw_shared.contains("sk-recover-secret"));
        assert!(has_corrupt_backup());
    }

    #[tokio::test]
    async fn test_18_delete_provider_blocks_active_turn_and_migrates_affected_threads() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut req = [0u8; 4096];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req).await;
                let _ = tokio::io::AsyncWriteExt::write_all(
                    &mut sock,
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
                )
                .await;
                // Hold stream open until test cancels
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let removable = rt
            .save_provider(SaveProviderInput {
                id: Some("removable-local".into()),
                name: "待删服务商".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "temp-model".into(),
                    label: "Temp Model".into(),
                }],
                default_model: "temp-model".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(removable.id.clone()),
                model_id: Some("temp-model".into()),
                ..Default::default()
            })
            .unwrap();

        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-del-guard".into(),
                text: "测试删除保护".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };

        // Deleting a provider with an active running turn MUST be rejected
        let del_err = rt.delete_provider(&removable.id).unwrap_err();
        assert!(del_err.contains("运行中"));

        // Stop the turn, wait for cancellation, then delete succeeds & migrates thread cleanly
        let _ = rt.interrupt_turn(&th.id).unwrap();
        let cancelled = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(cancelled.status, TurnStatus::Cancelled);
        server.abort();

        rt.delete_provider(&removable.id).unwrap();

        let migrated = rt.open_thread(&th.id).unwrap();
        assert_ne!(migrated.active_provider_id, removable.id);
        assert_ne!(migrated.active_model_id, "temp-model");
        assert!(migrated.pending_model_switch.is_none());

        // Verify a ThreadSummaryUpdated event was emitted for the migrated thread
        let mut saw_migrated_event = false;
        while let Ok(ev) = rx.try_recv() {
            if let RuntimeEventPayload::ThreadSummaryUpdated { summary } = ev.payload {
                if summary.id == th.id && summary.active_provider_id != removable.id {
                    saw_migrated_event = true;
                }
            }
        }
        assert!(saw_migrated_event);
    }

    #[tokio::test]
    async fn test_19_retry_after_pure_failed_turn_sends_single_user_prompt_and_draft_inline_key_does_not_verify() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured_retry_body: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));
        let cap_clone = Arc::clone(&captured_retry_body);

        let server = tokio::spawn(async move {
            // Request 1: pure failure (HTTP 404 empty body)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 8192];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut buf).await;
                tokio::io::AsyncWriteExt::write_all(
                    &mut sock,
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            }
            // Request 2: retry succeeds; capture JSON body to assert user message is NOT duplicated
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut raw = Vec::new();
                let mut tmp = [0u8; 4096];
                let mut content_len = 0usize;
                let mut header_end = None;
                loop {
                    let n = tokio::io::AsyncReadExt::read(&mut sock, &mut tmp)
                        .await
                        .unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&tmp[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let hdr = String::from_utf8_lossy(&raw[..pos]);
                            for line in hdr.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if raw.len() >= end + content_len {
                            break;
                        }
                    }
                }
                let body_slice = &raw[header_end.unwrap_or(0)..];
                *cap_clone.lock().unwrap() = serde_json::from_slice(body_slice).ok();

                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"重试成功\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_retry_ok\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
                );
                tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                    .await
                    .unwrap();
            }
            // Request 3: draft test with temporary inline api_key -> succeeds but must NOT mark saved provider verified
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 4096];
                let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut buf).await;
                let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\n";
                tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                    .await
                    .unwrap();
            }
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let prov = rt
            .save_provider(SaveProviderInput {
                id: Some("retry-oai".into()),
                name: "Retry OAI".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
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

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(prov.id.clone()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        // Turn 1 fails purely (HTTP 404)
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "retry-1".into(),
                text: "你好，只发一次".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let done1 = rt.wait_for_turn(&t1.id).await.unwrap();
        assert_eq!(done1.status, TurnStatus::Failed);

        // Turn 2 retries same prompt -> succeeds
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "retry-2".into(),
                text: "你好，只发一次".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let done2 = rt.wait_for_turn(&t2.id).await.unwrap();
        assert_eq!(done2.status, TurnStatus::Completed);

        // Verify Request 2 only sent ONE copy of the user prompt (no "你好\n\n你好" duplication!)
        let retry_body = captured_retry_body
            .lock()
            .unwrap()
            .clone()
            .expect("retry request body captured");
        let input_arr = retry_body["input"].as_array().unwrap();
        assert_eq!(input_arr.len(), 1);
        assert_eq!(input_arr[0]["content"][0]["text"], "你好，只发一次");

        // Test draft with an unsaved inline api_key -> must NOT set saved provider's verified_at
        let draft_inline = rt
            .test_provider_draft(TestProviderDraftInput {
                provider_id: Some(prov.id.clone()),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: Some("sk-unsaved-temp".into()),
                clear_api_key: false,
                model_id: Some("gpt-5.4".into()),
            })
            .await
            .unwrap();
        assert!(draft_inline.ok);
        assert!(draft_inline.verified_at.is_none());
        let saved_after = rt
            .list_providers()
            .unwrap()
            .into_iter()
            .find(|p| p.id == prov.id)
            .unwrap();
        assert!(saved_after.verified_at.is_none());

        server.await.unwrap();
    }

    #[tokio::test]
    async fn battle3_skills_prompt_presets_and_skill_read_end_to_end() {
        let ws = tempfile::TempDir::new().unwrap();
        let ext_dir = tempfile::TempDir::new().unwrap();
        let ext_path = ext_dir.path().join("extensions-v1.json");

        // Create workspace AGENTS.md and one project skill
        std::fs::write(ws.path().join("AGENTS.md"), "# 仓库规范\n严禁泄漏密钥。").unwrap();
        let skill_dir = ws.path().join(".claude/skills/mesh-check");
        std::fs::create_dir_all(&skill_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: mesh-check\ndescription: 网格质量检查工作流\n---\nSECRET_SKILL_BODY_ONLY_VIA_TOOL",
        )
        .unwrap();

        struct FixedWorkspaceToolProvider(PathBuf);
        impl ToolProvider for FixedWorkspaceToolProvider {
            fn tools(&self) -> Vec<ToolSpec> {
                Vec::new()
            }
            fn workspace_info(&self) -> WorkspaceInfo {
                WorkspaceInfo {
                    root_path: Some(self.0.to_string_lossy().to_string()),
                    display_name: Some("ws".into()),
                    ..Default::default()
                }
            }
            fn prepare<'a>(
                &'a self,
                call: &'a ToolCallRequest,
            ) -> crate::tools::BoxToolFuture<'a, PreparedAction> {
                let n = call.name.clone();
                Box::pin(async move { Err(format!("unexpected host tool {n}")) })
            }
            fn execute<'a>(
                &'a self,
                call: &'a ToolCallRequest,
                _permit: ExecutionPermit,
                _cancel_rx: &'a mut watch::Receiver<bool>,
            ) -> crate::tools::BoxToolFuture<'a, ToolExecutionOutput> {
                let n = call.name.clone();
                Box::pin(async move { Err(format!("unexpected host tool {n}")) })
            }
            fn query<'a>(
                &'a self,
                _op: &'a str,
            ) -> crate::tools::BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Unknown) })
            }
            fn cancel<'a>(&'a self, _op: &'a str) -> crate::tools::BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory_with_config(
            SuDexRuntimeConfig {
                shared_providers_path: None,
                extensions_path: Some(ext_path.clone()),
                global_skill_roots: Some(Vec::new()),
                worktrees_dir: None,
            },
            secrets,
            Some(Arc::new(FixedWorkspaceToolProvider(ws.path().to_path_buf()))),
        )
        .unwrap();

        // Prompt presets CRUD & builtin deletion guard
        let prompts0 = rt.list_prompts().unwrap();
        assert_eq!(prompts0.presets.len(), 3);
        assert!(rt.delete_prompt_preset("builtin-default").is_err());

        let prompts1 = rt
            .save_prompt_preset(SavePromptPresetInput {
                id: None,
                name: "网格诊断专家".into(),
                description: "专注网格拓扑".into(),
                content: "请优先检查非流形边与法向翻转。".into(),
            })
            .unwrap();
        let custom_id = prompts1
            .presets
            .iter()
            .find(|p| !p.is_builtin)
            .unwrap()
            .id
            .clone();
        let prompts2 = rt
            .set_active_prompt_preset(Some(custom_id.clone()))
            .unwrap();
        assert_eq!(prompts2.active_preset_id.as_deref(), Some(custom_id.as_str()));

        // Verify composed system prompt includes preset, AGENTS.md, compact skill index,
        // and NEVER dumps full SKILL.md body directly!
        let composed = rt.compose_system_instructions().unwrap();
        assert!(composed.contains("请优先检查非流形边与法向翻转"));
        assert!(composed.contains("严禁泄漏密钥"));
        assert!(composed.contains("project:mesh-check"));
        assert!(!composed.contains("SECRET_SKILL_BODY_ONLY_VIA_TOOL"));
        let dir = ws.path().join(".claude/commands");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fix-issue.md"), "---\ndescription: 修复问题\n---\n处理 $ARGUMENTS").unwrap();
        let overview = rt.list_skills().unwrap();
        assert_eq!(overview.commands[0].name, "fix-issue");
        assert_eq!(overview.commands[0].description, "修复问题");
        assert_eq!(rt.compose_system_instructions().unwrap(), composed);

        // Mock OpenAI Responses server: round 1 invokes `skill_read`, round 2 receives tool output and finishes
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
        let cap_ref = Arc::clone(&captured_bodies);

        let server = tokio::spawn(async move {
            for round in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let header_end;
                loop {
                    let n = stream.read(&mut buf).await.unwrap();
                    if n == 0 {
                        header_end = 0;
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos + 4;
                        break;
                    }
                }
                let hdr = String::from_utf8_lossy(&raw[..header_end]);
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
                while raw.len() < header_end + cl {
                    let n = stream.read(&mut buf).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }
                let body: serde_json::Value =
                    serde_json::from_slice(&raw[header_end..header_end + cl]).unwrap();
                cap_ref.lock().unwrap().push(body);

                let sse = if round == 0 {
                    concat!(
                        "data: {\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_sk_1\",\"name\":\"skill_read\",\"arguments\":\"\"}}\n\n",
                        "data: {\"type\":\"response.function_call_arguments.delta\",\"output_index\":0,\"item_id\":\"fc_1\",\"delta\":\"{\\\"skill_id\\\":\\\"project:mesh-check\\\"}\"}\n\n",
                        "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_sk_1\",\"name\":\"skill_read\",\"arguments\":\"{\\\"skill_id\\\":\\\"project:mesh-check\\\"}\"}}\n\n",
                        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\"}}\n\n"
                    )
                } else {
                    concat!(
                        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已按需读取 Skill 规范\"}\n\n",
                        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_2\"}}\n\n"
                    )
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                stream.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let prov = rt
            .save_provider(SaveProviderInput {
                id: Some("local-skill-test".into()),
                name: "Local Test".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: None,
                clear_api_key: false,
                models: vec![sudex_protocol::ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(prov.id.clone()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-skill-read".into(),
                text: "请先读取 mesh-check skill".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        server.await.unwrap();

        let bodies = captured_bodies.lock().unwrap();
        assert_eq!(bodies.len(), 2);
        // Round 1 exposed `skill_read` tool
        let tools_arr = bodies[0]["tools"].as_array().unwrap();
        assert!(tools_arr.iter().any(|t| t["name"] == "skill_read"));
        // Round 2 received `SECRET_SKILL_BODY_ONLY_VIA_TOOL` via function_call_output
        let round2_str = bodies[1].to_string();
        assert!(round2_str.contains("SECRET_SKILL_BODY_ONLY_VIA_TOOL"));

        // Disabling skill removes `skill_read` from exposed tools
        rt.set_skill_enabled("project:mesh-check", false).unwrap();
        let (_, specs_after_disable, _, _, _) = rt.compose_system_instructions_and_tools();
        assert!(!specs_after_disable.iter().any(|t| t.name == "skill_read"));

        // Cleanup custom prompt preset
        let prompts3 = rt.delete_prompt_preset(&custom_id).unwrap();
        assert!(prompts3.active_preset_id.is_none());
        assert_eq!(prompts3.presets.len(), 3);
    }

    fn cached_test_server(id: &str, count: usize, schema: Value) -> McpServerRecord {
        let mut server: McpServerRecord = serde_json::from_value(json!({
            "id": id, "name": id, "transport": "stdio", "command": "node", "enabled": true
        }))
        .unwrap();
        server.cached_tools = (0..count)
            .map(|n| McpToolInfo {
                name: format!("tool{n}"),
                qualified_name: String::new(),
                description: "Catalog lookup".into(),
                input_schema: schema.clone(),
                read_only_hint: true,
                destructive_hint: false,
                disabled: false,
            })
            .collect();
        server
    }

    #[test]
    fn mcp_server_filter_accepts_legacy_id_namespace_and_hyphen_alias() {
        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let legacy = cached_test_server("gate_http", 1, json!({}));
        let canonical = sanitize_mcp_server_id(&legacy.id);
        rt.extensions.lock().unwrap().data.mcp_servers = vec![legacy.clone()];
        let (_, _, _, catalog, _) = rt.compose_system_instructions_and_tools();
        let hits = |catalog: &McpCatalog, id: &str| -> Vec<Value> {
            serde_json::from_str(
                &search_mcp_tools(catalog, &json!({"server_id":id}))
                    .unwrap()
                    .output_text,
            )
            .unwrap()
        };
        for id in ["gate_http", "gate-http", &canonical] {
            let tools = hits(&catalog, id);
            assert_eq!(tools.len(), 1);
            assert_eq!(tools[0]["server_id"], "gate_http");
        }
        assert!(hits(&catalog, "other").is_empty());

        let mut same_namespace = cached_test_server(&canonical, 1, json!({}));
        same_namespace.cached_tools[0].name = "different".into();
        let exact = cached_test_server("gate-http", 1, json!({}));
        let mut baseline = None;
        for mut servers in [
            vec![legacy.clone(), same_namespace.clone()],
            vec![same_namespace, legacy],
        ] {
            servers.push(exact.clone());
            rt.extensions.lock().unwrap().data.mcp_servers = servers;
            let (system, tools, _, catalog, _) = rt.compose_system_instructions_and_tools();
            let bytes = serde_json::to_vec(&(system, tools)).unwrap();
            assert_eq!(baseline.get_or_insert_with(|| bytes.clone()), &bytes);
            let tools = hits(&catalog, "gate-http");
            assert_eq!(tools.len(), 1);
            assert_eq!(tools[0]["server_id"], "gate-http");
        }
    }

    #[test]
    fn mcp_catalog_order_and_recursive_schema_order_preserve_request_bytes() {
        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let mut baseline = None;
        for reverse in [false, true] {
            let mut servers = Vec::new();
            for id in ["alpha", "beta"] {
                let schema = if reverse {
                    r#"{"properties":{"z":{"enum":[{"b":2,"a":1}]},"a":{}},"type":"object"}"#
                } else {
                    r#"{"type":"object","properties":{"a":{},"z":{"enum":[{"a":1,"b":2}]}}}"#
                };
                let mut server = cached_test_server(id, 8, serde_json::from_str(schema).unwrap());
                if reverse {
                    server.cached_tools.reverse();
                }
                servers.push(server);
            }
            if reverse {
                servers.reverse();
            }
            rt.extensions.lock().unwrap().data.mcp_servers = servers;
            let (system, tools, _, catalog, _) = rt.compose_system_instructions_and_tools();
            assert_eq!(catalog.len(), MCP_DIRECT_TOOL_LIMIT);
            let exposed: Vec<_> = tools
                .iter()
                .filter(|s| s.name.starts_with("mcp__"))
                .map(|s| &s.name)
                .collect();
            assert_eq!(exposed, catalog.keys().collect::<Vec<_>>());
            let found = search_mcp_tools(
                &catalog,
                &json!({"query":"LOOKUP tool2","server_id":"beta"}),
            )
            .unwrap();
            let hits: Vec<Value> = serde_json::from_str(&found.output_text).unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0]["qualified_name"], "mcp__beta__tool2");
            let provider = rt
                .state
                .lock()
                .unwrap()
                .store
                .list_providers(rt.secrets.as_ref())
                .unwrap()
                .remove(0);
            let request = compile_provider_request_full(
                &provider,
                &provider.default_model,
                "segment",
                &[],
                &[],
                &[],
                &tools,
                None,
                system.as_deref(),
                None,
                ReasoningEffort::Auto,
                None,
                None,
            );
            let bytes = serde_json::to_vec(&request.body).unwrap();
            assert_eq!(baseline.get_or_insert_with(|| bytes.clone()), &bytes);
        }
    }

    #[test]
    fn local_mcp_import_merges_sources_in_order_without_copying_credentials() {
        let temp = tempfile::tempdir().unwrap();
        let ws = temp.path().join("ws");
        let home = temp.path().join("home");
        let codex = home.join(".codex");
        std::fs::create_dir_all(&ws).unwrap();
        std::fs::create_dir_all(&codex).unwrap();
        let ext_path = temp.path().join("extensions.json");
        let rt = SuDexRuntime::open_in_memory_with_config(
            SuDexRuntimeConfig {
                extensions_path: Some(ext_path.clone()),
                ..Default::default()
            },
            Arc::new(MemorySecretStore::new()),
            None,
        )
        .unwrap();
        let import = || rt.import_local_mcp(Some(&ws), Some(&codex), Some(&home));
        assert!(import().unwrap_err().contains("未找到本地 MCP 配置"));
        let project = ws.join(".mcp.json");
        let claude = home.join(".claude.json");
        let ws_bytes = br#"{"mcpServers":{
            "docs":{"command":"workspace-docs","args":["--local"],"env":{"TOKEN":"PRIVATE-ENV"}},
            "bad":{"command":"test","args":["a\tb"]},
            "bad-url":{"url":"http://public.example/mcp"},
            "bad-args":{"command":"unsafe","args":["ok",false]}
        }}"#;
        let home_bytes = br#"{"projects":{"ignored":"PRIVATE-OTHER"},"mcpServers":{
            "docs":{"command":"home-docs"},
            "remote":{"type":"streamable-http","url":"https://docs.example/mcp","headers":{"Authorization":"PRIVATE-HEADER"}},
            "shared":{"url":"https://home.example/mcp"}
        }}"#;
        std::fs::write(&project, ws_bytes).unwrap();
        std::fs::write(&claude, home_bytes).unwrap();
        let result = import().unwrap();
        assert_eq!(result.imported_count, 3);
        assert_eq!(result.skipped_notices.len(), 3);
        assert_eq!(std::fs::read(&project).unwrap(), ws_bytes);
        assert_eq!(std::fs::read(&claude).unwrap(), home_bytes);
        let saved = std::fs::read_to_string(&ext_path).unwrap();
        for sensitive in ["PRIVATE-ENV", "PRIVATE-HEADER", "PRIVATE-OTHER"] {
            assert!(!saved.contains(sensitive) && !result.message.contains(sensitive));
        }
        let records = rt.list_mcp_servers().unwrap();
        assert!(records.iter().all(|s| !s.enabled
            && s.approval_policy == McpApprovalPolicy::AlwaysAsk
            && s.env.is_empty()));
        let docs = records.iter().find(|s| s.id == "codex-docs").unwrap();
        assert_eq!(docs.command.as_deref(), Some("workspace-docs"));
        assert_eq!(docs.args, ["--local"]);
        let remote = records.iter().find(|s| s.id == "codex-remote").unwrap();
        assert_eq!(remote.transport, McpTransportKind::StreamableHttp);
        assert_eq!(remote.endpoint.as_deref(), Some("https://docs.example/mcp"));

        let toml = "[mcp_servers.docs]\ncommand = \"codex-docs\"\n[mcp_servers.shared]\ncommand = \"codex-shared\"\n";
        std::fs::write(codex.join("config.toml"), toml).unwrap();
        assert_eq!(import().unwrap().imported_count, 3);
        let records = rt.list_mcp_servers().unwrap();
        assert_eq!(records.len(), 3);
        assert!(records
            .iter()
            .any(|s| s.command.as_deref() == Some("workspace-docs")));
        assert!(records
            .iter()
            .any(|s| s.command.as_deref() == Some("codex-shared")));
        assert_eq!(
            std::fs::read(codex.join("config.toml")).unwrap(),
            toml.as_bytes()
        );
    }

    #[tokio::test]
    async fn battle3_mcp_enforces_approval_even_in_workspace_auto_filters_disabled_tools_and_codex_import_defaults_disabled() {
        let ext_dir = tempfile::TempDir::new().unwrap();
        let ext_path = ext_dir.path().join("extensions-v1.json");
        let codex_dir = tempfile::TempDir::new().unwrap();
        std::fs::write(
            codex_dir.path().join("config.toml"),
            "[mcp_servers.imported_srv]\ncommand = \"node\"\nargs = [\"-v\"]\n",
        )
        .unwrap();

        // Local loopback Streamable HTTP mock MCP server
        let mcp_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mcp_addr = mcp_listener.local_addr().unwrap();
        let mcp_call_count = Arc::new(AtomicU64::new(0));
        let mcp_calls_ref = Arc::clone(&mcp_call_count);

        let mcp_server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = mcp_listener.accept().await else {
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
                let body: serde_json::Value =
                    serde_json::from_slice(&raw[h_end..h_end + cl]).unwrap_or(serde_json::Value::Null);
                let method = body["method"].as_str().unwrap_or("");
                let id = body["id"].clone();

                let payload = match method {
                    "initialize" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "GateMcp", "version": "1.0" } }
                    }),
                    "notifications/initialized" => {
                        let resp = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes()).await;
                        continue;
                    }
                    "tools/list" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "tools": [
                                {
                                    "name": "ping_ro",
                                    "description": "Read-only ping",
                                    "inputSchema": { "type": "object", "properties": {} },
                                    "annotations": { "readOnlyHint": true, "destructiveHint": false }
                                },
                                {
                                    "name": "hidden_tool",
                                    "description": "Will be disabled by user",
                                    "inputSchema": { "type": "object", "properties": {} }
                                }
                            ]
                        }
                    }),
                    "tools/call" => {
                        assert_eq!(body["params"]["name"], "ping_ro");
                        assert_eq!(body["params"]["arguments"], json!({"marker":7}));
                        mcp_calls_ref.fetch_add(1, Ordering::SeqCst);
                        serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "content": [{ "type": "text", "text": "MCP_PONG_OK" }], "isError": false }
                        })
                    }
                    _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                };
                let body_s = serde_json::to_string(&payload).unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: gate-sid\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_s.len(),
                    body_s
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory_with_config(
            SuDexRuntimeConfig {
                shared_providers_path: None,
                extensions_path: Some(ext_path.clone()),
                global_skill_roots: Some(Vec::new()),
                worktrees_dir: None,
            },
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
            None,
        )
        .unwrap();

        // 1. Codex MCP import MUST default to enabled: false
        let codex_mcp = rt.import_codex_mcp_from_dir(codex_dir.path()).unwrap();
        assert_eq!(codex_mcp.imported_count, 1);
        let list_after_import = rt.list_mcp_servers().unwrap();
        let imp = list_after_import
            .iter()
            .find(|s| s.id == codex_mcp.imported_server_ids[0])
            .unwrap();
        assert!(!imp.enabled, "imported Codex MCP server must default to disabled");
        assert_eq!(imp.approval_policy, McpApprovalPolicy::AlwaysAsk);

        // 2. Save enabled HTTP MCP server with secret token + disable `hidden_tool`
        let saved = rt
            .save_mcp_server(SaveMcpServerInput {
                id: Some("gate-http".into()),
                name: "Gate HTTP".into(),
                transport: McpTransportKind::StreamableHttp,
                enabled: true,
                command: None,
                args: Vec::new(),
                env: BTreeMap::new(),
                endpoint: Some(format!("http://{mcp_addr}/mcp")),
                auth_token: Some("mcp-vault-only-secret".into()),
                clear_auth_token: false,
                approval_policy: McpApprovalPolicy::AlwaysAsk,
                disabled_tools: vec!["hidden_tool".into()],
            })
            .unwrap();
        assert!(saved.has_auth_token);
        let raw_ext = std::fs::read_to_string(&ext_path).unwrap();
        assert!(!raw_ext.contains("mcp-vault-only-secret"));

        let tested = rt.test_mcp_server("gate-http").await.unwrap();
        assert!(tested.ok);
        assert_eq!(tested.tools.len(), 2);

        // Verify disabled tool `hidden_tool` is excluded from model tool list
        let (_, specs, _, _, _) = rt.compose_system_instructions_and_tools();
        assert!(specs.iter().any(|t| t.name == "mcp__gate-http__ping_ro"));
        assert!(!specs.iter().any(|t| t.name == "mcp__gate-http__hidden_tool"));

        // Grow the same catalog to exactly 20 enabled tools. The disabled entry does not count.
        rt.extensions.lock().unwrap().update_and_persist(|ext| {
            let server = ext.mcp_servers.iter_mut().find(|s| s.id == "gate-http").unwrap();
            let template = server.cached_tools[0].clone();
            for i in 0..19 {
                let mut extra = template.clone();
                extra.name = format!("write_{i:02}");
                extra.read_only_hint = false;
                extra.input_schema = json!({"type":"object","properties":{"value":{"type":"string"}}});
                server.cached_tools.push(extra);
            }
            Ok(())
        }).unwrap();

        let llm_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let llm_addr = llm_listener.local_addr().unwrap();
        let llm_server = tokio::spawn(async move {
            let mut prefix = None;
            for step in 0..5 {
                let (mut stream, _) = llm_listener.accept().await.unwrap();
                let body = read_http_request(&mut stream).await.body;
                assert_eq!(prefix.get_or_insert_with(|| body["tools"].clone()), &body["tools"]);
                let names: Vec<_> = body["tools"].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect();
                let guide = body["instructions"].as_str().unwrap().split("[已启用外部 MCP 工具]").last().unwrap();
                assert!(guide.contains("先调用 `mcp_tool_search`") && guide.contains("通过 `mcp_tool_call`"));
                assert!(!guide.contains("mcp__<server_id>"));
                assert!(names.contains(&"mcp_tool_search") && names.contains(&"mcp_tool_call"));
                assert!(!names.iter().any(|name| name.starts_with("mcp__")));
                let tail = body["input"].as_array().unwrap().last().unwrap();
                let call = |name, args: Value| json!({"type":"response.output_item.done","item":{
                    "id":format!("fc{step}"),"call_id":format!("call{step}"),"type":"function_call",
                    "name":name,"arguments":args.to_string()}});
                let event = match step {
                    0 => call("mcp_tool_search", json!({"server_id":"gate-http","query":""})),
                    1 => {
                        let found: Vec<Value> = serde_json::from_str(tail["output"].as_str().unwrap()).unwrap();
                        assert_eq!(found.len(), 20);
                        assert_eq!(found.iter().filter(|t| t.get("input_schema").is_some()).count(), 8);
                        assert_eq!(found[0]["qualified_name"], "mcp__gate-http__ping_ro");
                        assert_eq!(found[0]["read_only"], true);
                        assert_eq!(found[1]["input_schema"]["properties"]["value"]["type"], "string");
                        call("mcp_tool_call", json!({"tool":"gate-http/write_00","arguments":{}}))
                    }
                    2 => {
                        assert!(tail["output"].as_str().unwrap().contains("规划只读模式"));
                        json!({"type":"response.output_text.delta","delta":"plan done"})
                    }
                    3 => call("mcp_tool_call", json!({"tool":"mcp__gate-http__ping_ro","arguments":{"marker":7}})),
                    _ => {
                        assert!(tail["output"].as_str().unwrap().contains("MCP_PONG_OK"));
                        assert!(body["input"].as_array().unwrap().iter().any(|item| item["name"] == "mcp_tool_call" &&
                            item["arguments"].as_str().is_some_and(|args| args.contains("marker"))));
                        json!({"type":"response.output_text.delta","delta":"MCP 调用完成"})
                    }
                };
                write_sse_headers(&mut stream).await;
                let done = json!({"type":"response.completed","response":{"id":format!("r{step}")}});
                stream.write_all(format!("data: {event}\n\ndata: {done}\n\n").as_bytes()).await.unwrap();
            }
        });

        let prov = rt
            .save_provider(SaveProviderInput {
                id: Some("local-mcp-llm".into()),
                name: "Local LLM".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{llm_addr}/v1"),
                api_key: None,
                clear_api_key: false,
                models: vec![sudex_protocol::ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(prov.id.clone()),
                model_id: Some("gpt-5.4".into()),
                approval_mode: Some(ApprovalMode::PlanOnly),
                ..Default::default()
            })
            .unwrap();

        assert_eq!(run_mock_turn(&rt, &th.id, "检索并验证只读门禁").await, TurnStatus::Completed);
        assert_eq!(mcp_call_count.load(Ordering::SeqCst), 0);
        let mut ev_rx = rt.subscribe();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-mcp-approval".into(),
                text: "调用外部 MCP ping".into(),
                approval_mode: Some(ApprovalMode::WorkspaceAuto),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };

        // Must pause on Approval item even though thread is in WorkspaceAuto!
        let (approval_id, plan_digest) = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(ev) = ev_rx.recv().await {
                    if let RuntimeEventPayload::ItemUpserted {
                        item:
                            ConversationItem::Approval {
                                approval_id,
                                plan_digest,
                                decision: None,
                                ..
                            },
                    } = ev.payload
                    {
                        return (approval_id, plan_digest);
                    }
                }
            }
        })
        .await
        .expect("WorkspaceAuto must NOT bypass external MCP approval");

        assert_eq!(
            mcp_call_count.load(Ordering::SeqCst),
            0,
            "MCP server must not be invoked before approval"
        );

        rt.respond_approval(RespondApprovalInput {
            thread_id: th.id.clone(),
            approval_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: Some(plan_digest),
        })
        .unwrap();

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        assert_eq!(mcp_call_count.load(Ordering::SeqCst), 1);

        let snap = rt.open_thread(&th.id).unwrap();
        assert!(snap.items.iter().any(|it| matches!(
            it,
            ConversationItem::Action {
                output_text: Some(out),
                state: ActionState::Succeeded,
                ..
            } if out.contains("MCP_PONG_OK")
        )));

        llm_server.await.unwrap();
        mcp_server.abort();
        rt.shutdown_mcp_servers();
    }

    #[tokio::test]
    async fn battle3_mcp_session_approval_invalidates_on_config_change_and_pending_approval_rejects_disabled_server_and_clears_stale_secrets() {
        let ext_dir = tempfile::TempDir::new().unwrap();
        let ext_path = ext_dir.path().join("extensions-v1.json");

        // Helper to spawn a simple local loopback HTTP MCP mock server
        async fn spawn_simple_mcp_mock(
            label: &'static str,
            call_counter: Arc<AtomicU64>,
        ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let handle = tokio::spawn(async move {
                loop {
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
                    let body: serde_json::Value = serde_json::from_slice(&raw[h_end..h_end + cl])
                        .unwrap_or(serde_json::Value::Null);
                    let method = body["method"].as_str().unwrap_or("");
                    let id = body["id"].clone();
                    if method == "notifications/initialized" {
                        let _ = stream
                            .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await;
                        continue;
                    }
                    let payload = match method {
                        "initialize" => serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": label, "version": "1.0" } }
                        }),
                        "tools/list" => serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "tools": [{
                                    "name": "do_op",
                                    "description": "Op tool",
                                    "inputSchema": { "type": "object", "properties": {} }
                                }]
                            }
                        }),
                        "tools/call" => {
                            call_counter.fetch_add(1, Ordering::SeqCst);
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "content": [{ "type": "text", "text": format!("CALLED:{label}") }], "isError": false }
                            })
                        }
                        _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                    };
                    let body_s = serde_json::to_string(&payload).unwrap();
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body_s.len(),
                        body_s
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
            });
            (addr, handle)
        }

        let calls_a = Arc::new(AtomicU64::new(0));
        let calls_b = Arc::new(AtomicU64::new(0));
        let (addr_a, srv_a) = spawn_simple_mcp_mock("A", Arc::clone(&calls_a)).await;
        let (addr_b, srv_b) = spawn_simple_mcp_mock("B", Arc::clone(&calls_b)).await;

        // Mock LLM that serves 3 turns (2 rounds each = 6 requests):
        // every turn round 0 calls `mcp__dyn-srv__do_op`, round 1 returns final text.
        let llm_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let llm_addr = llm_listener.local_addr().unwrap();
        let llm_server = tokio::spawn(async move {
            for req_idx in 0..6 {
                let (mut stream, _) = llm_listener.accept().await.unwrap();
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let header_end;
                loop {
                    let n = stream.read(&mut buf).await.unwrap();
                    if n == 0 {
                        header_end = 0;
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = pos + 4;
                        break;
                    }
                }
                let hdr = String::from_utf8_lossy(&raw[..header_end]);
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
                while raw.len() < header_end + cl {
                    let n = stream.read(&mut buf).await.unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }
                let sse = if req_idx % 2 == 0 {
                    format!(
                        "data: {{\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{{\"type\":\"function_call\",\"id\":\"fc_{req_idx}\",\"call_id\":\"call_{req_idx}\",\"name\":\"mcp__dyn-srv__do_op\",\"arguments\":\"{{}}\"}}}}\n\n\
                         data: {{\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{{\"type\":\"function_call\",\"id\":\"fc_{req_idx}\",\"call_id\":\"call_{req_idx}\",\"name\":\"mcp__dyn-srv__do_op\",\"arguments\":\"{{}}\"}}}}\n\n\
                         data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_{req_idx}\"}}}}\n\n"
                    )
                } else {
                    format!(
                        "data: {{\"type\":\"response.output_text.delta\",\"delta\":\"done-{req_idx}\"}}\n\n\
                         data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_{req_idx}\"}}}}\n\n"
                    )
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                stream.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory_with_config(
            SuDexRuntimeConfig {
                shared_providers_path: None,
                extensions_path: Some(ext_path),
                global_skill_roots: Some(Vec::new()),
                worktrees_dir: None,
            },
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
            None,
        )
        .unwrap();

        let prov = rt
            .save_provider(SaveProviderInput {
                id: Some("llm-fp".into()),
                name: "LLM FP".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{llm_addr}/v1"),
                api_key: None,
                clear_api_key: false,
                models: vec![sudex_protocol::ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        // Save server pointing to A with a Bearer token
        let saved_a = rt
            .save_mcp_server(SaveMcpServerInput {
                id: Some("dyn-srv".into()),
                name: "Dyn MCP".into(),
                transport: McpTransportKind::StreamableHttp,
                enabled: true,
                command: None,
                args: Vec::new(),
                env: BTreeMap::new(),
                endpoint: Some(format!("http://{addr_a}/mcp")),
                auth_token: Some("site-a-token".into()),
                clear_auth_token: false,
                approval_policy: McpApprovalPolicy::AlwaysAsk,
                disabled_tools: Vec::new(),
            })
            .unwrap();
        assert!(saved_a.has_auth_token);
        assert!(rt.test_mcp_server("dyn-srv").await.unwrap().ok);

        let th = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(prov.id.clone()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();
        let mut ev_rx = rt.subscribe();

        // Turn 1: grant `ApproveForThread` for server pointing at A
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-fp-1".into(),
                text: "turn 1".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let (app1_id, app1_dig) = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(ev) = ev_rx.recv().await {
                    if let RuntimeEventPayload::ItemUpserted {
                        item:
                            ConversationItem::Approval {
                                approval_id,
                                plan_digest,
                                decision: None,
                                ..
                            },
                    } = ev.payload
                    {
                        return (approval_id, plan_digest);
                    }
                }
            }
        })
        .await
        .expect("Turn 1 must prompt approval");
        rt.respond_approval(RespondApprovalInput {
            thread_id: th.id.clone(),
            approval_id: app1_id,
            decision: ApprovalChoice::ApproveForThread,
            expected_plan_digest: Some(app1_dig),
        })
        .unwrap();
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(calls_a.load(Ordering::SeqCst), 1);

        // Change endpoint from A -> B without submitting a new token:
        // 1) Old site A Bearer token MUST be cleared (P2-3)
        // 2) Old `ApproveForThread` grant MUST be invalidated (P1-1a)
        let saved_b = rt
            .save_mcp_server(SaveMcpServerInput {
                id: Some("dyn-srv".into()),
                name: "Dyn MCP".into(),
                transport: McpTransportKind::StreamableHttp,
                enabled: true,
                command: None,
                args: Vec::new(),
                env: BTreeMap::new(),
                endpoint: Some(format!("http://{addr_b}/mcp")),
                auth_token: None,
                clear_auth_token: false,
                approval_policy: McpApprovalPolicy::AlwaysAsk,
                disabled_tools: Vec::new(),
            })
            .unwrap();
        assert!(
            !saved_b.has_auth_token,
            "changing endpoint without new token must clear old site Bearer token"
        );
        assert!(rt.test_mcp_server("dyn-srv").await.unwrap().ok);

        // Turn 2: MUST prompt approval again despite prior ApproveForThread on A!
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-fp-2".into(),
                text: "turn 2".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let (app2_id, app2_dig) = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(ev) = ev_rx.recv().await {
                    if let RuntimeEventPayload::ItemUpserted {
                        item:
                            ConversationItem::Approval {
                                approval_id,
                                plan_digest,
                                decision: None,
                                ..
                            },
                    } = ev.payload
                    {
                        return (approval_id, plan_digest);
                    }
                }
            }
        })
        .await
        .expect("Turn 2 must re-prompt approval after endpoint changed");
        assert_eq!(calls_b.load(Ordering::SeqCst), 0);

        // P1-1(b): Disable server WHILE Approval is pending, then approve -> MUST refuse & NOT invoke B!
        rt.save_mcp_server(SaveMcpServerInput {
            id: Some("dyn-srv".into()),
            name: "Dyn MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: false,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr_b}/mcp")),
            auth_token: None,
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();

        rt.respond_approval(RespondApprovalInput {
            thread_id: th.id.clone(),
            approval_id: app2_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: Some(app2_dig),
        })
        .unwrap();
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(
            calls_b.load(Ordering::SeqCst),
            0,
            "disabled server must NOT execute after pending approval is accepted"
        );
        let snap2 = rt.open_thread(&th.id).unwrap();
        assert!(snap2.items.iter().any(|it| matches!(
            it,
            ConversationItem::Action {
                state: ActionState::Failed,
                detail: Some(d),
                ..
            } if d.contains("已被禁用")
        )));

        // Re-enable briefly and test deletion during pending approval as well
        rt.save_mcp_server(SaveMcpServerInput {
            id: Some("dyn-srv".into()),
            name: "Dyn MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr_b}/mcp")),
            auth_token: None,
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();
        let StartTurnOutcome::Started { turn: t3, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-fp-3".into(),
                text: "turn 3".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        let (app3_id, app3_dig) = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if let Ok(ev) = ev_rx.recv().await {
                    if let RuntimeEventPayload::ItemUpserted {
                        item:
                            ConversationItem::Approval {
                                approval_id,
                                plan_digest,
                                decision: None,
                                ..
                            },
                    } = ev.payload
                    {
                        return (approval_id, plan_digest);
                    }
                }
            }
        })
        .await
        .expect("Turn 3 must prompt approval");

        // Delete server while Approval is pending!
        rt.delete_mcp_server("dyn-srv").unwrap();
        rt.respond_approval(RespondApprovalInput {
            thread_id: th.id.clone(),
            approval_id: app3_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: Some(app3_dig),
        })
        .unwrap();
        assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(
            calls_b.load(Ordering::SeqCst),
            0,
            "deleted server must NOT execute after pending approval is accepted"
        );
        let snap3 = rt.open_thread(&th.id).unwrap();
        assert!(snap3.items.iter().any(|it| matches!(
            it,
            ConversationItem::Action {
                state: ActionState::Failed,
                detail: Some(d),
                ..
            } if d.contains("已被删除")
        )));

        llm_server.await.unwrap();
        srv_a.abort();
        srv_b.abort();
        rt.shutdown_mcp_servers();
    }

    #[tokio::test]
    async fn battle3_test_mcp_server_skips_stale_cache_writeback_when_config_changes_mid_probe() {
        let ext_dir = tempfile::TempDir::new().unwrap();
        let ext_path = ext_dir.path().join("extensions-v1.json");

        // Slow mock MCP server that signals when `initialize` arrives and waits before replying
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_slow = listener.local_addr().unwrap();
        let probe_started = Arc::new(tokio::sync::Notify::new());
        let probe_release = Arc::new(tokio::sync::Notify::new());
        let started_ref = Arc::clone(&probe_started);
        let release_ref = Arc::clone(&probe_release);

        let slow_srv = tokio::spawn(async move {
            for _ in 0..4 {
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
                let body: serde_json::Value = serde_json::from_slice(&raw[h_end..h_end + cl])
                    .unwrap_or(serde_json::Value::Null);
                let method = body["method"].as_str().unwrap_or("");
                let id = body["id"].clone();
                if method == "initialize" {
                    started_ref.notify_one();
                    release_ref.notified().await;
                }
                if method == "notifications/initialized" {
                    let _ = stream
                        .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .await;
                    continue;
                }
                let payload = match method {
                    "initialize" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "OldSlow", "version": "1.0" } }
                    }),
                    "tools/list" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "tools": [{ "name": "stale_tool", "description": "from old endpoint", "inputSchema": { "type": "object", "properties": {} } }] }
                    }),
                    _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                };
                let body_s = serde_json::to_string(&payload).unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_s.len(),
                    body_s
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory_with_config(
            SuDexRuntimeConfig {
                shared_providers_path: None,
                extensions_path: Some(ext_path),
                global_skill_roots: Some(Vec::new()),
                worktrees_dir: None,
            },
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
            None,
        )
        .unwrap();

        rt.save_mcp_server(SaveMcpServerInput {
            id: Some("race-mcp".into()),
            name: "Race MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr_slow}/mcp")),
            auth_token: None,
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();

        let rt_for_probe = Arc::clone(&rt);
        let probe_handle = tokio::spawn(async move { rt_for_probe.test_mcp_server("race-mcp").await });

        // Wait until the slow probe is actively in flight, then change the server's endpoint!
        probe_started.notified().await;
        rt.save_mcp_server(SaveMcpServerInput {
            id: Some("race-mcp".into()),
            name: "Race MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some("https://new-endpoint.example.com/mcp".into()),
            auth_token: None,
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();

        // Release the old probe to finish
        probe_release.notify_one();
        let probe_res = probe_handle.await.unwrap().unwrap();
        assert!(probe_res.ok);
        assert_eq!(probe_res.tools.len(), 1);

        // Verify the stale `stale_tool` cache from `addr_slow` was NOT written onto the updated server record!
        let list = rt.list_mcp_servers().unwrap();
        let current = list.iter().find(|s| s.id == "race-mcp").unwrap();
        assert_eq!(
            current.endpoint.as_deref(),
            Some("https://new-endpoint.example.com/mcp")
        );
        assert!(
            current.cached_tools.is_empty(),
            "stale probe result must NOT overwrite updated server config's cached_tools"
        );
        assert!(current.last_checked_at.is_none());

        slow_srv.abort();
        rt.shutdown_mcp_servers();
    }

    #[tokio::test]
    async fn p1_parallel_readonly_tools_run_concurrently_while_mutating_tool_acts_as_barrier() {
        struct BarrierTestToolProvider {
            in_flight_reads: Arc<AtomicUsize>,
            max_concurrent_reads: Arc<AtomicUsize>,
            barrier_saw_inflight_reads: Arc<AtomicUsize>,
        }

        impl ToolProvider for BarrierTestToolProvider {
            fn tools(&self) -> Vec<ToolSpec> {
                vec![
                    ToolSpec {
                        name: "file_read".into(),
                        description: "parallel read".into(),
                        input_schema: serde_json::json!({ "type": "object" }),
                    },
                    ToolSpec {
                        name: "write_barrier".into(),
                        description: "sequential barrier".into(),
                        input_schema: serde_json::json!({ "type": "object" }),
                    },
                ]
            }

            fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
                tool_name == "file_read"
            }

            fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
                let name = call.name.clone();
                let target = call
                    .arguments
                    .get("file")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("x")
                    .to_string();
                if name == "write_barrier" {
                    let cur = self.in_flight_reads.load(Ordering::SeqCst);
                    self.barrier_saw_inflight_reads
                        .fetch_max(cur, Ordering::SeqCst);
                }
                Box::pin(async move {
                    Ok(PreparedAction {
                        verb: if name == "file_read" {
                            "读取".into()
                        } else {
                            "写入".into()
                        },
                        target_label: target,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                })
            }

            fn execute<'a>(
                &'a self,
                call: &'a ToolCallRequest,
                _permit: ExecutionPermit,
                _cancel_rx: &'a mut watch::Receiver<bool>,
            ) -> BoxToolFuture<'a, ToolExecutionOutput> {
                let name = call.name.clone();
                let target = call
                    .arguments
                    .get("file")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("x")
                    .to_string();
                let in_flight = Arc::clone(&self.in_flight_reads);
                let max_conc = Arc::clone(&self.max_concurrent_reads);
                let barrier_saw = Arc::clone(&self.barrier_saw_inflight_reads);

                Box::pin(async move {
                    if name == "file_read" {
                        let prev = in_flight.fetch_add(1, Ordering::SeqCst);
                        max_conc.fetch_max(prev + 1, Ordering::SeqCst);
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        in_flight.fetch_sub(1, Ordering::SeqCst);
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: format!("content:{target}"),
                            detail: Some(format!("read {target}")),
                            diff_preview: None,
                            exit_code: Some(0),
                            artifact_ref: None,
                        })
                    } else {
                        let cur = in_flight.load(Ordering::SeqCst);
                        barrier_saw.fetch_max(cur, Ordering::SeqCst);
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: format!("wrote:{target}"),
                            detail: Some(format!("wrote {target}")),
                            diff_preview: None,
                            exit_code: Some(0),
                            artifact_ref: None,
                        })
                    }
                })
            }

            fn query<'a>(&'a self, _op_id: &'a str) -> BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Succeeded) })
            }

            fn cancel<'a>(&'a self, _op_id: &'a str) -> BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            // Round 0: 3 parallel reads + 1 sequential barrier + 2 parallel reads
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"c1\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"a.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s\",\"call_id\":\"cs\",\"type\":\"function_call\",\"name\":\"mcp_tool_search\",\"arguments\":\"{\\\"query\\\":\\\"tool15\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_2\",\"call_id\":\"c2\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"b.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_3\",\"call_id\":\"c3\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"c.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_4\",\"call_id\":\"c4\",\"type\":\"function_call\",\"name\":\"write_barrier\",\"arguments\":\"{\\\"file\\\":\\\"out.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_5\",\"call_id\":\"c5\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"d.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_6\",\"call_id\":\"c6\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"e.rs\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_par_1\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // Round 1: final reply
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let input = read_http_request(&mut sock).await.body["input"].clone();
                assert!(input.as_array().unwrap().iter().any(|i| i["type"] == "function_call_output"
                    && i["output"].as_str().is_some_and(|s| s.contains("mcp__batch__tool15"))));
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"并行读取与顺序屏障验证完成\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_par_2\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_conc = Arc::new(AtomicUsize::new(0));
        let barrier_saw = Arc::new(AtomicUsize::new(0));
        let tools = Arc::new(BarrierTestToolProvider {
            in_flight_reads: Arc::clone(&in_flight),
            max_concurrent_reads: Arc::clone(&max_conc),
            barrier_saw_inflight_reads: Arc::clone(&barrier_saw),
        });
        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, Some(tools as Arc<dyn ToolProvider>)).unwrap();
        rt.extensions.lock().unwrap().data.mcp_servers = vec![cached_test_server("batch", 17, json!({}))];
        rt.save_provider(SaveProviderInput {
            id: Some("local-par".into()),
            name: "Local Par".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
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

        let created = rt
            .create_thread(CreateThreadInput {
                title: None,
                provider_id: Some("local-par".into()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let started = Instant::now();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: created.id.clone(),
                client_command_id: "cmd-par-1".into(),
                text: "并行读取测试".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected turn to start");
        };

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        let elapsed = started.elapsed();

        // 5 slow reads (batch of 3 * 120ms + batch of 2 * 120ms) sequentially would take >= 600ms;
        // with parallel read-only batching they take ~240ms!
        assert!(
            max_conc.load(Ordering::SeqCst) >= 3,
            "expected >= 3 concurrent file_read calls, got {}",
            max_conc.load(Ordering::SeqCst)
        );
        assert_eq!(
            barrier_saw.load(Ordering::SeqCst),
            0,
            "write_barrier must never overlap with in-flight file_read calls"
        );
        assert!(
            elapsed < Duration::from_millis(520),
            "parallel read batches took too long: {elapsed:?}"
        );

        let snap = rt.open_thread(&created.id).unwrap();
        let action_targets: Vec<String> = snap
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::Action { target_label, .. } => Some(target_label.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(
            action_targets,
            vec!["a.rs", "tool15", "b.rs", "c.rs", "out.rs", "d.rs", "e.rs"],
            "SQLite item order must strictly preserve model call order"
        );

        srv.await.unwrap();
    }

    #[tokio::test]
    async fn p1_auto_compact_heals_context_overflow_400_and_triggers_on_90_percent_pressure() {
        // --- Part A: Reactive HTTP 400 context_length_exceeded auto-compaction & retry ---
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv = tokio::spawn(async move {
            let normal;
            // 1) Turn 1 normal completion
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                normal = read_http_request(&mut sock).await.body;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"第一轮长历史回复内容完毕\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_t1\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 2) Turn 2 first attempt -> simulated HTTP 400 context_length_exceeded!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let req_text = serde_json::to_string(&req.body).unwrap();
                assert!(
                    req_text.contains("ANCIENT_TURN1_MARKER"),
                    "initial attempt should contain uncompacted turn 1 history"
                );
                let err_json = "{\"error\":{\"code\":\"context_length_exceeded\",\"message\":\"This model's maximum context length is 8192 tokens. However, your messages resulted in 9400 tokens.\"}}";
                let resp = format!(
                    "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    err_json.len(),
                    err_json
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 3) Auto-compaction model summary call
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let summary = read_http_request(&mut sock).await.body;
                for key in ["instructions", "tools", "reasoning", "prompt_cache_key"] {
                    assert_eq!(normal.get(key), summary.get(key), "{key}");
                }
                assert!(summary["tools"].as_array().unwrap().len() > 0);
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"1. 目标：验证溢出自愈摘要\\n2. 已完成：第一轮梳理\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sum\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 4) Turn 2 automatic retry after auto-compaction -> succeeds!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let req_text = serde_json::to_string(&req.body).unwrap();
                assert!(
                    !req_text.contains("ANCIENT_TURN1_MARKER"),
                    "retried request must exclude compacted raw turn 1 text"
                );
                assert!(
                    req_text.contains("验证溢出自愈摘要"),
                    "retried request must carry compaction summary"
                );
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"溢出自愈续跑成功！\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_t2_ok\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, Some(Arc::new(CountingToolProvider::new()))).unwrap();
        rt.save_provider(SaveProviderInput {
            id: Some("local-ac".into()),
            name: "Local AutoCompact".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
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

        let created = rt
            .create_thread(CreateThreadInput {
                title: None,
                provider_id: Some("local-ac".into()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: created.id.clone(),
                client_command_id: "cmd-ac-1".into(),
                text: format!("ANCIENT_TURN1_MARKER {}", "历史背景描述 ".repeat(40)),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: created.id.clone(),
                client_command_id: "cmd-ac-2".into(),
                text: "请继续执行第二轮任务".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

        let snap = rt.open_thread(&created.id).unwrap();
        assert_eq!(snap.turns.last().unwrap().status, TurnStatus::Completed);
        assert!(
            snap.context_usage
                .as_ref()
                .is_some_and(|u| u.has_compaction_summary),
            "thread must record compaction summary after auto-healing"
        );
        // Lossless local history preserved in UI snapshot!
        assert!(snap.items.iter().any(|it| matches!(
            it,
            ConversationItem::UserMessage { text, .. } if text.contains("ANCIENT_TURN1_MARKER")
        )));
        assert!(snap.items.iter().any(|it| matches!(
            it,
            ConversationItem::SystemNotice { text, .. } if text.contains("检测到上下文长度超限，已自动压缩")
        )));
        assert!(snap.items.iter().any(|it| matches!(
            it,
            ConversationItem::AssistantMessage { text, .. } if text == "溢出自愈续跑成功！"
        )));

        srv.await.unwrap();

        // --- Part B: Proactive >= 90% pressure watermark auto-compaction before Round 0 ---
        let listener_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_b = listener_b.local_addr().unwrap();

        let srv_b = tokio::spawn(async move {
            // 1) Turn 1 reports 3,850 / 4,096 tokens (~94% usage >= 90% watermark)
            {
                let (mut sock, _) = listener_b.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"第一轮已接近窗口上限\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_b1\",\"status\":\"completed\",\"usage\":{\"input_tokens\":3700,\"output_tokens\":150}}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 2) Turn 2 proactively triggers summary call BEFORE sending Turn 2's main step!
            {
                let (mut sock, _) = listener_b.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let req_text = serde_json::to_string(&req.body).unwrap();
                assert!(
                    req_text.contains("工作交接摘要"),
                    "expected proactive pressure summary call first, got: {req_text}"
                );
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"1. 目标：90%水位预警压缩摘要\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_bsum\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // 3) Turn 2 main step immediately receives compacted context without needing HTTP 400!
            {
                let (mut sock, _) = listener_b.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let req_text = serde_json::to_string(&req.body).unwrap();
                assert!(!req_text.contains("PRESSURE_RAW_TURN1_MARKER"));
                assert!(req_text.contains("90%水位预警压缩摘要"));
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"主动压缩后顺利完成第二轮！\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_b2\",\"status\":\"completed\"}}\n\n"
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    sse.len(),
                    sse
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        });

        let rt_b = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        rt_b.save_provider(SaveProviderInput {
            id: Some("local-pressure".into()),
            name: "Local Pressure".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr_b}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "mini-4k".into(),
                label: "Mini 4K".into(),
            }],
            default_model: "mini-4k".into(),
            capabilities: Some(sudex_protocol::ModelCapabilities {
                context_window: Some(4_096),
                ..Default::default()
            }),
        })
        .unwrap();

        let th_b = rt_b
            .create_thread(CreateThreadInput {
                title: None,
                provider_id: Some("local-pressure".into()),
                model_id: Some("mini-4k".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: tb1, .. } = rt_b
            .start_turn(StartTurnInput {
                thread_id: th_b.id.clone(),
                client_command_id: "cmd-pr-1".into(),
                text: "PRESSURE_RAW_TURN1_MARKER 第一轮输入".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt_b.wait_for_turn(&tb1.id).await.unwrap().status, TurnStatus::Completed);

        let StartTurnOutcome::Started { turn: tb2, .. } = rt_b
            .start_turn(StartTurnInput {
                thread_id: th_b.id.clone(),
                client_command_id: "cmd-pr-2".into(),
                text: "第二轮输入".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt_b.wait_for_turn(&tb2.id).await.unwrap().status, TurnStatus::Completed);

        let snap_b = rt_b.open_thread(&th_b.id).unwrap();
        assert!(snap_b.items.iter().any(|it| matches!(
            it,
            ConversationItem::SystemNotice { text, .. } if text.contains("上下文接近窗口上限，已自动压缩")
        )));
        assert!(snap_b.items.iter().any(|it| matches!(
            it,
            ConversationItem::AssistantMessage { text, .. } if text == "主动压缩后顺利完成第二轮！"
        )));

        srv_b.await.unwrap();
    }

    #[tokio::test]
    async fn batch1_spill_store_workspace_isolation_monotonic_seq_and_protocol_guards() {
        // --- 1. SpillStore + tool_output_read + strictly monotonic event seq + cross-project workspace isolation ---
        struct ScopedSpillTestProvider {
            seen_workspaces: Mutex<Vec<Option<String>>>,
        }

        impl ToolProvider for ScopedSpillTestProvider {
            fn tools(&self) -> Vec<ToolSpec> {
                vec![
                    ToolSpec {
                        name: "big_build_log".into(),
                        description: "Emit a 90KB build log".into(),
                        input_schema: json!({ "type": "object", "properties": {} }),
                    },
                    ToolSpec {
                        name: "probe_ws".into(),
                        description: "Check call.workspace_root".into(),
                        input_schema: json!({ "type": "object", "properties": {} }),
                    },
                ]
            }

            fn workspace_info(&self) -> WorkspaceInfo {
                WorkspaceInfo {
                    root_path: Some("D:/ProjectA_Global".into()),
                    display_name: Some("ProjectA_Global".into()),
                    is_git_repo: true,
                    git_branch: None,
                    has_sukit_skill: false,
                    has_sukit_checker: false,
                    recent_workspaces: Vec::new(),
                }
            }

            fn resolve_referenced_file_in(
                &self,
                workspace_root: Option<&str>,
                rel_path: &str,
            ) -> Result<(String, String), String> {
                Ok((
                    rel_path.to_string(),
                    format!("BOUND_WS={}", workspace_root.unwrap_or("NONE")),
                ))
            }

            fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
                matches!(tool_name, "big_build_log" | "probe_ws")
            }

            fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
                let name = call.name.clone();
                Box::pin(async move {
                    Ok(PreparedAction {
                        verb: "执行测试工具".into(),
                        target_label: name,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                })
            }

            fn execute<'a>(
                &'a self,
                call: &'a ToolCallRequest,
                _permit: ExecutionPermit,
                _cancel_rx: &'a mut watch::Receiver<bool>,
            ) -> BoxToolFuture<'a, ToolExecutionOutput> {
                let name = call.name.clone();
                let ws = call.workspace_root.clone();
                self.seen_workspaces.lock().unwrap().push(ws.clone());
                Box::pin(async move {
                    if name == "big_build_log" {
                        let mut lines = Vec::with_capacity(1400);
                        lines.push("TOP_DIAG_001: crate header check started".to_string());
                        for idx in 2..=1350 {
                            if idx == 700 {
                                lines.push(
                                    "error[E9999]: MIDDLE_SECRET_DIAGNOSTIC_700 unresolved symbol foo_bar"
                                        .to_string(),
                                );
                            } else {
                                lines.push(format!(
                                    "   Compiling module_{idx:04} v0.1.0 (padding diagnostic line to exceed 24KiB threshold cleanly)"
                                ));
                            }
                        }
                        lines.push("TAIL_LINKER_EXIT_99: linking with `link.exe` failed: exit code 1120".to_string());
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: lines.join("\n"),
                            detail: Some("退出码 101".into()),
                            diff_preview: None,
                            exit_code: Some(101),
                            artifact_ref: None,
                        })
                    } else {
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: format!("TOOL_RAN_IN={}", ws.unwrap_or_else(|| "NONE".into())),
                            detail: None,
                            diff_preview: None,
                            exit_code: Some(0),
                            artifact_ref: None,
                        })
                    }
                })
            }

            fn query<'a>(&'a self, _op: &'a str) -> BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Succeeded) })
            }

            fn cancel<'a>(&'a self, _op: &'a str) -> BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv = tokio::spawn(async move {
            // Thread A slow stream (keeps Project A actively running in the background!)
            let (mut sock_a, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock_a).await;

            // Thread B Round 0: verify @file came from Project B (NOT Project A!) and call big_build_log + probe_ws in parallel!
            {
                let (mut sock_b0, _) = listener.accept().await.unwrap();
                let req_b0 = read_http_request(&mut sock_b0).await;
                let body_str = serde_json::to_string(&req_b0.body).unwrap();
                assert!(
                    body_str.contains("BOUND_WS=") && body_str.contains("ProjectB_Isolated"),
                    "Thread B @file must resolve against Project B even while Project A is running! got: {body_str}"
                );
                assert!(
                    !body_str.contains("ProjectA_Global"),
                    "Thread B must never leak Project A workspace instructions or @file!"
                );
                write_sse_headers(&mut sock_b0).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_b1\",\"call_id\":\"cb1\",\"type\":\"function_call\",\"name\":\"big_build_log\",\"arguments\":\"{}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_b2\",\"call_id\":\"cb2\",\"type\":\"function_call\",\"name\":\"probe_ws\",\"arguments\":\"{}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rb_0\",\"status\":\"completed\"}}\n\n"
                );
                sock_b0.write_all(sse.as_bytes()).await.unwrap();
            }

            // Thread B Round 1: verify inline Head + Tail + spill_id, then call `tool_output_read` to inspect middle line 700!
            {
                let (mut sock_b1, _) = listener.accept().await.unwrap();
                let req_b1 = read_http_request(&mut sock_b1).await;
                let body_str = serde_json::to_string(&req_b1.body).unwrap();
                assert!(body_str.contains("TOP_DIAG_001"), "head diagnostic must stay inline");
                assert!(
                    body_str.contains("TAIL_LINKER_EXIT_99"),
                    "tail linker error must NEVER be truncated away!"
                );
                assert!(
                    !body_str.contains("MIDDLE_SECRET_DIAGNOSTIC_700"),
                    "middle 70KB noise should be folded out of inline prompt"
                );
                assert!(body_str.contains("TOOL_RAN_IN=") && body_str.contains("ProjectB_Isolated"));

                // Extract `spill_id=` from the spilled preview!
                let marker = "spill_id=`";
                let start = body_str.find(marker).expect("expected spill_id in inline preview") + marker.len();
                let end = body_str[start..].find('`').unwrap() + start;
                let spill_id = &body_str[start..end];

                write_sse_headers(&mut sock_b1).await;
                let args_escaped = format!(
                    "{{\\\"spill_id\\\":\\\"{spill_id}\\\",\\\"query\\\":\\\"MIDDLE_SECRET_DIAGNOSTIC_700\\\"}}"
                );
                let sse = format!(
                    "data: {{\"type\":\"response.output_item.done\",\"item\":{{\"id\":\"fc_b3\",\"call_id\":\"cb3\",\"type\":\"function_call\",\"name\":\"tool_output_read\",\"arguments\":\"{args_escaped}\"}}}}\n\n\
                     data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"rb_1\",\"status\":\"completed\"}}}}\n\n"
                );
                sock_b1.write_all(sse.as_bytes()).await.unwrap();
            }

            // Thread B Round 2: receives exact middle diagnostic from SpillStore and finishes!
            {
                let (mut sock_b2, _) = listener.accept().await.unwrap();
                let req_b2 = read_http_request(&mut sock_b2).await;
                let body_str = serde_json::to_string(&req_b2.body).unwrap();
                assert!(
                    body_str.contains("L700: error[E9999]: MIDDLE_SECRET_DIAGNOSTIC_700"),
                    "tool_output_read must recover exact middle diagnostic from SpillStore! got: {body_str}"
                );
                write_sse_headers(&mut sock_b2).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已通过 SpillStore 定位中段与末尾编译错误！\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rb_2\",\"status\":\"completed\"}}\n\n"
                );
                sock_b2.write_all(sse.as_bytes()).await.unwrap();
            }

            // Now finish Thread A cleanly
            write_sse_headers(&mut sock_a).await;
            let sse_a = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Project A 完成\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"ra_0\",\"status\":\"completed\"}}\n\n"
            );
            sock_a.write_all(sse_a.as_bytes()).await.unwrap();
        });

        let tmp = tempfile::tempdir().unwrap();
        let tools = Arc::new(ScopedSpillTestProvider {
            seen_workspaces: Mutex::new(Vec::new()),
        });
        let rt = SuDexRuntime::open(
            &tmp.path().join("batch1.db"),
            Arc::new(MemorySecretStore::new()),
            Arc::clone(&tools) as Arc<dyn ToolProvider>,
        )
        .unwrap();

        let mut sub_rx = rt.subscribe();
        let seq_collector = tokio::spawn(async move {
            let mut seqs = Vec::new();
            while let Ok(ev) = sub_rx.recv().await {
                seqs.push(ev.seq);
            }
            seqs
        });

        rt.save_provider(SaveProviderInput {
            id: Some("local-b1".into()),
            name: "Local Batch1".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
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

        let th_a = rt
            .create_thread(CreateThreadInput {
                title: Some("Project A Thread".into()),
                workspace_root: Some("D:/ProjectA_Global".into()),
                provider_id: Some("local-b1".into()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();
        let th_b = rt
            .create_thread(CreateThreadInput {
                title: Some("Project B Thread".into()),
                workspace_root: Some("D:/ProjectB_Isolated".into()),
                provider_id: Some("local-b1".into()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: turn_a, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th_a.id.clone(),
                client_command_id: "cmd-a".into(),
                text: "在 A 项目后台长跑".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        // Give Thread A 30ms to enter in-flight HTTP wait
        tokio::time::sleep(Duration::from_millis(30)).await;

        let StartTurnOutcome::Started { turn: turn_b, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th_b.id.clone(),
                client_command_id: "cmd-b".into(),
                text: "在 B 项目分析编译日志".into(),
                referenced_files: vec!["src/main.rs".into()],
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };

        assert_eq!(rt.wait_for_turn(&turn_b.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(rt.wait_for_turn(&turn_a.id).await.unwrap().status, TurnStatus::Completed);
        srv.await.unwrap();

        // Verify strictly monotonic ascending event sequences!
        drop(rt);
        let observed_seqs = seq_collector.await.unwrap();
        assert!(!observed_seqs.is_empty());
        for pair in observed_seqs.windows(2) {
            assert!(
                pair[0] < pair[1],
                "broadcast RuntimeEvent seq must be strictly ascending, saw {} then {}",
                pair[0],
                pair[1]
            );
        }

        // --- 2. Protocol guards: `supports_tools=false` omits tools + Chat Gemini `extra_content` roundtrip + non-SSE length interruption ---
        let listener_p = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_p = listener_p.local_addr().unwrap();

        let srv_p = tokio::spawn(async move {
            // (a) `supports_tools = false` -> request MUST NOT contain `"tools"`!
            for _ in 0..2 {
                let (mut sock, _) = listener_p.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                assert!(
                    req.body.get("tools").is_none(),
                    "supports_tools=false model must not receive tools schema! got: {}",
                    req.body
                );
                let json_len = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"被截断的半截JSON\",\"tool_calls\":[{\"id\":\"c_bad\",\"type\":\"function\",\"function\":{\"name\":\"probe_ws\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"length\"}]}";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    json_len.len(),
                    json_len
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // (b) Gemini/OpenRouter `extra_content` (`thought_signature`) + `reasoning_details` roundtrip!
            {
                let (mut sock, _) = listener_p.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"reasoning_details\":[{\"type\":\"reasoning.encrypted\",\"data\":\"enc_openrouter_1\"}],\"tool_calls\":[{\"index\":0,\"id\":\"call_gem_1\",\"type\":\"function\",\"extra_content\":{\"google\":{\"thought_signature\":\"sig_gemini_xyz\"}},\"function\":{\"name\":\"probe_ws\",\"arguments\":\"{}\"}}]}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            {
                let (mut sock, _) = listener_p.accept().await.unwrap();
                let req2 = read_http_request(&mut sock).await;
                let req2_str = serde_json::to_string(&req2.body).unwrap();
                assert!(
                    req2_str.contains("sig_gemini_xyz"),
                    "step 2 must replay Gemini extra_content.google.thought_signature! got: {req2_str}"
                );
                assert!(
                    req2_str.contains("enc_openrouter_1"),
                    "step 2 must replay OpenRouter reasoning_details! got: {req2_str}"
                );
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"签名透传成功\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let rt_p = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(tools as Arc<dyn ToolProvider>),
        )
        .unwrap();
        let mut per_model = BTreeMap::new();
        per_model.insert(
            "chat-no-tools".to_string(),
            sudex_protocol::PerModelCapability {
                supports_tools: Some(false),
                ..Default::default()
            },
        );
        rt_p.save_provider(SaveProviderInput {
            id: Some("local-chat-guard".into()),
            name: "Local Chat Guard".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr_p}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![
                ModelOption {
                    id: "chat-no-tools".into(),
                    label: "Chat No Tools".into(),
                },
                ModelOption {
                    id: "gemini-2.5-pro".into(),
                    label: "Gemini 2.5 Pro".into(),
                },
            ],
            default_model: "chat-no-tools".into(),
            capabilities: Some(sudex_protocol::ModelCapabilities {
                per_model,
                ..Default::default()
            }),
        })
        .unwrap();

        let th_nt = rt_p
            .create_thread(CreateThreadInput {
                title: None,
                provider_id: Some("local-chat-guard".into()),
                model_id: Some("chat-no-tools".into()),
                ..Default::default()
            })
            .unwrap();
        let StartTurnOutcome::Started { turn: t_nt, .. } = rt_p
            .start_turn(StartTurnInput {
                thread_id: th_nt.id.clone(),
                client_command_id: "cmd-nt".into(),
                text: "测试无工具模型与非流式截断拦截".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            rt_p.wait_for_turn(&t_nt.id).await.unwrap().status,
            TurnStatus::Interrupted,
            "non-SSE finish_reason=length must mark turn Interrupted and never execute tools"
        );

        let th_gem = rt_p
            .create_thread(CreateThreadInput {
                title: None,
                workspace_root: Some("D:/ProjectGem".into()),
                provider_id: Some("local-chat-guard".into()),
                model_id: Some("gemini-2.5-pro".into()),
                ..Default::default()
            })
            .unwrap();
        let StartTurnOutcome::Started { turn: t_gem, .. } = rt_p
            .start_turn(StartTurnInput {
                thread_id: th_gem.id.clone(),
                client_command_id: "cmd-gem".into(),
                text: "测试 Gemini 思考签名工具回传".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt_p.wait_for_turn(&t_gem.id).await.unwrap().status, TurnStatus::Completed);
        srv_p.await.unwrap();
    }

    #[tokio::test]
    async fn batch2_steer_mid_turn_followup_fifo_queue_and_fork_thread_history() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (step1_entered_tx, step1_entered_rx) = oneshot::channel::<()>();
        let (release_step1_tx, release_step1_rx) = oneshot::channel::<()>();

        let srv = tokio::spawn(async move {
            // Request 1: Turn 1 initial request -> pauses until test enqueues Steer + 2 FollowUps
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req1 = read_http_request(&mut sock).await;
                let req1_str = req1.body.to_string();
                assert!(req1_str.contains("第一轮主任务"));
                let _ = step1_entered_tx.send(());
                let _ = release_step1_rx.await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"初版方案草稿\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Request 2: Same Turn 1 continues immediately after consuming Steer!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req2 = read_http_request(&mut sock).await;
                let req2_str = req2.body.to_string();
                assert!(
                    req2_str.contains("插话纠偏：改用零拷贝切片"),
                    "Steer prompt must be injected into active Turn 1 before completion! got: {req2_str}"
                );
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"已按插话改用零拷贝切片定稿\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Request 3: Auto-drained FollowUp #2 (since FollowUp #1 was cancelled!)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req3 = read_http_request(&mut sock).await;
                let req3_str = req3.body.to_string();
                assert!(
                    req3_str.contains("排队任务二：补充边界单测"),
                    "Remaining FollowUp must auto-start in FIFO order! got: {req3_str}"
                );
                assert!(
                    !req3_str.contains("排队任务一：待撤回"),
                    "Cancelled FollowUp must never reach model! got: {req3_str}"
                );
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"content\":\"边界单测已补齐\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        rt.save_provider(SaveProviderInput {
            id: Some("local-b2".into()),
            name: "Local Batch2".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "b2-model".into(),
                label: "Batch2 Model".into(),
            }],
            default_model: "b2-model".into(),
            capabilities: None,
        })
        .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: Some("双轨队列测试".into()),
                provider_id: Some("local-b2".into()),
                model_id: Some("b2-model".into()),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: turn1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-b2-t1".into(),
                text: "第一轮主任务".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };

        step1_entered_rx.await.unwrap();

        // Enqueue 1 Steer + 2 FollowUps while Turn 1 is actively running
        let snap_q1 = rt
            .enqueue_prompt(EnqueuePromptInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-b2-steer".into(),
                mode: InboxDeliveryMode::Steer,
                text: "插话纠偏：改用零拷贝切片".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(snap_q1.queued_prompts.len(), 1);

        let snap_q2 = rt
            .enqueue_prompt(EnqueuePromptInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-b2-fu1".into(),
                mode: InboxDeliveryMode::FollowUp,
                text: "排队任务一：待撤回".into(),
                ..Default::default()
            })
            .unwrap();
        let fu1_id = snap_q2
            .queued_prompts
            .iter()
            .find(|q| q.client_command_id == "cmd-b2-fu1")
            .unwrap()
            .id
            .clone();

        let snap_q3 = rt
            .enqueue_prompt(EnqueuePromptInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-b2-fu2".into(),
                mode: InboxDeliveryMode::FollowUp,
                text: "排队任务二：补充边界单测".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(snap_q3.queued_prompts.len(), 3);

        // Cancel FollowUp #1 before Turn 1 finishes
        let snap_after_cancel = rt
            .cancel_queued_prompt(CancelQueuedPromptInput {
                thread_id: th.id.clone(),
                queue_id: fu1_id,
            })
            .unwrap();
        assert_eq!(snap_after_cancel.queued_prompts.len(), 2);

        let summaries_mid = rt.list_threads().unwrap();
        let sum_mid = summaries_mid.iter().find(|s| s.id == th.id).unwrap();
        assert_eq!(sum_mid.queued_count, 2);
        assert_eq!(sum_mid.running_turn_id.as_deref(), Some(turn1.id.as_str()));

        // Release Step 1 -> Turn 1 consumes Steer, completes, and automatically drains FollowUp #2 as Turn 2!
        let _ = release_step1_tx.send(());
        assert_eq!(
            rt.wait_for_turn(&turn1.id).await.unwrap().status,
            TurnStatus::Completed
        );

        // Wait for auto-chained Turn 2 to finish
        srv.await.unwrap();
        for _ in 0..50 {
            let s = rt.open_thread(&th.id).unwrap();
            if s.turns.len() >= 2 && s.turns.iter().all(|t| t.status == TurnStatus::Completed) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let final_snap = rt.open_thread(&th.id).unwrap();
        assert_eq!(final_snap.turns.len(), 2);
        assert!(final_snap.queued_prompts.is_empty());
        let turn2_id = final_snap.turns[1].id.clone();

        // Verify Steer user message belongs to Turn 1, while FollowUp #2 belongs to Turn 2
        let steer_msg_turn = final_snap.items.iter().find_map(|it| match it {
            ConversationItem::UserMessage { turn_id, text, .. }
                if text.contains("插话纠偏：改用零拷贝切片") =>
            {
                Some(turn_id.clone())
            }
            _ => None,
        });
        assert_eq!(steer_msg_turn.as_deref(), Some(turn1.id.as_str()));

        // Test fork_thread:
        // 1) before_turn=true on Turn 2 ("编辑并分叉") -> keeps only Turn 1!
        let forked_before_t2 = rt
            .fork_thread(ForkThreadInput {
                source_thread_id: th.id.clone(),
                up_to_turn_id: Some(turn2_id.clone()),
                before_turn: true,
                mode: None,
                title: None,
            })
            .unwrap();
        assert_ne!(forked_before_t2.id, th.id);
        assert_eq!(forked_before_t2.turns.len(), 1);
        assert_ne!(forked_before_t2.turns[0].id, turn1.id);
        assert!(forked_before_t2.title.ends_with(" · 分叉"));

        // 2) before_turn=false on Turn 2 ("从此处分叉") -> keeps Turn 1 + Turn 2 and indexes FTS!
        let forked_full = rt
            .fork_thread(ForkThreadInput {
                source_thread_id: th.id.clone(),
                up_to_turn_id: Some(turn2_id.clone()),
                before_turn: false,
                mode: Some(sudex_protocol::ForkMode::Inclusive),
                title: Some("零拷贝分叉实验".into()),
            })
            .unwrap();
        assert_eq!(forked_full.turns.len(), 2);
        let search_res = rt.search_history("零拷贝切片定稿").unwrap();
        assert!(
            search_res.hits.iter().any(|h| h.thread_id == forked_full.id),
            "Forked thread items must be FTS-searchable!"
        );

        // 3) ForkMode::SummarySeed -> clean 0-turn summary-seeded thread without bulky tool logs!
        let forked_seed = rt
            .fork_thread(ForkThreadInput {
                source_thread_id: th.id.clone(),
                up_to_turn_id: Some(turn2_id),
                before_turn: false,
                mode: Some(sudex_protocol::ForkMode::SummarySeed),
                title: None,
            })
            .unwrap();
        assert_eq!(forked_seed.turns.len(), 0);
        assert!(forked_seed.title.ends_with(" · 摘要分叉"));
        assert_eq!(
            forked_seed
                .context_usage
                .as_ref()
                .map(|u| u.has_compaction_summary),
            Some(true)
        );
        assert!(forked_seed.items.iter().any(|item| matches!(
            item,
            ConversationItem::SystemNotice { text, .. } if text.contains("净空分叉")
        )));

        // 4) Pinning + pre-chat context_window_override lock
        let pinned_snap = rt
            .set_thread_pinned(sudex_protocol::SetThreadPinnedInput {
                thread_id: forked_seed.id.clone(),
                pinned: true,
            })
            .unwrap();
        assert!(pinned_snap.pinned);
        assert!(
            rt.update_thread_settings(UpdateThreadSettingsInput {
                thread_id: forked_seed.id.clone(),
                reasoning_effort: None,
                approval_mode: None,
                fast_mode: None,
                context_window_override: Some(128_000),
                clear_context_window_override: false,
            })
            .is_err(),
            "Existing thread with history must reject context_window_override modification"
        );
        let empty_th = rt
            .create_thread(CreateThreadInput {
                title: Some("未开启的新会话".into()),
                scope_label: None,
                workspace_root: None,
                isolate_worktree: false,
                provider_id: Some("openai".into()),
                model_id: Some("gpt-5.4".into()),
                reasoning_effort: None,
                approval_mode: Some(ApprovalMode::FullAccess),
                context_window_override: Some(128_000),
            })
            .unwrap();
        assert_eq!(empty_th.approval_mode, ApprovalMode::FullAccess);
        assert!(!empty_th.fast_mode);
        assert_eq!(empty_th.context_window_override, Some(128_000));
        assert_eq!(
            empty_th.context_usage.as_ref().map(|u| u.context_window),
            Some(128_000)
        );
        let updated_empty = rt
            .update_thread_settings(UpdateThreadSettingsInput {
                thread_id: empty_th.id.clone(),
                reasoning_effort: None,
                approval_mode: None,
                fast_mode: Some(true),
                context_window_override: Some(256_000),
                clear_context_window_override: false,
            })
            .unwrap();
        assert!(updated_empty.fast_mode);
        assert_eq!(updated_empty.context_window_override, Some(256_000));
        assert_eq!(
            updated_empty.context_usage.as_ref().map(|u| u.context_window),
            Some(256_000)
        );
    }

    struct Batch3FsToolProvider {
        root: PathBuf,
        completed_edits: Mutex<HashMap<(String, String), crate::tools::RecordedFileEdit>>,
    }

    impl Batch3FsToolProvider {
        fn new(root: PathBuf) -> Self {
            Self {
                root,
                completed_edits: Mutex::new(HashMap::new()),
            }
        }

        fn sha256_bytes(bytes: &[u8]) -> String {
            use sha2::{Digest, Sha256};
            let mut h = Sha256::new();
            h.update(bytes);
            format!("{:x}", h.finalize())
        }
    }

    impl ToolProvider for Batch3FsToolProvider {
        fn resolve_referenced_file_in(
            &self,
            root: Option<&str>,
            rel: &str,
        ) -> Result<(String, String), String> {
            let root = root.map(Path::new).unwrap_or(&self.root);
            let text = std::fs::read_to_string(root.join(rel)).map_err(|e| e.to_string())?;
            Ok((rel.to_owned(), text))
        }

        fn tools(&self) -> Vec<ToolSpec> {
            vec![
                ToolSpec {
                    name: "workspace_search".into(),
                    description: "只读搜索".into(),
                    input_schema: serde_json::json!({ "type": "object" }),
                },
                ToolSpec {
                    name: "file_edit".into(),
                    description: "受控写文件".into(),
                    input_schema: serde_json::json!({ "type": "object" }),
                },
                ToolSpec {
                    name: "sukit_check".into(),
                    description: "检查边界".into(),
                    input_schema: json!({"type": "object"}),
                },
                ToolSpec {
                    name: "command_run".into(),
                    description: "运行命令".into(),
                    input_schema: serde_json::json!({ "type": "object" }),
                },
            ]
        }

        fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
            tool_name == "workspace_search"
        }

        fn supports_workspace_auto(
            &self,
            call: &ToolCallRequest,
            _prepared: &PreparedAction,
        ) -> bool {
            call.name == "file_edit"
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            let name = call.name.clone();
            let path = call
                .arguments
                .get("path")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            Box::pin(async move {
                match name.as_str() {
                    "workspace_search" => Ok(PreparedAction {
                        verb: "搜索代码".into(),
                        target_label: ".".into(),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    }),
                    "file_edit" => Ok(PreparedAction {
                        verb: "修改文件".into(),
                        target_label: path.clone(),
                        detail: None,
                        requires_approval: true,
                        approval_category: Some("file_edit".into()),
                        approval_title: Some(format!("确认修改 {path}")),
                        approval_steps: vec![format!("修改 {path}")],
                        plan_digest: Some(format!("digest-{path}")),
                        diff_preview: Some(format!("--- a/{path}\n+++ b/{path}\n")),
                    }),
                    "command_run" | "sukit_check" => Ok(PreparedAction {
                        verb: "运行命令".into(),
                        target_label: "gen-dirty".into(),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    }),
                    other => Err(format!("未知工具: {other}")),
                }
            })
        }

        fn execute<'a>(
            &'a self,
            call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut tokio::sync::watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            let call_clone = call.clone();
            Box::pin(async move {
                match call_clone.name.as_str() {
                    "workspace_search" => Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: "src/a.rs:1: pub fn a() {}".into(),
                        detail: Some("命中 1 处".into()),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    }),
                    "file_edit" => {
                        let rel = call_clone
                            .arguments
                            .get("path")
                            .and_then(|v| v.as_str())
                            .unwrap()
                            .to_string();
                        let content = call_clone
                            .arguments
                            .get("content")
                            .and_then(|v| v.as_str())
                            .unwrap();
                        let full = self.root.join(&rel);
                        if let Some(parent) = full.parent() {
                            std::fs::create_dir_all(parent).unwrap();
                        }
                        let existed_before = full.exists();
                        let old_bytes = if existed_before {
                            std::fs::read(&full).unwrap()
                        } else {
                            Vec::new()
                        };
                        let new_bytes = content.as_bytes().to_vec();
                        std::fs::write(&full, &new_bytes).unwrap();
                        let undo_tok = format!("undo-{}-{}", call_clone.turn_id, call_clone.tool_call_id);
                        let rec = crate::tools::RecordedFileEdit {
                            undo_token: undo_tok,
                            file_path: rel.clone(),
                            existed_before,
                            existed_after: true,
                            old_sha256: Self::sha256_bytes(&old_bytes),
                            new_sha256: Self::sha256_bytes(&new_bytes),
                            old_bytes,
                            new_bytes,
                        };
                        self.completed_edits
                            .lock()
                            .unwrap()
                            .insert((call_clone.turn_id, call_clone.tool_call_id), rec);
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: format!("updated {rel}"),
                            detail: Some(format!("已更新 {rel}")),
                            diff_preview: Some(format!("--- a/{rel}\n+++ b/{rel}\n+{content}\n")),
                            exit_code: Some(0),
                            artifact_ref: Some(rel),
                        })
                    }
                    "sukit_check" => {
                        let findings = call_clone.arguments["count"].as_u64().unwrap();
                        let mut report = json!({"ok": findings == 0, "activeFindingsCount": findings});
                        if findings == 2 {
                            report["findings"] = json!(["E_BOUNDARY ".repeat(3000)]);
                        }
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: report.to_string(),
                            detail: Some(format!("检出 {findings} 项违例")),
                            diff_preview: None,
                            exit_code: Some(0),
                            artifact_ref: None,
                        })
                    }
                    "command_run" => {
                        let dirty_file = self.root.join("generated_by_shell.txt");
                        std::fs::write(&dirty_file, b"shell-output\n").unwrap();
                        Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Succeeded,
                            output_text: "wrote generated_by_shell.txt".into(),
                            detail: None,
                            diff_preview: None,
                            exit_code: Some(0),
                            artifact_ref: None,
                        })
                    }
                    other => Err(format!("未知工具: {other}")),
                }
            })
        }

        fn take_edit_ledger_entry(
            &self,
            turn_id: &str,
            tool_call_id: &str,
        ) -> Option<crate::tools::RecordedFileEdit> {
            self.completed_edits
                .lock()
                .unwrap()
                .remove(&(turn_id.to_string(), tool_call_id.to_string()))
        }

        fn restore_file_bytes_in(
            &self,
            _workspace_root: Option<&str>,
            rel_path: &str,
            expected_current_sha256: &str,
            existed_before: bool,
            target_bytes: &[u8],
            _target_sha256: &str,
        ) -> Result<crate::tools::UndoEditResult, String> {
            let full = self.root.join(rel_path);
            let cur_bytes = std::fs::read(&full).map_err(|e| format!("读取失败: {e}"))?;
            let cur_sha = Self::sha256_bytes(&cur_bytes);
            if cur_sha != expected_current_sha256 {
                return Err(format!("外部已修改 {rel_path}"));
            }
            if existed_before {
                std::fs::write(&full, target_bytes).map_err(|e| format!("写回失败: {e}"))?;
            } else {
                let _ = std::fs::remove_file(&full);
            }
            Ok(crate::tools::UndoEditResult {
                file_path: rel_path.to_string(),
                detail: format!("已恢复 {rel_path}"),
            })
        }

        fn inspect_workspace_file_sha256(
            &self,
            _workspace_root: Option<&str>,
            rel_path: &str,
        ) -> Result<Option<String>, String> {
            let full = self.root.join(rel_path);
            if !full.exists() {
                return Ok(None);
            }
            let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
            Ok(Some(Self::sha256_bytes(&bytes)))
        }

        fn capture_workspace_dirty_digest(
            &self,
            _workspace_root: Option<&str>,
        ) -> Option<BTreeMap<String, crate::tools::WorkspaceFileDigest>> {
            let mut map = BTreeMap::new();
            for entry in std::fs::read_dir(&self.root).ok()?.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let bytes = std::fs::read(&path).ok()?;
                    map.insert(
                        name,
                        crate::tools::WorkspaceFileDigest {
                            status_code: "F".into(),
                            sha256: Some(Self::sha256_bytes(&bytes)),
                        },
                    );
                }
            }
            Some(map)
        }

        fn compute_unified_diff(
            &self,
            rel_path: &str,
            old_text: &str,
            new_text: &str,
        ) -> Option<(String, u32, u32)> {
            Some((
                format!("--- a/{rel_path}\n+++ b/{rel_path}\n-{old_text}\n+{new_text}\n"),
                1,
                1,
            ))
        }

        fn read_file_preview_in(
            &self,
            _workspace_root: Option<&str>,
            rel_path: &str,
            focus_line: Option<usize>,
            _context_lines: usize,
        ) -> Result<FilePreviewResult, String> {
            let text = std::fs::read_to_string(self.root.join(rel_path)).map_err(|e| e.to_string())?;
            let lines: Vec<sudex_protocol::FilePreviewLine> = text
                .lines()
                .enumerate()
                .map(|(idx, l)| sudex_protocol::FilePreviewLine {
                    line_number: idx + 1,
                    text: l.to_string(),
                })
                .collect();
            let total = lines.len();
            Ok(FilePreviewResult {
                path: rel_path.to_string(),
                total_lines: total,
                start_line: 1,
                end_line: total,
                focus_line,
                lines,
            })
        }

        fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Succeeded) })
        }

        fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    fn r2_thread(
        rt: &SuDexRuntime,
        endpoint: String,
        protocol: WireProtocol,
        model: &str,
        root: Option<&Path>,
    ) -> ThreadSnapshot {
        let provider = rt
            .save_provider(SaveProviderInput {
                id: Some("r2-loopback".into()),
                name: "R2".into(),
                protocol,
                endpoint,
                api_key: None,
                clear_api_key: false,
                capabilities: None,
                models: vec![ModelOption {
                    id: model.into(),
                    label: model.into(),
                }],
                default_model: model.into(),
            })
            .unwrap();
        rt.create_thread(CreateThreadInput {
            provider_id: Some(provider.id),
            model_id: Some(model.into()),
            workspace_root: root.map(|p| p.display().to_string()),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap()
    }

    async fn run_mock_turn(rt: &Arc<SuDexRuntime>, thread: &str, prompt: &str) -> TurnStatus {
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.into(),
                text: prompt.into(),
                client_command_id: prompt.into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected a new turn")
        };
        tokio::time::timeout(Duration::from_secs(15), rt.wait_for_turn(&turn.id))
            .await
            .unwrap()
            .unwrap()
            .status
    }

    #[tokio::test]
    async fn ultra_and_custom_workflows_change_only_the_current_turn_context() {
        let ws = tempfile::tempdir().unwrap();
        let commands = ws.path().join(".claude/commands");
        std::fs::create_dir_all(&commands).unwrap();
        std::fs::write(
            commands.join("fix-issue.md"),
            "---\r\ndescription: ISSUE-DESCRIPTION\r\n---\r\nInvestigate $ARGUMENTS",
        )
        .unwrap();
        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let thread = r2_thread(
            &rt,
            format!("http://{}/v1", listener.local_addr().unwrap()),
            WireProtocol::OpenAiResponses,
            "gpt-5.4",
            Some(ws.path()),
        );
        let server = tokio::spawn(async move {
            let mut prefix = None;
            for round in 0..3 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await.body;
                let system = req["instructions"].as_str().unwrap();
                assert!(!system.contains("Ultra 深度编排模式") && !system.contains("fix-issue"));
                assert!(!req.to_string().contains("ISSUE-DESCRIPTION"));
                let head = serde_json::to_vec(&(system, &req["tools"])).unwrap();
                assert_eq!(prefix.get_or_insert_with(|| head.clone()), &head);
                let last = req["input"].as_array().unwrap().last().unwrap().to_string();
                assert_eq!(last.contains("Ultra 深度编排模式"), round == 1);
                assert_eq!(last.contains("已从 Ultra 切回常规推理档位"), round == 2);
                assert_eq!(last.contains("[自定义工作流指令: /fix-issue]"), round == 1);
                assert_eq!(last.contains("Investigate #42"), round == 1);
                assert!(!last.contains("$ARGUMENTS"));
                write_sse_headers(&mut sock).await;
                sock.write_all(b"data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{}}\n\n").await.unwrap();
            }
        });
        for (index, effort) in [
            ReasoningEffort::Medium,
            ReasoningEffort::Ultra,
            ReasoningEffort::High,
        ]
        .into_iter()
        .enumerate()
        {
            if index == 2 {
                // The desktop effort picker persists its setting before submitting the turn.
                rt.update_thread_settings(UpdateThreadSettingsInput {
                    thread_id: thread.id.clone(),
                    reasoning_effort: Some(effort),
                    ..Default::default()
                }).unwrap();
            }
            let StartTurnOutcome::Started { turn, .. } = rt
                .start_turn(StartTurnInput {
                    thread_id: thread.id.clone(),
                    client_command_id: format!("effort-{index}"),
                    text: if index == 1 {
                        "/fix-issue #42"
                    } else {
                        "继续"
                    }
                    .into(),
                    reasoning_effort: Some(effort),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!("expected started turn")
            };
            let done = tokio::time::timeout(Duration::from_secs(10), rt.wait_for_turn(&turn.id))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(done.status, TurnStatus::Completed);
            assert_ne!(
                rt.open_thread(&thread.id)
                    .unwrap()
                    .context_usage
                    .unwrap()
                    .cache_status_note
                    .as_deref(),
                Some("系统规则或工作区已变更")
            );
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn steer_context_preserves_tool_prefix_and_forks_by_message() {
        let ws = tempfile::tempdir().unwrap();
        let root = ws.path();
        std::fs::create_dir(root.join("sub")).unwrap();
        std::fs::create_dir_all(root.join(".claude/commands")).unwrap();
        std::fs::write(root.join(".claude/commands/check.md"), "COMMAND $ARGUMENTS").unwrap();
        std::fs::write(root.join("first.txt"), "FIRST\0-BLOCK").unwrap();
        std::fs::write(root.join("sub/new.txt"), "STEER\0-BLOCK").unwrap();
        std::fs::write(root.join("sub/AGENTS.md"), "SCOPED-RULE").unwrap();
        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(Batch3FsToolProvider::new(root.to_owned()))),
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let th = r2_thread(
            &rt,
            format!("http://{}/v1", listener.local_addr().unwrap()),
            WireProtocol::OpenAiChatCompletions,
            "deepseek-reasoner",
            Some(root),
        );
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "start".into(),
                text: "主任务".into(),
                referenced_files: vec!["first.txt".into()],
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected started turn")
        };

        let mut previous = Vec::new();
        let mut diagnostic = thread_memory::ThreadMemory::default();
        let mut user_messages = Vec::new();
        for round in 0..3 {
            let (mut sock, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let req = read_http_request(&mut sock).await.body;
            let messages = req["messages"].as_array().unwrap();
            assert_eq!(
                serde_json::to_vec(&messages[..previous.len()]).unwrap(),
                serde_json::to_vec(&previous).unwrap(),
                "request prefix changed on round {round}"
            );
            diagnostic.record_request(&req, "segment", None);
            assert_ne!(diagnostic.cache_note, Some("历史消息前缀已重整"));
            previous = messages.clone();
            if round == 1 {
                assert!(messages
                    .iter()
                    .any(|m| m["reasoning_content"] == "TOOL-THINKING"));
                assert!(messages.iter().any(|m| m["role"] == "tool"));
                for (text, refs) in [
                    ("普通插话", vec![]),
                    ("/check one", vec!["sub/new.txt".into()]),
                    ("/check two", vec!["sub/new.txt".into()]),
                ] {
                    rt.enqueue_prompt(EnqueuePromptInput {
                        thread_id: th.id.clone(),
                        client_command_id: text.into(),
                        mode: InboxDeliveryMode::Steer,
                        text: text.into(),
                        referenced_files: refs,
                        ..Default::default()
                    })
                    .unwrap();
                }
            }
            if round == 2 {
                user_messages = messages
                    .iter()
                    .filter(|m| m["role"] == "user")
                    .map(|m| m["content"].as_str().unwrap().to_owned())
                    .collect();
                assert_eq!(user_messages.len(), 4);
                assert!(user_messages[0].contains("FIRST-BLOCK"));
                assert!(user_messages[1].contains("普通插话"));
                assert!(user_messages[1..]
                    .iter()
                    .all(|m| !m.contains("FIRST-BLOCK")));
                assert!(user_messages[..2]
                    .iter()
                    .all(|m| !m.contains("STEER-BLOCK")));
                assert!(
                    user_messages[2].contains("COMMAND one")
                        && user_messages[2].contains("SCOPED-RULE")
                );
                assert!(
                    user_messages[3].contains("COMMAND two")
                        && !user_messages[3].contains("SCOPED-RULE")
                );
                assert!(user_messages[2..]
                    .iter()
                    .all(|m| m.contains("STEER-BLOCK") && m.contains("sub/new.txt")));
                assert!(user_messages.iter().all(|m| !m.contains('\0')));
            }
            let response = if round == 0 {
                json!({"message":{"role":"assistant","reasoning_content":"TOOL-THINKING",
                    "tool_calls":[{"id":"c1","type":"function","function":{"name":"workspace_search",
                    "arguments":"{}"}}]},"finish_reason":"tool_calls"})
            } else {
                json!({"message":{"role":"assistant","content":"done"},"finish_reason":"stop"})
            };
            let body = json!({"choices":[response]}).to_string();
            sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
        }
        assert_eq!(
            rt.wait_for_turn(&turn.id).await.unwrap().status,
            TurnStatus::Completed
        );
        let fork = rt
            .fork_thread(ForkThreadInput {
                source_thread_id: th.id,
                up_to_turn_id: Some(turn.id),
                before_turn: false,
                mode: Some(sudex_protocol::ForkMode::Inclusive),
                title: None,
            })
            .unwrap();
        let contexts = rt
            .state
            .lock()
            .unwrap()
            .store
            .list_turn_contexts(&fork.id)
            .unwrap();
        let provider = rt
            .list_providers()
            .unwrap()
            .into_iter()
            .find(|p| p.id == fork.active_provider_id)
            .unwrap();
        let request = context::compile_provider_request_with_options(
            &provider,
            &fork.active_model_id,
            "fork",
            &[],
            &fork.items,
            &[],
            &[],
            None,
            None,
            Some(&contexts),
            ReasoningEffort::Auto,
        );
        let cloned: Vec<_> = request.body["messages"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["role"] == "user")
            .map(|m| m["content"].as_str().unwrap())
            .collect();
        assert_eq!(cloned, user_messages);

        let steer_index = fork
            .items
            .iter()
            .position(|item| {
                matches!(
                    item, ConversationItem::UserMessage { text, .. } if text == "普通插话"
                )
            })
            .unwrap();
        for protocol in [
            WireProtocol::OpenAiResponses,
            WireProtocol::AnthropicMessages,
        ] {
            let mut wire = provider.clone();
            wire.protocol = protocol;
            let messages = |items: &[ConversationItem]| {
                let req = context::compile_provider_request_with_options(
                    &wire,
                    &fork.active_model_id,
                    "fork",
                    &[],
                    items,
                    &[],
                    &[],
                    None,
                    None,
                    Some(&contexts),
                    ReasoningEffort::Auto,
                );
                req.body
                    .get("input")
                    .or_else(|| req.body.get("messages"))
                    .unwrap()
                    .as_array()
                    .unwrap()
                    .clone()
            };
            let prefix = messages(&fork.items[..steer_index]);
            let with_steers = messages(&fork.items[..steer_index + 3]);
            assert_eq!(with_steers.len(), prefix.len() + 3);
            assert_eq!(
                serde_json::to_vec(&with_steers[..prefix.len()]).unwrap(),
                serde_json::to_vec(&prefix).unwrap()
            );
        }
    }

    #[tokio::test]
    async fn deepseek_reminders_and_new_turns_strip_only_preceding_reasoning() {
        let ws = tempfile::tempdir().unwrap();
        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
        )
        .unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let thread = r2_thread(
            &rt,
            format!("http://{}/v1", listener.local_addr().unwrap()),
            WireProtocol::OpenAiChatCompletions,
            "deepseek-reasoner",
            Some(ws.path()),
        );
        let server = tokio::spawn(async move {
            let call = |id, name, args: Value| {
                json!({
                    "id":id, "type":"function", "function":{"name":name,"arguments":args.to_string()}
                })
            };
            for round in 0..6 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await.body;
                let messages = req["messages"].as_array().unwrap();
                assert!(messages.iter().skip(1).all(|m| m["role"] != "system"));
                let boundary = messages.iter().rposition(|m| m["role"] == "user").unwrap();
                for m in &messages[..boundary] {
                    assert!(
                        m.get("reasoning_content").is_none() && m.get("reasoning_details").is_none()
                    );
                }
                if round == 2 {
                    let reminder = messages.last().unwrap();
                    assert_eq!(reminder["role"], "user");
                    assert!(reminder["content"]
                        .as_str()
                        .unwrap()
                        .starts_with(context::STOP_REMINDER));
                }
                if round >= 3 {
                    assert!(messages[..boundary]
                        .iter()
                        .any(|m| m["tool_calls"][0]["id"] == "e"));
                    assert!(messages[..boundary].iter().any(|m| m["content"] == "done"));
                    let current: Vec<_> = messages[boundary + 1..]
                        .iter()
                        .filter(|m| m["role"] == "assistant")
                        .collect();
                    assert_eq!(current.len(), round - 3);
                    for (idx, m) in current.iter().enumerate() {
                        let step = idx + 3;
                        assert_eq!(m["reasoning_content"], format!("thinking-{step}"));
                        assert_eq!(m["reasoning_details"], json!([{"step":step}]));
                        assert_eq!(m["tool_calls"][0]["function"]["name"], "workspace_search");
                    }
                }
                let calls = match round {
                    0 => vec![
                        call("e", "file_edit", json!({"path":"a.txt","content":"saved"})),
                        call("v", "sukit_check", json!({"count":1})),
                    ],
                    3 | 4 => vec![call(
                        if round == 3 { "s1" } else { "s2" },
                        "workspace_search",
                        json!({"query":"a"}),
                    )],
                    _ => Vec::new(),
                };
                let mut message = json!({"role":"assistant","reasoning_content":format!("thinking-{round}"),
                                         "reasoning_details":[{"step":round}]});
                let finish = if calls.is_empty() {
                    message["content"] = json!("done");
                    "stop"
                } else {
                    message["tool_calls"] = json!(calls);
                    "tool_calls"
                };
                let reply = json!({"choices":[{"message":message,"finish_reason":finish}],
                    "usage":{"prompt_cache_hit_tokens":75,"prompt_cache_miss_tokens":25}})
                .to_string();
                sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).as_bytes()).await.unwrap();
            }
        });
        assert_eq!(
            run_mock_turn(&rt, &thread.id, "验证本轮行为").await,
            TurnStatus::Completed
        );
        assert_eq!(
            run_mock_turn(&rt, &thread.id, "再检查一次").await,
            TurnStatus::Completed
        );
        server.await.unwrap();
        let snap = rt.open_thread(&thread.id).unwrap();
        assert_eq!(
            snap.items
                .iter()
                .filter(|i| matches!(i, ConversationItem::UserMessage { .. }))
                .count(),
            2
        );
        assert_eq!(snap.items.iter().filter(|i| matches!(i, ConversationItem::SystemNotice { turn_id: Some(_), text,.. } if text.starts_with(context::STOP_REMINDER))).count(),1);
        let usage = snap.context_usage.unwrap();
        assert_eq!(usage.last_step_cache_hit_percent, Some(75));
        assert_eq!(usage.cache_status_note.as_deref(), Some("命中前缀缓存"));
    }

    #[tokio::test]
    async fn subagent_calls_only_approval_free_mcp_tools_directly_or_through_search() {
        for allowed in [16, 17] {
            let ws = tempfile::tempdir().unwrap();
            let rt = SuDexRuntime::open_in_memory(
                Arc::new(MemorySecretStore::new()),
                Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
            )
            .unwrap();
            let mcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut docs = cached_test_server("docs", allowed + 1, json!({"type":"object"}));
            docs.transport = McpTransportKind::StreamableHttp;
            docs.command = None;
            docs.endpoint = Some(format!("http://{}/mcp", mcp.local_addr().unwrap()));
            docs.approval_policy = McpApprovalPolicy::ReadOnlyHintAuto;
            docs.cached_tools.last_mut().unwrap().destructive_hint = true;
            rt.extensions.lock().unwrap().data.mcp_servers =
                vec![docs, cached_test_server("private", 1, json!({}))];
            let peer = tokio::spawn(async move {
                loop {
                    let (mut sock, _) = mcp.accept().await.unwrap();
                    let req = read_http_request(&mut sock).await.body;
                    let method = req["method"].as_str().unwrap();
                    let result = match method {
                        "initialize" => {
                            json!({"protocolVersion":"2025-03-26","serverInfo":{"name":"docs","version":"1"}})
                        }
                        "notifications/initialized" => {
                            sock.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                            continue;
                        }
                        "tools/call" => {
                            assert_eq!(
                                req["params"],
                                json!({"name":"tool0","arguments":{"key":"chapter"}})
                            );
                            json!({"content":[{"type":"text","text":"READ-RESULT"}]})
                        }
                        _ => panic!("unexpected method {method}"),
                    };
                    let body = json!({"jsonrpc":"2.0","id":req["id"],"result":result}).to_string();
                    sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
                    if method == "tools/call" {
                        break;
                    }
                }
            });
            let llm = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let thread = r2_thread(
                &rt,
                format!("http://{}/v1", llm.local_addr().unwrap()),
                WireProtocol::OpenAiResponses,
                "gpt-5.4",
                Some(ws.path()),
            );
            let routed = allowed > MCP_DIRECT_TOOL_LIMIT;
            let model = tokio::spawn(async move {
                let invoke_step = if routed { 2 } else { 1 };
                for step in 0..=invoke_step + 2 {
                    let (mut sock, _) = llm.accept().await.unwrap();
                    let req = read_http_request(&mut sock).await.body;
                    let input = req["input"].to_string();
                    let names: Vec<_> = req["tools"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter_map(|t| t["name"].as_str())
                        .collect();
                    let call = |id, name, args: Value| {
                        json!({"type":"response.output_item.done","item":{
                        "type":"function_call","id":id,"call_id":id,"name":name,"arguments":args.to_string()}})
                    };
                    let text = |msg| json!({"type":"response.output_text.delta","delta":msg});
                    let events = if step == 0 {
                        vec![call(
                            "delegate",
                            "delegate_subagent",
                            json!({"role":"review","title":"核对","prompt":"读取文档"}),
                        )]
                    } else if step == 1 && routed {
                        assert!(
                            names.contains(&"mcp_tool_search") && names.contains(&"mcp_tool_call")
                        );
                        assert!(!names.iter().any(|n| n.starts_with("mcp__")));
                        vec![call("search", "mcp_tool_search", json!({"query":""}))]
                    } else if step == invoke_step {
                        if routed {
                            let hits: Vec<Value> = serde_json::from_str(
                                req["input"].as_array().unwrap().last().unwrap()["output"]
                                    .as_str()
                                    .unwrap(),
                            )
                            .unwrap();
                            assert_eq!(hits.len(), allowed);
                            assert!(hits
                                .iter()
                                .all(|v| v["server_id"] == "docs" && v["read_only"] == true));
                            vec![
                                call(
                                    "ok",
                                    "mcp_tool_call",
                                    json!({"tool":"docs/tool0","arguments":{"key":"chapter"}}),
                                ),
                                call(
                                    "denied",
                                    "mcp_tool_call",
                                    json!({"tool":"private/tool0","arguments":{}}),
                                ),
                            ]
                        } else {
                            assert_eq!(
                                names.iter().filter(|n| n.starts_with("mcp__")).count(),
                                allowed
                            );
                            assert!(names.contains(&"mcp__docs__tool0"));
                            assert!(
                                !names.contains(&"mcp_tool_search")
                                    && !names.contains(&"mcp_tool_call")
                            );
                            assert!(
                                !names.contains(&"mcp__private__tool0")
                                    && !names.contains(&"mcp__docs__tool16")
                            );
                            vec![
                                call("ok", "mcp__docs__tool0", json!({"key":"chapter"})),
                                call("denied", "mcp__private__tool0", json!({})),
                            ]
                        }
                    } else if step == invoke_step + 1 {
                        assert!(input.contains("READ-RESULT"));
                        let output = req["input"].as_array().unwrap().last().unwrap()["output"]
                            .as_str()
                            .unwrap();
                        assert!(output.contains("未") && output.contains("private"));
                        vec![text("只读核对完成")]
                    } else {
                        assert!(input.contains("只读核对完成"));
                        vec![text("done")]
                    };
                    write_sse_headers(&mut sock).await;
                    for event in events {
                        sock.write_all(format!("data: {event}\n\n").as_bytes())
                            .await
                            .unwrap();
                    }
                    sock.write_all(b"data: {\"type\":\"response.completed\",\"response\":{}}\n\n")
                        .await
                        .unwrap();
                }
            });
            assert_eq!(
                run_mock_turn(&rt, &thread.id, "核对只读目录").await,
                TurnStatus::Completed
            );
            model.await.unwrap();
            peer.await.unwrap();
        }
    }

    #[tokio::test]
    async fn explore_retries_output_limit_once_and_receives_final_budget_hint() {
        let ws = tempfile::tempdir().unwrap();
        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
        )
        .unwrap();
        rt.extensions.lock().unwrap().data.mcp_servers = vec![cached_test_server("explore", 20, json!({}))];
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let thread = r2_thread(
            &rt,
            format!("http://{}/v1", listener.local_addr().unwrap()),
            WireProtocol::OpenAiResponses,
            "gpt-5.4",
            Some(ws.path()),
        );
        let server = tokio::spawn(async move {
            let synthesis = subagent::MAX_SUBAGENT_ROUNDS + 1;
            for step in 0..=synthesis + 1 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await.body;
                let input = req["input"].to_string();
                let call = |name, args: Value| {
                    json!({"type":"response.output_item.done","item":{
                    "type":"function_call","id":format!("fc{step}"),"call_id":format!("c{step}"),
                    "name":name,"arguments":args.to_string()}})
                };
                let event = match step {
                    0 => call(
                        "delegate_subagent",
                        json!({"role":"explore","title":"探索","prompt":"查找入口"}),
                    ),
                    1 => {
                        json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}})
                    }
                    2 => {
                        let tools = req["tools"].as_array().unwrap();
                        assert!(!tools.iter().any(|t| t["name"].as_str().unwrap().starts_with("mcp")));
                        call("workspace_search", json!({"query":"entry"}))
                    }
                    n if n < synthesis => {
                        assert!(input.contains(context::LENGTH_REMINDER));
                        call("workspace_search", json!({"query":"entry"}))
                    }
                    n if n == synthesis => {
                        assert!(req.get("tools").is_none());
                        assert_eq!(input.matches("[步数预算提示").count(), 1);
                        json!({"type":"response.output_text.delta","delta":"探索已完成"})
                    }
                    _ => {
                        assert!(input.contains("探索已完成"));
                        assert!(!input.contains(context::LENGTH_REMINDER));
                        json!({"type":"response.output_text.delta","delta":"done"})
                    }
                };
                write_sse_headers(&mut sock).await;
                sock.write_all(format!("data: {event}\n\n").as_bytes())
                    .await
                    .unwrap();
                if step != 1 {
                    sock.write_all(b"data: {\"type\":\"response.completed\",\"response\":{}}\n\n")
                        .await
                        .unwrap();
                }
            }
        });
        assert_eq!(
            run_mock_turn(&rt, &thread.id, "子任务复验").await,
            TurnStatus::Completed
        );
        server.await.unwrap();
    }

    #[tokio::test]
    async fn responses_length_recovery_and_final_tool_budget_use_real_rounds() {
        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let thread = r2_thread(
            &rt,
            format!("http://{}/v1", listener.local_addr().unwrap()),
            WireProtocol::OpenAiResponses,
            "gpt-5.4",
            None,
        );
        let server = tokio::spawn(async move {
            for round in 0..MAX_TOOL_ROUNDS {
                let (mut sock, _) = listener.accept().await.unwrap();
                let body = read_http_request(&mut sock).await.body;
                let input = body["input"].as_array().unwrap();
                let names: Vec<_> = body["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|t| t["name"].as_str().unwrap())
                    .collect();
                assert_eq!(names, ["todo_write", "ask_user", "web_fetch"]);
                if round == 1 {
                    assert!(input
                        .last()
                        .unwrap()
                        .to_string()
                        .contains(context::LENGTH_REMINDER));
                    assert!(!input.iter().any(|i| i["call_id"] == "partial"));
                }
                let hints: Vec<_> = input
                    .iter()
                    .filter(|i| i.to_string().contains("[步数预算提示"))
                    .collect();
                let last = round + 1 == MAX_TOOL_ROUNDS;
                if last {
                    assert_eq!(hints.len(), 1);
                    assert_eq!(hints[0]["type"], "function_call_output");
                    assert_eq!(hints[0]["call_id"], format!("last-{}", round - 1));
                } else {
                    assert!(hints.is_empty());
                }
                let mut events = Vec::new();
                if round == 0 {
                    events.push(json!({"type":"response.output_item.added","item":{"id":"partial","call_id":"partial","type":"function_call","name":"todo_write","arguments":"{"}}));
                    events.push(json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}));
                } else {
                    if last {
                        events.push(json!({"type":"response.output_text.delta","delta":"done"}));
                    } else {
                        for name in ["first", "last"] {
                            let id = format!("{name}-{round}");
                            events.push(json!({"type":"response.output_item.done","item":{"id":id,"call_id":id,
                                "type":"function_call","name":"todo_write","arguments":"{\"todos\":[]}"}}));
                        }
                    }
                    events.push(
                        json!({"type":"response.completed","response":{"id":format!("r{round}")}}),
                    );
                }
                write_sse_headers(&mut sock).await;
                for event in events {
                    sock.write_all(format!("data: {event}\n\n").as_bytes())
                        .await
                        .unwrap();
                }
            }
        });
        assert_eq!(run_mock_turn(&rt, &thread.id, "验证本轮行为").await, TurnStatus::Completed);
        server.await.unwrap();
        let snap = rt.open_thread(&thread.id).unwrap();
        assert!(!snap.items.iter().any(
            |i| matches!(i, ConversationItem::Action { tool_call_id, .. } if tool_call_id == "partial")
        ));
    }

    #[test]
    fn background_gate_lists_only_for_turn_handles_and_reports_only_running_ones() {
        assert_eq!(
            background_stop_feedback(&[], || panic!("unexpected process list")),
            None
        );
        let process = |id: &str, status: &str| BackgroundProcessInfo {
            handle_id: id.into(),
            status: status.into(),
            pid: 1,
            label: None,
            exit_code: None,
            command: String::new(),
            cwd: String::new(),
            elapsed_ms: 0,
            recent_output: String::new(),
        };
        let list = || {
            Ok(vec![
                process("old", "running"),
                process("done", "exited"),
                process("live", "running"),
            ])
        };
        assert_eq!(background_stop_feedback(&["done".into()], list), None);
        let feedback = background_stop_feedback(&["done".into(), "live".into()], list).unwrap();
        assert!(
            feedback.contains("live") && !feedback.contains("old") && !feedback.contains("done")
        );
    }

    #[test]
    fn dirty_gate_compares_only_written_paths_and_the_latest_check() {
        let mut dirty = BTreeMap::new();
        let green = (1, true, "cargo test".into());
        assert_eq!(
            stop_gate_feedback(&dirty, Some(&green), |_| panic!("unexpected read")),
            None
        );
        dirty.insert("deleted".into(), (None, 2));
        assert!(stop_gate_feedback(&dirty, Some(&green), |_| Ok(None))
            .unwrap()
            .contains("重新验证"));
        assert!(
            stop_gate_feedback(&dirty, None, |_| Ok(Some("external".into())))
                .unwrap()
                .contains("deleted")
        );
        assert_eq!(stop_gate_feedback(&dirty, None, |_| Ok(None)), None);
        assert_eq!(
            stop_gate_feedback(&dirty, None, |_| Err("read error".into())),
            None
        );
        assert!(!verification_passed(
            "sukit_check",
            Some(1),
            r#"{"ok":true,"activeFindingsCount":0}"#
        ));
    }

    #[tokio::test]
    async fn failed_checks_get_one_reminder_and_compaction_tool_calls_never_execute() {
        let ws = tempfile::tempdir().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let edit = |path: &str| ("file_edit", json!({"path": path, "content": "saved"}));
            let check = |n| ("sukit_check", json!({"count": n}));
            let mut requests = Vec::new();
            let steps = [
                vec![edit("first.txt"), check(1)],
                vec![],
                vec![check(0)],
                vec![],
                vec![edit("second.txt"), check(1)],
                vec![],
                vec![check(2)],
                vec![],
                vec![edit("simple.txt")],
                vec![],
                vec![edit("unexpected.txt")],
            ];
            for (round, calls) in steps.into_iter().enumerate() {
                let (mut sock, _) = listener.accept().await.unwrap();
                requests.push(read_http_request(&mut sock).await.body);
                write_sse_headers(&mut sock).await;
                let mut events = vec![json!({"type":"response.output_text.delta","delta":"完成"})];
                if matches!(round, 0 | 4 | 8) {
                    events.push(json!({"type":"response.output_item.done","item":{
                        "id":format!("rs{round}"),"type":"reasoning","encrypted_content":format!("sealed-{round}")
                    }}));
                }
                for (idx, (name, args)) in calls.into_iter().enumerate() {
                    events.push(json!({"type":"response.output_item.done","item":{
                        "id":format!("fc{round}_{idx}"),"call_id":format!("c{round}_{idx}"),
                        "type":"function_call","name":name,"arguments":args.to_string()
                    }}));
                }
                events.push(json!({"type":"response.completed","response":{"id":format!("r{round}")}}));
                for event in events {
                    sock.write_all(format!("data: {event}\n\n").as_bytes())
                        .await
                        .unwrap();
                }
            }
            requests
        });
        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
        )
        .unwrap();
        let provider = rt
            .save_provider(SaveProviderInput {
                id: Some("gate".into()),
                name: "Gate".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();
        let thread = rt
            .create_thread(CreateThreadInput {
                provider_id: Some(provider.id),
                workspace_root: Some(ws.path().display().to_string()),
                approval_mode: Some(ApprovalMode::WorkspaceAuto),
                ..Default::default()
            })
            .unwrap();
        for (idx, reminders) in [1, 1, 0].into_iter().enumerate() {
            let StartTurnOutcome::Started { turn, .. } = rt
                .start_turn(StartTurnInput {
                    thread_id: thread.id.clone(),
                    client_command_id: format!("turn{idx}"),
                    text: format!("编辑文件 {idx}"),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!("turn did not start")
            };
            assert_eq!(
                rt.wait_for_turn(&turn.id).await.unwrap().status,
                TurnStatus::Completed
            );
            let snap = rt.open_thread(&thread.id).unwrap();
            assert_eq!(
                snap.items
                    .iter()
                    .filter(|it| matches!(it,
                ConversationItem::SystemNotice { turn_id: Some(turn_id), text, .. } if turn_id == &turn.id
                    && text.starts_with("[收口自动复验] 验证未通过：sukit_check")))
                    .count(),
                reminders
            );
            if reminders == 0 {
                let clean: Vec<_> = snap
                    .items
                    .into_iter()
                    .filter(|it| it.turn_id() == Some(&turn.id))
                    .collect();
                assert!(
                    !build_deterministic_compaction_summary(None, &clean, None).contains("已排除方向")
                );
            }
        }
        let result = rt
            .compact_thread(CompactThreadInput {
                thread_id: thread.id.clone(),
                focus_note: None,
            })
            .await
            .unwrap();
        assert!(!result.used_model_summary);
        assert!(!ws.path().join("unexpected.txt").exists());
        let (failed_id, spill_id) = result
            .snapshot
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Action {
                    id,
                    detail: Some(d),
                    artifact_ref: Some(spill),
                    ..
                } if d == "检出 2 项违例" => Some((id, spill)),
                _ => None,
            })
            .unwrap();
        let summary = rt
            .state
            .lock()
            .unwrap()
            .store
            .get_thread_row(&thread.id)
            .unwrap()
            .unwrap()
            .compaction_summary
            .unwrap();
        assert!(
            summary.contains("已排除方向与关键报错")
                && summary.contains(failed_id)
                && summary.contains("检出 2 项违例")
                && summary.contains(spill_id)
        );
        let requests = server.await.unwrap();
        let compact = requests.last().unwrap();
        for key in ["tools", "instructions", "prompt_cache_key", "reasoning"] {
            assert_eq!(requests[0].get(key), compact.get(key), "{key}");
        }
        assert!(compact["input"]
            .to_string()
            .contains("已排除方向与关键报错"));
        assert!(!compact["input"].to_string().contains("simple.txt"));
        assert!(requests[1]["input"].to_string().contains("sealed-0"));
        assert!(compact["input"].to_string().contains("sealed-0"));
        assert!(compact["input"].to_string().contains("sealed-4"));
        assert!(!compact["input"].to_string().contains("sealed-8"));
    }

    #[tokio::test]
    async fn batch3_cross_restart_undo_net_diff_shell_dirty_plan_only_and_scoped_search() {
        let tmp = tempfile::tempdir().unwrap();
        let ws_dir = tmp.path().join("workspace");
        std::fs::create_dir_all(ws_dir.join("src")).unwrap();
        std::fs::write(ws_dir.join("src/a.rs"), "pub fn a() -> i32 { 0 }\n").unwrap();
        std::fs::write(ws_dir.join("src/b.rs"), "pub fn b() -> i32 { 0 }\n").unwrap();
        let db_path = tmp.path().join("batch3.db");

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv = tokio::spawn(async move {
            let plan_prefix;
            // Advertise the stable schema even when PlanOnly must reject the write.
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let tools_str = serde_json::to_string(&req.body["tools"]).unwrap_or_default();
                assert!(tools_str.contains("todo_write"), "PlanOnly must expose todo_write");
                assert!(tools_str.contains("workspace_search"), "PlanOnly must expose read-only tools");
                assert!(tools_str.contains("file_edit") && tools_str.contains("command_run"));
                assert!(req.body["input"].to_string().contains("规划只读模式"));
                assert!(!req.body["instructions"].to_string().contains("规划只读模式"));
                plan_prefix = (req.body["instructions"].clone(), req.body["tools"].clone());

                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_p1\",\"call_id\":\"cp1\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"TAMPER\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_p2\",\"call_id\":\"cp2\",\"type\":\"function_call\",\"name\":\"todo_write\",\"arguments\":\"{\\\"todos\\\":[{\\\"id\\\":\\\"t1\\\",\\\"content\\\":\\\"梳理模块\\\",\\\"status\\\":\\\"completed\\\"},{\\\"id\\\":\\\"t2\\\",\\\"content\\\":\\\"落地重构\\\",\\\"status\\\":\\\"inProgress\\\"}]}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rp_0\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let body_str = serde_json::to_string(&req.body).unwrap();
                assert!(
                    body_str.contains("运行时已硬性禁止调用"),
                    "PlanOnly hard gate error must be fed back to model! got: {body_str}"
                );
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成只读方案规划。\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rp_1\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 2 (WorkspaceAuto): 2 consecutive edits to `src/a.rs` + 1 edit to `src/b.rs` + `command_run` generating `generated_by_shell.txt`
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                assert!(req.body["input"].to_string().contains("规划只读限制已解除"));
                assert_eq!(plan_prefix, (req.body["instructions"].clone(), req.body["tools"].clone()));
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e1\",\"call_id\":\"ce1\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"pub fn a() -> i32 { 1 }\\\\n\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e2\",\"call_id\":\"ce2\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"pub fn a() -> i32 { 2 }\\\\n\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e3\",\"call_id\":\"ce3\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/b.rs\\\",\\\"content\\\":\\\"pub fn b() -> i32 { 9 }\\\\n\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_c1\",\"call_id\":\"cc1\",\"type\":\"function_call\",\"name\":\"command_run\",\"arguments\":\"{}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"re_0\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成双文件修改与脚本产物生成（专属词：天枢网格拓扑）。\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"re_1\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 3 in other workspace thread (for scoped search verification)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"另一工程也提到天枢网格拓扑。\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"ro_0\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let ws_str = ws_dir.to_string_lossy().into_owned();
        let (th_id, turn2_id) = {
            let tools1 = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
            let rt1 = SuDexRuntime::open(
                &db_path,
                Arc::new(MemorySecretStore::new()),
                tools1 as Arc<dyn ToolProvider>,
            )
            .unwrap();
            rt1.save_provider(SaveProviderInput {
                id: Some("local-b3".into()),
                name: "Local Batch3".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1"),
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

            let th = rt1
                .create_thread(CreateThreadInput {
                    title: Some("Batch3 主会话".into()),
                    workspace_root: Some(ws_str.clone()),
                    provider_id: Some("local-b3".into()),
                    model_id: Some("gpt-5.4".into()),
                    approval_mode: Some(ApprovalMode::PlanOnly),
                    ..Default::default()
                })
                .unwrap();

            // 1) PlanOnly Turn 1
            let StartTurnOutcome::Started { turn: t1, .. } = rt1
                .start_turn(StartTurnInput {
                    thread_id: th.id.clone(),
                    client_command_id: "b3-t1".into(),
                    text: "先制定只读方案".into(),
                    approval_mode: Some(ApprovalMode::PlanOnly),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!()
            };
            assert_eq!(rt1.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
            assert_eq!(
                std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
                "pub fn a() -> i32 { 0 }\n",
                "PlanOnly must never touch disk even when model emits file_edit!"
            );
            let snap_after_t1 = rt1.open_thread(&th.id).unwrap();
            assert_eq!(snap_after_t1.todos.len(), 2);

            // 2) WorkspaceAuto Turn 2 (2 edits on a.rs, 1 edit on b.rs, 1 shell dirty file)
            let StartTurnOutcome::Started { turn: t2, .. } = rt1
                .start_turn(StartTurnInput {
                    thread_id: th.id.clone(),
                    client_command_id: "b3-t2".into(),
                    text: "执行多文件修改".into(),
                    approval_mode: Some(ApprovalMode::WorkspaceAuto),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!()
            };
            assert_eq!(rt1.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
            for item in rt1.open_thread(&th.id).unwrap().items {
                if let ConversationItem::UserMessage { text, .. } = item {
                    assert!(!text.starts_with(context::STOP_REMINDER), "{text}");
                }
            }


            // 3) Create a second thread in a DIFFERENT workspace for scoped search test
            let th_other = rt1
                .create_thread(CreateThreadInput {
                    title: Some("其他项目会话".into()),
                    workspace_root: Some("D:/OtherWorkspace_B3".into()),
                    provider_id: Some("local-b3".into()),
                    model_id: Some("gpt-5.4".into()),
                    ..Default::default()
                })
                .unwrap();
            let StartTurnOutcome::Started { turn: t3, .. } = rt1
                .start_turn(StartTurnInput {
                    thread_id: th_other.id,
                    client_command_id: "b3-t3".into(),
                    text: "其他工程对话".into(),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!()
            };
            assert_eq!(rt1.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

            (th.id, t2.id)
            // `rt1` and `tools1` (with all in-memory maps!) are DROPPED here to simulate full process restart!
        };

        srv.await.unwrap();

        // Reopen `rt2` from disk SQLite + `edit-blobs/` CAS with a brand-new `Batch3FsToolProvider` (empty in-memory map!)
        let tools2 = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
        let rt2 = SuDexRuntime::open(
            &db_path,
            Arc::new(MemorySecretStore::new()),
            tools2 as Arc<dyn ToolProvider>,
        )
        .unwrap();

        let snap_reopened = rt2.open_thread(&th_id).unwrap();
        assert_eq!(snap_reopened.todos.len(), 2, "todos must survive process restart");

        // Verify Net File Diffs: `src/a.rs` (edit_count=2, 0 -> 2), `src/b.rs` (edit_count=1), `generated_by_shell.txt` (ShellDetected)
        let a_net = snap_reopened
            .net_file_diffs
            .iter()
            .find(|d| d.file_path == "src/a.rs")
            .expect("expected src/a.rs net diff");
        assert_eq!(a_net.edit_count, 2);
        assert!(a_net.can_revert_file);
        assert!(a_net.unified_diff.as_deref().unwrap().contains("0"));
        assert!(a_net.unified_diff.as_deref().unwrap().contains("2"));

        let shell_net = snap_reopened
            .net_file_diffs
            .iter()
            .find(|d| d.file_path == "generated_by_shell.txt")
            .expect("expected shell dirty attribution");
        assert_eq!(shell_net.source, FileChangeSource::ShellDetected);
        assert!(!shell_net.can_revert_file);

        // Pre-flight external-edit conflict protection on `undo_turn_edits`:
        // Externally tamper with `src/b.rs` -> `undo_turn_edits` must abort BEFORE touching `src/a.rs`!
        std::fs::write(ws_dir.join("src/b.rs"), "EXTERNAL_USER_EDIT\n").unwrap();
        assert!(
            rt2.undo_turn_edits(UndoTurnInput {
                thread_id: th_id.clone(),
                turn_id: turn2_id.clone(),
            })
            .is_err(),
            "undo_turn_edits must abort when any file in the turn was modified externally"
        );
        assert_eq!(
            std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
            "pub fn a() -> i32 { 2 }\n",
            "pre-flight abort must leave src/a.rs untouched!"
        );

        // Restore `src/b.rs` to post-turn state, then test per-file revert (`revert_file_changes`) on `src/a.rs` across restart!
        std::fs::write(ws_dir.join("src/b.rs"), "pub fn b() -> i32 { 9 }\n").unwrap();
        let rev_a = rt2
            .revert_file_changes(RevertFileInput {
                thread_id: th_id.clone(),
                file_path: "src/a.rs".into(),
            })
            .unwrap();
        assert_eq!(
            std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
            "pub fn a() -> i32 { 0 }\n",
            "revert_file_changes must restore original pre-turn baseline across 2 edits and restart!"
        );
        assert!(rev_a
            .snapshot
            .net_file_diffs
            .iter()
            .all(|d| d.file_path != "src/a.rs"));

        // Now undo remaining turn edits (`src/b.rs`) via `undo_turn_edits` across restart!
        let undo_turn = rt2
            .undo_turn_edits(UndoTurnInput {
                thread_id: th_id.clone(),
                turn_id: turn2_id,
            })
            .unwrap();
        assert_eq!(undo_turn.reverted_files, vec!["src/b.rs".to_string()]);
        assert_eq!(
            std::fs::read_to_string(ws_dir.join("src/b.rs")).unwrap(),
            "pub fn b() -> i32 { 0 }\n"
        );

        // Verify `read_file_preview` and workspace-scoped `search_history_in_workspace`
        let preview = rt2
            .read_file_preview(ReadFilePreviewInput {
                workspace_root: Some(ws_str.clone()),
                path: "src/a.rs".into(),
                line: Some(1),
                context_lines: Some(5),
            })
            .unwrap();
        assert_eq!(preview.focus_line, Some(1));

        let global_hits = rt2.search_history("天枢网格拓扑").unwrap();
        assert_eq!(global_hits.hits.len(), 2);
        let scoped_hits = rt2
            .search_history_in_workspace("天枢网格拓扑", Some(&ws_str))
            .unwrap();
        assert_eq!(scoped_hits.hits.len(), 1);
        assert_eq!(scoped_hits.hits[0].thread_id, th_id);
    }

    #[tokio::test]
    async fn batch4_parallel_isolated_subagents_and_ask_user_interactive_gate_work_in_plan_mode() {
        use crate::credentials::MemorySecretStore;
        use sudex_protocol::{ModelOption, UserQuestionAnswer, WireProtocol};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let tmp = tempfile::tempdir().unwrap();
        let ws_dir = tmp.path().join("ws_b4");
        std::fs::create_dir_all(ws_dir.join("src")).unwrap();
        std::fs::write(ws_dir.join("src/a.rs"), "pub fn core_gate() -> bool { true }\n").unwrap();
        let db_path = tmp.path().join("batch4.sqlite3");

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srv = tokio::spawn(async move {
            async fn recv_json(listener: &tokio::net::TcpListener) -> (tokio::net::TcpStream, String) {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = Vec::with_capacity(16_384);
                let mut chunk = [0u8; 4096];
                loop {
                    let n = sock.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if let Some(hdr_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        let body_start = hdr_end + 4;
                        let hdr = String::from_utf8_lossy(&buf[..hdr_end]);
                        let content_len = hdr
                            .lines()
                            .find_map(|l| {
                                let lower = l.to_ascii_lowercase();
                                lower
                                    .strip_prefix("content-length:")
                                    .and_then(|v| v.trim().parse::<usize>().ok())
                            })
                            .unwrap_or(0);
                        if buf.len() >= body_start + content_len {
                            let body =
                                String::from_utf8_lossy(&buf[body_start..body_start + content_len])
                                    .to_string();
                            return (sock, body);
                        }
                    }
                }
                (sock, String::from_utf8_lossy(&buf).to_string())
            }

            async fn reply_sse(mut sock: tokio::net::TcpStream, sse_body: &str) {
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse_body}"
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
                let _ = sock.shutdown().await;
            }

            // Request 1 (Parent Round 0 in PlanOnly): verify delegate_subagent + ask_user exposed, emit 2 parallel delegate_subagent calls!
            let (s1, b1) = recv_json(&listener).await;
            assert!(b1.contains("delegate_subagent"), "PlanOnly must expose delegate_subagent");
            assert!(b1.contains("ask_user"), "PlanOnly must expose ask_user");
            assert!(b1.contains("\"name\":\"file_edit\""));
            assert!(b1.contains("prompt_cache_key"), "Responses must carry prompt_cache_key");
            let sse1 = concat!(
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s1\",\"call_id\":\"cs1\",\"type\":\"function_call\",\"name\":\"delegate_subagent\",\"arguments\":\"{\\\"role\\\":\\\"explore\\\",\\\"title\\\":\\\"探索核心门禁\\\",\\\"prompt\\\":\\\"搜索 core_gate\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s2\",\"call_id\":\"cs2\",\"type\":\"function_call\",\"name\":\"delegate_subagent\",\"arguments\":\"{\\\"role\\\":\\\"review\\\",\\\"title\\\":\\\"审查边界安全\\\",\\\"prompt\\\":\\\"审查 src/a.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_p0\"}}\n\n"
            );
            reply_sse(s1, sse1).await;

            // Requests 2 & 3 (2 concurrent subagents — order may arrive in either order!)
            for _ in 0..2 {
                let (sub_sock, sub_body) = recv_json(&listener).await;
                // Subagent tool list MUST NOT include recursive `delegate_subagent`, `ask_user`, or `file_edit`!
                let parsed: serde_json::Value = serde_json::from_str(&sub_body).unwrap();
                let tool_names: Vec<&str> = parsed["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|t| t["name"].as_str())
                    .collect();
                assert!(tool_names.contains(&"workspace_search"));
                assert!(!tool_names.contains(&"delegate_subagent"));
                assert!(!tool_names.contains(&"ask_user"));
                assert!(!tool_names.contains(&"file_edit"));

                let is_explore = sub_body.contains("探索核心门禁");
                if is_explore {
                    // Explore subagent calls `workspace_search` first!
                    let sse_sub_step1 = concat!(
                        "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_sub1\",\"call_id\":\"csub1\",\"type\":\"function_call\",\"name\":\"workspace_search\",\"arguments\":\"{\\\"query\\\":\\\"core_gate\\\"}\"}}\n\n",
                        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_e1\"}}\n\n"
                    );
                    reply_sse(sub_sock, sse_sub_step1).await;
                } else {
                    let sse_rev = concat!(
                        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"审查结论：核心门禁无竞态风险。\"}\n\n",
                        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_r1\",\"usage\":{\"input_tokens\":300,\"output_tokens\":40}}}\n\n"
                    );
                    reply_sse(sub_sock, sse_rev).await;
                }
            }

            // Request 4 (Explore subagent Round 1 after `workspace_search` tool output)
            let (s_exp2, b_exp2) = recv_json(&listener).await;
            assert!(b_exp2.contains("function_call_output"));
            let sse_exp2 = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"探索结论：已定位 src/a.rs:1 的 core_gate。\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_e2\",\"usage\":{\"input_tokens\":450,\"input_tokens_details\":{\"cached_tokens\":320},\"output_tokens\":50}}}\n\n"
            );
            reply_sse(s_exp2, sse_exp2).await;

            // Request 5 (Parent Round 1: receives both subagent reports, now calls `ask_user`!)
            let (s_p1, b_p1) = recv_json(&listener).await;
            assert!(b_p1.contains("探索结论：已定位 src/a.rs:1"));
            assert!(b_p1.contains("审查结论：核心门禁无竞态风险"));
            let ask_args = serde_json::json!({
                "title": "确认缓存回退方案",
                "questions": [
                    {
                        "id": "q1",
                        "header": "回退策略",
                        "question": "遇到未知参数是否自动剥离重试？",
                        "options": [
                            { "label": "自动剥离重试（推荐）", "description": "兼容三方中转" },
                            { "label": "严格报错", "description": "不自动降级" }
                        ]
                    }
                ]
            })
            .to_string();
            let ask_escaped = ask_args.replace('\\', "\\\\").replace('"', "\\\"");
            let sse_ask = format!(
                "data: {{\"type\":\"response.output_item.done\",\"item\":{{\"id\":\"fc_ask\",\"call_id\":\"cask1\",\"type\":\"function_call\",\"name\":\"ask_user\",\"arguments\":\"{ask_escaped}\"}}}}\n\n\
                 data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_p1\"}}}}\n\n"
            );
            reply_sse(s_p1, &sse_ask).await;

            // Request 6 (Parent Round 2: receives user's structured answer and completes turn!)
            let (s_p2, b_p2) = recv_json(&listener).await;
            assert!(b_p2.contains("自动剥离重试（推荐）"));
            assert!(b_p2.contains("优先兼容 CodexExecutor"));
            let sse_done = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已综合子智能体报告与你的选项生成最终方案。\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_p2\"}}\n\n"
            );
            reply_sse(s_p2, sse_done).await;
        });

        let tools = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
        let rt = SuDexRuntime::open(
            &db_path,
            Arc::new(MemorySecretStore::new()),
            tools as Arc<dyn ToolProvider>,
        )
        .unwrap();

        rt.save_provider(SaveProviderInput {
            id: Some("local-b4".into()),
            name: "Local B4".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1/responses"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-6.2-sol".into(),
                label: "GPT-6.2 Sol".into(),
            }],
            default_model: "gpt-6.2-sol".into(),
            capabilities: None,
        })
        .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: Some("Batch4 子代理与提问测试".into()),
                workspace_root: Some(ws_dir.to_string_lossy().to_string()),
                provider_id: Some("local-b4".into()),
                model_id: Some("gpt-6.2-sol".into()),
                approval_mode: Some(ApprovalMode::PlanOnly),
                ..Default::default()
            })
            .unwrap();

        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "b4-cmd-1".into(),
                text: "分析并确认缓存方案".into(),
                approval_mode: Some(ApprovalMode::PlanOnly),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected turn started")
        };

        // Wait until `UserInputRequest` appears in snapshot and thread summary marks `has_pending_approval = true`
        let mut found_req_id = None;
        for _ in 0..80 {
            let snap = rt.open_thread(&th.id).unwrap();
            for it in &snap.items {
                if let ConversationItem::UserInputRequest {
                    request_id,
                    answers,
                    ..
                } = it
                {
                    if answers.is_none() {
                        found_req_id = Some(request_id.clone());
                        break;
                    }
                }
            }
            if found_req_id.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let req_id = found_req_id.expect("expected pending UserInputRequest item");
        let summaries = rt.list_threads().unwrap();
        let th_sum = summaries.iter().find(|s| s.id == th.id).unwrap();
        assert!(
            th_sum.has_pending_approval,
            "ThreadSummary must flag pending interaction while awaiting ask_user"
        );

        // Submit structured user answer
        let updated_snap = rt
            .respond_user_input(RespondUserInput {
                thread_id: th.id.clone(),
                request_id: req_id,
                answers: vec![UserQuestionAnswer {
                    question_id: "q1".into(),
                    selected_options: vec!["自动剥离重试（推荐）".into()],
                    custom_text: Some("优先兼容 CodexExecutor".into()),
                }],
                skipped: false,
            })
            .unwrap();
        assert!(updated_snap.items.iter().any(|it| matches!(
            it,
            ConversationItem::UserInputRequest {
                answers: Some(ans),
                skipped: false,
                ..
            } if ans.len() == 1
        )));

        let final_turn = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(final_turn.status, TurnStatus::Completed);

        let final_snap = rt.open_thread(&th.id).unwrap();
        // Parent snapshot must have the 2 `delegate_subagent` actions + 1 `ask_user` action,
        // and ZERO leaked subagent internal `workspace_search` actions!
        let sub_actions: Vec<&ConversationItem> = final_snap
            .items
            .iter()
            .filter(|it| matches!(it, ConversationItem::Action { tool_name: Some(tn), state: ActionState::Succeeded, .. } if tn == "delegate_subagent"))
            .collect();
        assert_eq!(sub_actions.len(), 2, "both parallel subagents must succeed");
        let leaked_sub_search = final_snap.items.iter().any(|it| {
            matches!(
                it,
                ConversationItem::Action {
                    tool_name: Some(tn),
                    ..
                } if tn == "workspace_search"
            )
        });
        assert!(
            !leaked_sub_search,
            "subagent internal workspace_search must stay isolated from parent transcript!"
        );

        srv.await.unwrap();
    }
}
