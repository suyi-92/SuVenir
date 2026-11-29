use crate::tools::ToolSpec;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use sudex_protocol::{
    ActionState, ContextUsage, ConversationItem, MaxTokensFieldMode, ProviderCompatConfig,
    ProviderProfile, ReasoningEffort, ReasoningMode, ResolvedModelCapabilities, ThinkingWireFormat,
    TurnRecord, TurnStatus, WireProtocol,
};

pub const ADAPTER_VERSION: &str = "sudex-adapter-v1";
pub const DEFAULT_RESPONSES_INSTRUCTIONS: &str =
    "你是 SuDex，安静、准确、务实的桌面智能助手。";
pub const ULTRA_ORCHESTRATION_INSTRUCTIONS: &str = "\
[Ultra 深度编排模式（Proactive Decomposition & Parallel Subagent Verification）]\n\
当前会话处于最高阶 Ultra 编排档位。面对复杂工程任务、跨模块重构或疑难排查时，请主动执行以下高阶策略：\n\
1. 主动拆解与澄清分歧：先剖析任务边界与依赖关系；遇到关键设计取舍调用 `ask_user` 结构化确认，涉及多步骤实现时主动调用 `todo_write` 建立并推进执行计划。\n\
2. 并行子智能体与批量取证：需要广度探索多个子系统或独立审查方案时，优先在同一轮并行派生 `delegate_subagent`（`explore` / `review`）或批量发起只读工具（`workspace_search`、`file_read`、`workspace_list`），隔离海量中间检索并保持主窗口高信噪比。\n\
3. 多维交叉核验与闭环验证：修改前核对上下游引用与边界条件，拒绝局部臆测；落盘修改后主动运行针对性检查、编译或测试验证（或派生 `review` 子智能体交叉审查），确保交付结果完整自洽。";
const ESTIMATED_TOKENS_PER_IMAGE: u32 = 1024;

pub type AttachmentLoader<'a> = dyn Fn(&str) -> Option<(String, String)> + 'a;

#[derive(Debug, Clone)]
struct CompiledImage {
    mime_type: String,
    base64_data: String,
}

/// Hybrid token estimator: ASCII ~4 chars/token, non-ASCII/CJK ~1.5 chars/token.
pub fn estimate_text_tokens(text: &str) -> u32 {
    if text.is_empty() {
        return 0;
    }
    let mut ascii_chars = 0usize;
    let mut non_ascii_chars = 0usize;
    for ch in text.chars() {
        if ch.is_ascii() {
            ascii_chars += 1;
        } else {
            non_ascii_chars += 1;
        }
    }
    let est = (ascii_chars as f64 / 4.0) + (non_ascii_chars as f64 / 1.5);
    est.ceil().max(1.0) as u32
}

pub(crate) const ITEM_CONTEXT_MARKER: &str = "\n\0sudex-item:";

pub(crate) fn split_turn_context(text: &str) -> (&str, impl Iterator<Item = (&str, &str)>) {
    let mut parts = text.split(ITEM_CONTEXT_MARKER);
    let leading = parts.next().unwrap_or_default();
    (leading, parts.filter_map(|part| part.split_once('\n')))
}

struct MessageContexts<'a> {
    leading: HashMap<&'a str, &'a str>,
    by_item: HashMap<&'a str, &'a str>,
}

impl<'a> MessageContexts<'a> {
    fn new(contexts: Option<&'a HashMap<String, String>>) -> Self {
        let mut leading = HashMap::new();
        let mut by_item = HashMap::new();
        for (turn, text) in contexts.into_iter().flatten() {
            let (first, steers) = split_turn_context(text);
            leading.insert(turn.as_str(), first);
            by_item.extend(steers);
        }
        Self { leading, by_item }
    }

    fn for_message(&self, turn: &str, id: &str, first: bool) -> Option<&str> {
        self.by_item
            .get(id)
            .or_else(|| self.leading.get(turn).filter(|_| first))
            .copied()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
}

fn estimate_single_item_tokens(
    item: &ConversationItem,
    counted_turn_ctx: &mut HashSet<String>,
    contexts: &MessageContexts,
) -> (u64, u32) {
    match item {
        ConversationItem::UserMessage {
            id,
            turn_id,
            text,
            context_label,
            referenced_files,
            attachments,
            text_attachments,
            ..
        } => {
            let mut t = u64::from(estimate_text_tokens(text)) + 6;
            if let Some(lbl) = context_label.as_deref() {
                t += u64::from(estimate_text_tokens(lbl));
            }
            for rf in referenced_files {
                t += u64::from(estimate_text_tokens(rf)) + 2;
            }
            let first = counted_turn_ctx.insert(turn_id.clone());
            if let Some(body) = contexts.for_message(turn_id, id, first) {
                t += u64::from(estimate_text_tokens(body));
            }
            for att in attachments {
                t += u64::from(ESTIMATED_TOKENS_PER_IMAGE);
                t += u64::from(estimate_text_tokens(&att.name));
            }
            for tatt in text_attachments {
                t += u64::from(estimate_text_tokens(&tatt.name)) + 6;
            }
            (t, 1)
        }
        ConversationItem::AssistantMessage { text, .. } => {
            if !text.trim().is_empty() {
                (u64::from(estimate_text_tokens(text)) + 6, 1)
            } else {
                (0, 0)
            }
        }
        ConversationItem::Action {
            verb,
            target_label,
            detail,
            output_text,
            arguments_json,
            ..
        } => {
            let mut t = u64::from(estimate_text_tokens(verb))
                + u64::from(estimate_text_tokens(target_label))
                + 8;
            if let Some(args) = arguments_json.as_deref() {
                t += u64::from(estimate_text_tokens(args));
            }
            if let Some(d) = detail.as_deref() {
                t += u64::from(estimate_text_tokens(d));
            }
            if let Some(out) = output_text.as_deref() {
                t += u64::from(estimate_text_tokens(out));
            }
            (t, 1)
        }
        ConversationItem::Approval { .. }
        | ConversationItem::UserInputRequest { .. }
        | ConversationItem::ModelSwitch { .. }
        | ConversationItem::SystemNotice { .. } => (0, 0),
    }
}

pub fn estimate_context_usage(
    system_instructions: Option<&str>,
    compaction_summary: Option<&str>,
    active_items: &[ConversationItem],
    turn_contexts: Option<&HashMap<String, String>>,
    context_window: u32,
) -> ContextUsage {
    estimate_context_usage_for_route(
        system_instructions,
        compaction_summary,
        active_items,
        active_items,
        turn_contexts,
        context_window,
        None,
    )
}

pub fn estimate_context_usage_for_route(
    system_instructions: Option<&str>,
    compaction_summary: Option<&str>,
    active_items: &[ConversationItem],
    all_session_items: &[ConversationItem],
    turn_contexts: Option<&HashMap<String, String>>,
    context_window: u32,
    active_route: Option<(&str, &str)>,
) -> ContextUsage {
    let mut heuristic_total: u64 = 0;
    if let Some(sys) = system_instructions.map(str::trim).filter(|s| !s.is_empty()) {
        heuristic_total += u64::from(estimate_text_tokens(sys));
    }
    let clean_summary = compaction_summary
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(sum) = clean_summary {
        heuristic_total += u64::from(estimate_text_tokens(sum)) + 24;
    }

    let mut active_message_count: u32 = 0;
    let contexts = MessageContexts::new(turn_contexts);
    let mut counted_turn_ctx: HashSet<String> = HashSet::new();
    let mut per_item_tokens: Vec<u64> = Vec::with_capacity(active_items.len());
    let mut latest_route_anchor: Option<(usize, u32)> = None;

    for (idx, item) in active_items.iter().enumerate() {
        let (tok, msg_inc) =
            estimate_single_item_tokens(item, &mut counted_turn_ctx, &contexts);
        per_item_tokens.push(tok);
        heuristic_total = heuristic_total.saturating_add(tok);
        active_message_count = active_message_count.saturating_add(msg_inc);

        if let ConversationItem::AssistantMessage {
            provider_id,
            model_id,
            usage: Some(u),
            ..
        } = item
        {
            let prompt_total = u.total_prompt_tokens();
            let route_matches = match active_route {
                Some((pid, mid)) => provider_id == pid && model_id == mid,
                None => true,
            };
            if route_matches && prompt_total > 0 {
                latest_route_anchor = Some((idx, prompt_total));
            }
        }
    }

    let (effective_tokens, anchored_to_provider_usage) =
        if let Some((anchor_idx, anchor_prompt_tokens)) = latest_route_anchor {
            let tail_delta: u64 = per_item_tokens[anchor_idx..].iter().copied().sum();
            (
                u64::from(anchor_prompt_tokens).saturating_add(tail_delta),
                true,
            )
        } else {
            (heuristic_total, false)
        };

    let mut session_input_tokens: u64 = 0;
    let mut session_cache_read_tokens: u64 = 0;
    let mut session_output_tokens: u64 = 0;
    let mut last_ttft_ms: Option<u64> = None;
    let mut last_duration_ms: Option<u64> = None;
    let mut last_output_tokens: Option<u32> = None;

    for item in all_session_items {
        if let ConversationItem::AssistantMessage { usage: Some(u), .. } = item {
            session_input_tokens =
                session_input_tokens.saturating_add(u64::from(u.total_prompt_tokens()));
            session_cache_read_tokens =
                session_cache_read_tokens.saturating_add(u64::from(u.cache_read_tokens));
            session_output_tokens =
                session_output_tokens.saturating_add(u64::from(u.output_tokens));
            if u.ttft_ms.is_some() || u.duration_ms.is_some() || u.output_tokens > 0 {
                last_ttft_ms = u.ttft_ms;
                last_duration_ms = u.duration_ms;
                last_output_tokens = (u.output_tokens > 0).then_some(u.output_tokens);
            }
        }
    }

    let window = context_window.max(1024);
    let estimated_tokens = effective_tokens.min(u64::from(u32::MAX)) as u32;
    let pct = ((estimated_tokens as f64 / window as f64) * 100.0)
        .round()
        .clamp(0.0, 100.0) as u8;
    let auto_compact_token_limit = Some(((u64::from(window) * 90) / 100).max(1024) as u32);
    let effective_context_tokens = Some(((u64::from(window) * 95) / 100).max(1024) as u32);

    ContextUsage {
        estimated_tokens,
        context_window: window,
        usage_percent: pct,
        active_message_count,
        has_compaction_summary: clean_summary.is_some(),
        anchored_to_provider_usage,
        auto_compact_token_limit,
        effective_context_tokens,
        session_input_tokens,
        session_cache_read_tokens,
        last_step_cache_hit_percent: None,
        cache_status_note: None,
        session_output_tokens,
        last_ttft_ms,
        last_duration_ms,
        last_output_tokens,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnthropicThinkingBlock {
    pub thinking: String,
    pub signature: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContinuationData {
    pub response_id: Option<String>,
    #[serde(default)]
    pub reasoning_items: Vec<Value>,
    #[serde(default)]
    pub anthropic_thinking: Vec<AnthropicThinkingBlock>,
    pub reasoning_content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_details: Option<Value>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub tool_call_extra_content: std::collections::BTreeMap<String, Value>,
}

impl ContinuationData {
    pub fn is_empty(&self) -> bool {
        self.response_id.is_none()
            && self.reasoning_items.is_empty()
            && self.anthropic_thinking.is_empty()
            && self
                .reasoning_content
                .as_deref()
                .map(str::is_empty)
                .unwrap_or(true)
            && self.reasoning_details.is_none()
            && self.tool_call_extra_content.is_empty()
    }
}

#[derive(Debug, Clone)]
pub struct StoredContinuation {
    pub id: String,
    pub thread_id: String,
    pub turn_id: String,
    pub assistant_item_id: Option<String>,
    pub segment_id: String,
    pub provider_id: String,
    pub endpoint: String,
    pub protocol: WireProtocol,
    pub model_id: String,
    pub adapter_version: String,
    pub history_prefix_hash: String,
    pub data: ContinuationData,
    pub created_at: i64,
}

/// Filters out items belonging to `TurnStatus::Failed` or `TurnStatus::Interrupted` turns
/// that produced neither non-empty assistant output nor any dispatched/executed tool action.
/// Prevents failed/aborted empty turns from leaving orphan user prompts in subsequent requests.
pub fn filter_pure_failed_turn_items(
    items: &[ConversationItem],
    turns: &[TurnRecord],
) -> Vec<ConversationItem> {
    let failed_turn_ids: HashSet<&str> = turns
        .iter()
        .filter(|t| matches!(t.status, TurnStatus::Failed | TurnStatus::Interrupted))
        .map(|t| t.id.as_str())
        .collect();
    if failed_turn_ids.is_empty() {
        return items.to_vec();
    }

    let mut failed_with_effective_output: HashSet<&str> = HashSet::new();
    for item in items {
        let Some(tid) = item.turn_id() else {
            continue;
        };
        if !failed_turn_ids.contains(tid) {
            continue;
        }
        match item {
            ConversationItem::AssistantMessage { text, .. } if !text.trim().is_empty() => {
                failed_with_effective_output.insert(tid);
            }
            ConversationItem::Action { state, .. }
                if matches!(
                    state,
                    ActionState::Succeeded
                        | ActionState::Failed
                        | ActionState::Queued
                        | ActionState::Running
                        | ActionState::Unknown
                ) =>
            {
                failed_with_effective_output.insert(tid);
            }
            _ => {}
        }
    }

    let pure_failed_turns: HashSet<&str> = failed_turn_ids
        .into_iter()
        .filter(|tid| !failed_with_effective_output.contains(tid))
        .collect();

    if pure_failed_turns.is_empty() {
        return items.to_vec();
    }

    items
        .iter()
        .filter(|item| {
            item.turn_id()
                .map(|tid| !pure_failed_turns.contains(tid))
                .unwrap_or(true)
        })
        .cloned()
        .collect()
}

pub fn compute_portable_history_hash(items: &[ConversationItem]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sudex-portable-v1\n");
    for item in items {
        match item {
            ConversationItem::UserMessage {
                id,
                text,
                context_label,
                referenced_files,
                attachments,
                text_attachments,
                ..
            } => {
                hasher.update(b"U:");
                hasher.update(id.as_bytes());
                hasher.update(b":");
                if let Some(ctx) = context_label {
                    hasher.update(ctx.as_bytes());
                }
                hasher.update(b":");
                for rf in referenced_files {
                    hasher.update(rf.as_bytes());
                    hasher.update(b",");
                }
                for tatt in text_attachments {
                    hasher.update(tatt.id.as_bytes());
                    hasher.update(b",");
                }
                hasher.update(b":");
                for att in attachments {
                    hasher.update(att.id.as_bytes());
                    hasher.update(b",");
                }
                hasher.update(b":");
                hasher.update(text.as_bytes());
                hasher.update(b"\n");
            }
            ConversationItem::AssistantMessage {
                id,
                text,
                provider_id,
                model_id,
                interrupted,
                ..
            } => {
                hasher.update(b"A:");
                hasher.update(id.as_bytes());
                hasher.update(b":");
                hasher.update(provider_id.as_bytes());
                hasher.update(b":");
                hasher.update(model_id.as_bytes());
                hasher.update(if *interrupted { b":1:" } else { b":0:" });
                hasher.update(text.as_bytes());
                hasher.update(b"\n");
            }
            ConversationItem::Action {
                id,
                tool_call_id,
                verb,
                target_label,
                detail,
                output_text,
                state,
                undone,
                ..
            } => {
                hasher.update(b"T:");
                hasher.update(id.as_bytes());
                hasher.update(b":");
                hasher.update(tool_call_id.as_bytes());
                hasher.update(b":");
                hasher.update(verb.as_bytes());
                hasher.update(b":");
                hasher.update(target_label.as_bytes());
                hasher.update(b":");
                if let Some(d) = detail {
                    hasher.update(d.as_bytes());
                }
                hasher.update(b":");
                if let Some(out) = output_text {
                    hasher.update(out.as_bytes());
                }
                hasher.update(b":");
                hasher.update(format!("{state:?}").as_bytes());
                hasher.update(if *undone { b":undone" } else { b":active" });
                hasher.update(b"\n");
            }
            ConversationItem::Approval { .. }
            | ConversationItem::UserInputRequest { .. }
            | ConversationItem::ModelSwitch { .. }
            | ConversationItem::SystemNotice { .. } => {}
        }
    }
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn format_user_text(
    text: &str,
    context_label: Option<&str>,
    context_attachment: Option<&str>,
) -> String {
    let ctx = context_label.map(str::trim).filter(|s| !s.is_empty());
    let att = context_attachment.map(str::trim).filter(|s| !s.is_empty());
    match (ctx, att) {
        (Some(c), Some(a)) => {
            if text.trim().is_empty() {
                format!("[上下文: {c}]\n{a}")
            } else {
                format!("[上下文: {c}]\n{a}\n\n{text}")
            }
        }
        (Some(c), None) => {
            if text.trim().is_empty() {
                format!("[上下文: {c}]")
            } else {
                format!("[上下文: {c}]\n{text}")
            }
        }
        (None, Some(a)) => {
            if text.trim().is_empty() {
                a.to_string()
            } else {
                format!("{a}\n\n{text}")
            }
        }
        (None, None) => text.to_string(),
    }
}

pub(crate) const PORTABLE_ACTION_PREVIEW_CHARS: usize = 480;

fn format_portable_action_summary(
    verb: &str,
    target_label: &str,
    detail: Option<&str>,
    output_text: Option<&str>,
    state: ActionState,
    undone: bool,
) -> String {
    let undone_suffix = if undone {
        "（该次文件修改已被用户撤销）"
    } else {
        ""
    };
    let chosen = detail
        .filter(|s| !s.trim().is_empty())
        .or_else(|| output_text.filter(|s| !s.trim().is_empty()));
    match chosen {
        Some(d) => {
            let clipped: String = d.chars().take(PORTABLE_ACTION_PREVIEW_CHARS).collect();
            format!("[动作 {state:?}] {verb} {target_label}{undone_suffix}: {clipped}")
        }
        None => format!("[动作 {state:?}] {verb} {target_label}{undone_suffix}"),
    }
}

#[derive(Debug, Clone)]
struct NativeToolAction<'a> {
    tool_call_id: &'a str,
    tool_name: &'a str,
    arguments_json: &'a str,
    parsed_args: Value,
    result_text: String,
    is_error: bool,
}

#[derive(Debug, Clone)]
enum LogicalStep<'a> {
    RuntimeReminder(&'a str),
    User {
        text: String,
        images: Vec<CompiledImage>,
    },
    AssistantPlain {
        item_id: Option<&'a str>,
        text: String,
    },
    AssistantToolStep {
        item_id: Option<&'a str>,
        text: String,
        calls: Vec<NativeToolAction<'a>>,
    },
}

const FOLD_STEP_STRIDE: usize = 4;

fn staged_cutoff(total: usize, threshold: usize) -> usize {
    if total <= threshold {
        0
    } else {
        ((total - threshold - 1) / FOLD_STEP_STRIDE) * FOLD_STEP_STRIDE + 2
    }
}

const STALE_SPILL_FOLD_MIN_BYTES: usize = 4096;
const STALE_SPILL_HEAD_BYTES: usize = 1200;
const STALE_SPILL_TAIL_BYTES: usize = 600;

fn utf8_prefix_boundary(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn utf8_suffix_boundary(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut start = s.len() - max_bytes;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

pub fn derive_prompt_cache_key(
    provider_id: &str,
    model_id: &str,
    active_segment_id: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sudex-kv:v1:");
    hasher.update(provider_id.trim().as_bytes());
    hasher.update(b":");
    hasher.update(model_id.trim().as_bytes());
    hasher.update(b":");
    hasher.update(active_segment_id.trim().as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    format!("sdx-{}", &digest[..28])
}

fn try_extract_native_action<'a>(
    item: &'a ConversationItem,
    in_active_segment: bool,
    has_tools_defined: bool,
    fold_stale_spill: bool,
) -> Option<(&'a str, Option<&'a str>, NativeToolAction<'a>)> {
    if !in_active_segment || !has_tools_defined {
        return None;
    }
    let ConversationItem::Action {
        turn_id,
        assistant_item_id,
        tool_call_id,
        tool_name: Some(tool_name),
        arguments_json: Some(arguments_json),
        verb,
        target_label,
        detail,
        output_text,
        artifact_ref,
        state,
        undone,
        ..
    } = item
    else {
        return None;
    };

    if tool_call_id.trim().is_empty() || tool_name.trim().is_empty() {
        return None;
    }
    if !matches!(
        state,
        ActionState::Succeeded
            | ActionState::Failed
            | ActionState::Cancelled
            | ActionState::Queued
            | ActionState::Running
            | ActionState::Unknown
    ) {
        return None;
    }
    let parsed_args: Value = serde_json::from_str(arguments_json).ok()?;
    if !parsed_args.is_object() {
        return None;
    }

    let mut result_text = output_text
        .as_deref()
        .filter(|s| !s.is_empty())
        .or_else(|| detail.as_deref().filter(|s| !s.is_empty()))
        .map(str::to_string)
        .unwrap_or_else(|| match state {
            ActionState::Unknown => {
                format!("{verb} {target_label}：执行结果待人工核实（连接或状态未确认）")
            }
            _ => format!("{verb} {target_label}: {state:?}"),
        });

    if fold_stale_spill && result_text.len() > STALE_SPILL_FOLD_MIN_BYTES {
        if let Some(spill_id) = artifact_ref
            .as_deref()
            .map(str::trim)
            .filter(|s| s.starts_with("spill-"))
        {
            let head = utf8_prefix_boundary(&result_text, STALE_SPILL_HEAD_BYTES);
            let tail = utf8_suffix_boundary(&result_text, STALE_SPILL_TAIL_BYTES);
            let omitted = result_text
                .len()
                .saturating_sub(head.len().saturating_add(tail.len()));
            result_text = format!(
                "{head}\n...[早期轮次大输出已折叠 {omitted} 字节以节省上下文，完整原始日志保存在 spill_id={spill_id}，如需重读细节请调用 tool_output_read]...\n{tail}"
            );
        }
    }

    if *undone {
        result_text.push_str("\n[注意：该次文件修改随后已被用户手动撤销，文件内容已恢复修改前状态]");
    }

    Some((
        turn_id.as_str(),
        assistant_item_id.as_deref(),
        NativeToolAction {
            tool_call_id: tool_call_id.as_str(),
            tool_name: tool_name.as_str(),
            arguments_json: arguments_json.as_str(),
            parsed_args,
            result_text,
            is_error: matches!(state, ActionState::Failed | ActionState::Cancelled),
        },
    ))
}

pub(crate) const STOP_REMINDER: &str = "[收口自动复验] ";
pub(crate) const LENGTH_REMINDER: &str = "[输出长度复验] ";

fn build_logical_steps<'a>(
    items: &[&'a ConversationItem],
    current_turn_id: Option<&str>,
    active_segment_turn_ids: Option<&HashSet<String>>,
    turn_contexts: Option<&HashMap<String, String>>,
    compaction_summary: Option<&str>,
    attachment_loader: Option<&AttachmentLoader<'_>>,
    has_tools_defined: bool,
    strip_leading_non_user: bool,
) -> Vec<LogicalStep<'a>> {
    let reminder = |item: &'a ConversationItem| match item {
        ConversationItem::SystemNotice { turn_id: Some(id), text, .. }
            if Some(id.as_str()) == current_turn_id && (text.starts_with(STOP_REMINDER) || text.starts_with(LENGTH_REMINDER)) => Some(text.as_str()),
        _ => None,
    };
    let last_switch_idx = items
        .iter()
        .rposition(|it| matches!(it, ConversationItem::ModelSwitch { .. }));

    let is_idx_in_active_segment = |idx: usize, turn_id: &str| -> bool {
        let after_switch = last_switch_idx.map(|sw| idx > sw).unwrap_or(true);
        let in_turn_set = active_segment_turn_ids
            .map(|set| set.contains(turn_id))
            .unwrap_or(true);
        after_switch && in_turn_set
    };

    let mut ordered_turns: Vec<&'a str> = Vec::new();
    for it in items {
        if let Some(tid) = it.turn_id().filter(|s| !s.is_empty()) {
            if ordered_turns.last().copied() != Some(tid) && !ordered_turns.contains(&tid) {
                ordered_turns.push(tid);
            }
        }
    }
    let total = ordered_turns.len();
    let spill_fold_cutoff = staged_cutoff(total, 4);
    let image_offload_cutoff = staged_cutoff(total, 6);
    let folded_turns: HashSet<_> = ordered_turns[..spill_fold_cutoff].iter().copied().collect();
    let offloaded_turns: HashSet<_> = ordered_turns[..image_offload_cutoff].iter().copied().collect();

    let mut steps = Vec::new();
    if let Some(summary) = compaction_summary.map(str::trim).filter(|s| !s.is_empty()) {
        steps.push(LogicalStep::User {
            text: format!(
                "[此前对话摘要（已压缩历史事实）]\n{summary}\n\n[以下是未压缩的近期对话]"
            ),
            images: Vec::new(),
        });
    }

    let mut seen_turn_ctx = HashSet::new();
    let contexts = MessageContexts::new(turn_contexts);
    let mut idx = 0;

    while idx < items.len() {
        match items[idx] {
            ConversationItem::UserMessage {
                turn_id,
                text,
                context_label,
                attachments,
                ..
            } => {
                let first = seen_turn_ctx.insert(turn_id.as_str());
                let attachment = contexts.for_message(turn_id, items[idx].id(), first);
                let mut formatted = format_user_text(text, context_label.as_deref(), attachment);
                let mut images = Vec::new();
                let mut placeholders = Vec::new();
                let offload_old_images = offloaded_turns.contains(turn_id.as_str());
                for att in attachments {
                    if offload_old_images {
                        placeholders.push(format!("[早期轮次图片附件已折叠: {}]", att.name));
                        continue;
                    }
                    match attachment_loader {
                        Some(loader) => {
                            if let Some((mime_type, base64_data)) = loader(&att.id) {
                                images.push(CompiledImage {
                                    mime_type,
                                    base64_data,
                                });
                            } else {
                                placeholders.push(format!("[图片附件已缺失: {}]", att.name));
                            }
                        }
                        None => {
                            placeholders.push(format!("[附图片: {}]", att.name));
                        }
                    }
                }
                if !placeholders.is_empty() {
                    let joined = placeholders.join(" ");
                    if formatted.trim().is_empty() {
                        formatted = joined;
                    } else {
                        formatted.push('\n');
                        formatted.push_str(&joined);
                    }
                }
                if !formatted.trim().is_empty() || !images.is_empty() {
                    steps.push(LogicalStep::User {
                        text: formatted,
                        images,
                    });
                }
                idx += 1;
            }
            ConversationItem::AssistantMessage {
                id,
                turn_id,
                text,
                ..
            } => {
                let mut calls = Vec::new();
                let mut lookahead = idx + 1;
                let fold_spill = folded_turns.contains(turn_id.as_str());
                while lookahead < items.len() {
                    if reminder(items[lookahead]).is_some() { break; }
                    if matches!(
                        items[lookahead],
                        ConversationItem::Approval { .. }
                            | ConversationItem::UserInputRequest { .. }
                            | ConversationItem::SystemNotice { .. }
                    ) {
                        lookahead += 1;
                        continue;
                    }
                    let in_seg = is_idx_in_active_segment(lookahead, turn_id);
                    if let Some((act_turn_id, act_assistant_id, native_act)) =
                        try_extract_native_action(
                            items[lookahead],
                            in_seg,
                            has_tools_defined,
                            fold_spill,
                        )
                    {
                        let same_step = act_turn_id == turn_id
                            && act_assistant_id.map_or(true, |aid| aid == id.as_str());
                        if same_step {
                            calls.push(native_act);
                            lookahead += 1;
                            continue;
                        }
                    }
                    break;
                }

                if !calls.is_empty() {
                    steps.push(LogicalStep::AssistantToolStep {
                        item_id: Some(id.as_str()),
                        text: text.clone(),
                        calls,
                    });
                    idx = lookahead;
                } else {
                    steps.push(LogicalStep::AssistantPlain {
                        item_id: Some(id.as_str()),
                        text: text.clone(),
                    });
                    idx += 1;
                }
            }
            ConversationItem::Action {
                turn_id,
                verb,
                target_label,
                detail,
                output_text,
                state,
                undone,
                ..
            } => {
                let in_seg = is_idx_in_active_segment(idx, turn_id);
                let fold_spill = folded_turns.contains(turn_id.as_str());
                if let Some((first_turn_id, first_assistant_id, first_act)) =
                    try_extract_native_action(items[idx], in_seg, has_tools_defined, fold_spill)
                {
                    let mut calls = vec![first_act];
                    let mut lookahead = idx + 1;
                    while lookahead < items.len() {
                        if reminder(items[lookahead]).is_some() { break; }
                        if matches!(
                            items[lookahead],
                            ConversationItem::Approval { .. }
                                | ConversationItem::UserInputRequest { .. }
                                | ConversationItem::SystemNotice { .. }
                        ) {
                            lookahead += 1;
                            continue;
                        }
                        let next_in_seg = is_idx_in_active_segment(lookahead, first_turn_id);
                        if let Some((act_turn_id, act_assistant_id, native_act)) =
                            try_extract_native_action(
                                items[lookahead],
                                next_in_seg,
                                has_tools_defined,
                                fold_spill,
                            )
                        {
                            let same_step = act_turn_id == first_turn_id
                                && act_assistant_id == first_assistant_id;
                            if same_step {
                                calls.push(native_act);
                                lookahead += 1;
                                continue;
                            }
                        }
                        break;
                    }
                    steps.push(LogicalStep::AssistantToolStep {
                        item_id: first_assistant_id,
                        text: String::new(),
                        calls,
                    });
                    idx = lookahead;
                } else {
                    let summary = format_portable_action_summary(
                        verb,
                        target_label,
                        detail.as_deref(),
                        output_text.as_deref(),
                        *state,
                        *undone,
                    );
                    steps.push(LogicalStep::AssistantPlain {
                        item_id: None,
                        text: summary,
                    });
                    idx += 1;
                }
            }
            item @ ConversationItem::SystemNotice { .. } => {
                if let Some(text) = reminder(item) {
                    steps.push(LogicalStep::RuntimeReminder(text));
                }
                idx += 1;
            }
            ConversationItem::Approval { .. }
            | ConversationItem::UserInputRequest { .. }
            | ConversationItem::ModelSwitch { .. } => {
                idx += 1;
            }
        }
    }

    if strip_leading_non_user {
        while steps
            .first()
            .map(|s| !matches!(s, LogicalStep::User { .. }))
            .unwrap_or(false)
        {
            steps.remove(0);
        }
    }

    steps
}

fn resolve_wire_effort_spelling(compat: &ProviderCompatConfig, effort: ReasoningEffort) -> String {
    let key = effort.as_str();
    if let Some(mapped) = compat
        .effort_wire_map
        .get(key)
        .or_else(|| {
            compat
                .effort_wire_map
                .iter()
                .find(|(k, _)| k.trim().eq_ignore_ascii_case(key))
                .map(|(_, v)| v)
        })
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return mapped.to_string();
    }
    // Align with `codex-rs`: `Ultra` is a client-level proactive orchestration tier whose
    // underlying OpenAI `/v1/responses` & `/v1/chat/completions` wire effort is `"max"`
    // (unless explicitly overridden via `compat.effort_wire_map["ultra"]` above).
    if effort == ReasoningEffort::Ultra {
        return resolve_wire_effort_spelling(compat, ReasoningEffort::Max);
    }
    key.to_string()
}

/// Layer 2 Reasoning Policy Engine:
/// Validates requested effort against `resolved_caps.reasoning_efforts` strict whitelist,
/// applying only documented vendor mappings while blocking high-risk HTTP 400 combinations
/// (such as `effort: "none"` on GPT-6.2 Astra/Sol or Grok 4.5/4.6/4.7, or `minimal` on Gemini 3.1 Pro).
fn resolve_policy_effort(
    requested: ReasoningEffort,
    model_id: &str,
    resolved_caps: &ResolvedModelCapabilities,
) -> ReasoningEffort {
    let allowed = &resolved_caps.reasoning_efforts;
    if !resolved_caps.supports_reasoning || allowed.is_empty() || requested == ReasoningEffort::Auto {
        return ReasoningEffort::Auto;
    }
    if allowed.contains(&requested) {
        return requested;
    }

    let lower = model_id.trim().to_ascii_lowercase();
    let bare = lower.rsplit('/').next().unwrap_or(lower.as_str());

    // DeepSeek V4 mapping (Section 4.2): minimal/low -> low, medium/high/xhigh -> high, max -> max
    if resolved_caps.provider_family == "deepseek" {
        return match requested {
            ReasoningEffort::None => {
                if allowed.contains(&ReasoningEffort::None) {
                    ReasoningEffort::None
                } else {
                    ReasoningEffort::Auto
                }
            }
            ReasoningEffort::Minimal | ReasoningEffort::Low => {
                if allowed.contains(&ReasoningEffort::Low) {
                    ReasoningEffort::Low
                } else {
                    ReasoningEffort::Auto
                }
            }
            ReasoningEffort::Medium | ReasoningEffort::High | ReasoningEffort::Xhigh => {
                if allowed.contains(&ReasoningEffort::High) {
                    ReasoningEffort::High
                } else {
                    ReasoningEffort::Auto
                }
            }
            ReasoningEffort::Max | ReasoningEffort::Ultra => {
                if allowed.contains(&ReasoningEffort::Max) {
                    ReasoningEffort::Max
                } else if allowed.contains(&ReasoningEffort::High) {
                    ReasoningEffort::High
                } else {
                    ReasoningEffort::Auto
                }
            }
            ReasoningEffort::Auto => ReasoningEffort::Auto,
        };
    }

    match requested {
        ReasoningEffort::None => {
            // Never silently send `none` or `minimal` when the model forbids turning off thinking!
            ReasoningEffort::Auto
        }
        ReasoningEffort::Minimal => {
            if allowed.contains(&ReasoningEffort::Low) {
                ReasoningEffort::Low
            } else {
                ReasoningEffort::Auto
            }
        }
        ReasoningEffort::Xhigh => {
            if bare.starts_with("grok-4.5") && allowed.contains(&ReasoningEffort::High) {
                ReasoningEffort::High
            } else if allowed.contains(&ReasoningEffort::Max) {
                ReasoningEffort::Max
            } else if allowed.contains(&ReasoningEffort::High) {
                ReasoningEffort::High
            } else {
                ReasoningEffort::Auto
            }
        }
        ReasoningEffort::Max => {
            if allowed.contains(&ReasoningEffort::Xhigh) {
                ReasoningEffort::Xhigh
            } else if allowed.contains(&ReasoningEffort::High) {
                ReasoningEffort::High
            } else {
                ReasoningEffort::Auto
            }
        }
        ReasoningEffort::Ultra => {
            if allowed.contains(&ReasoningEffort::Max) {
                ReasoningEffort::Max
            } else if allowed.contains(&ReasoningEffort::Xhigh) {
                ReasoningEffort::Xhigh
            } else if allowed.contains(&ReasoningEffort::High) {
                ReasoningEffort::High
            } else {
                ReasoningEffort::Auto
            }
        }
        _ => ReasoningEffort::Auto,
    }
}

fn map_deepseek_wire_effort(
    compat: &ProviderCompatConfig,
    effort: ReasoningEffort,
) -> Option<String> {
    let mapped = match effort {
        ReasoningEffort::Auto => return None,
        ReasoningEffort::None => ReasoningEffort::None,
        ReasoningEffort::Minimal | ReasoningEffort::Low => ReasoningEffort::Low,
        ReasoningEffort::Medium | ReasoningEffort::High | ReasoningEffort::Xhigh => {
            ReasoningEffort::High
        }
        ReasoningEffort::Max | ReasoningEffort::Ultra => ReasoningEffort::Max,
    };
    Some(resolve_wire_effort_spelling(compat, mapped))
}

/// Layer 4 Output Token Guardrail (Section 11.4):
/// Ensures `requested_output` never exceeds `model.max_output_tokens` or `context_window - prompt_tokens`.
fn clamp_allowed_output_tokens(
    requested: u32,
    resolved_caps: &ResolvedModelCapabilities,
    estimated_prompt_tokens: u32,
    min_floor: u32,
) -> u32 {
    let mut allowed = requested;
    if let Some(max_out) = resolved_caps.max_output_tokens.filter(|&n| n >= min_floor) {
        allowed = allowed.min(max_out);
    }
    if resolved_caps.context_window > estimated_prompt_tokens.saturating_add(min_floor) {
        let remaining = resolved_caps
            .context_window
            .saturating_sub(estimated_prompt_tokens);
        allowed = allowed.min(remaining);
    }
    allowed.max(min_floor)
}

#[derive(Debug, Clone)]
pub struct CompiledProviderRequest {
    pub body: Value,
    pub reused_continuation: bool,
}

pub fn compile_provider_request(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
) -> CompiledProviderRequest {
    compile_provider_request_for_segment(
        provider,
        model_id,
        active_segment_id,
        prior_items,
        current_turn_items,
        continuations,
        tools,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compile_provider_request_for_segment(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
) -> CompiledProviderRequest {
    compile_provider_request_with_context(
        provider,
        model_id,
        active_segment_id,
        prior_items,
        current_turn_items,
        continuations,
        tools,
        active_segment_turn_ids,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compile_provider_request_with_context(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
) -> CompiledProviderRequest {
    compile_provider_request_with_options(
        provider,
        model_id,
        active_segment_id,
        prior_items,
        current_turn_items,
        continuations,
        tools,
        active_segment_turn_ids,
        system_instructions,
        turn_contexts,
        ReasoningEffort::Auto,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compile_provider_request_with_options(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
    reasoning_effort: ReasoningEffort,
) -> CompiledProviderRequest {
    compile_provider_request_full(
        provider,
        model_id,
        active_segment_id,
        prior_items,
        current_turn_items,
        continuations,
        tools,
        active_segment_turn_ids,
        system_instructions,
        turn_contexts,
        reasoning_effort,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compile_provider_request_full(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
    reasoning_effort: ReasoningEffort,
    compaction_summary: Option<&str>,
    attachment_loader: Option<&AttachmentLoader<'_>>,
) -> CompiledProviderRequest {
    let prior_hash = compute_portable_history_hash(prior_items);
    let matching_latest = continuations.last().filter(|cont| {
        cont.segment_id == active_segment_id
            && cont.provider_id == provider.id
            && cont.endpoint == provider.endpoint
            && cont.protocol == provider.protocol
            && cont.model_id == model_id
            && cont.adapter_version == ADAPTER_VERSION
            && cont.history_prefix_hash == prior_hash
    });

    // Multi-step current turns reuse continuations stored earlier within the SAME `turn_id`
    // and active segment, while Round 0 of any new turn MUST strictly match `prior_hash`.
    let current_turn_id = current_turn_items.iter().find_map(|it| it.turn_id());
    let current_turn_has_steps = current_turn_items.iter().any(|it| {
        matches!(
            it,
            ConversationItem::AssistantMessage { .. } | ConversationItem::Action { .. }
        )
    });
    let segment_chain_valid = matching_latest.is_some()
        || (current_turn_has_steps
            && current_turn_id.is_some_and(|tid| {
                continuations.iter().any(|cont| {
                    cont.turn_id == tid
                        && cont.segment_id == active_segment_id
                        && cont.provider_id == provider.id
                        && cont.endpoint == provider.endpoint
                        && cont.protocol == provider.protocol
                        && cont.model_id == model_id
                        && cont.adapter_version == ADAPTER_VERSION
                })
            }));

    let clean_system = system_instructions.map(str::trim).filter(|s| !s.is_empty());

    match provider.protocol {
        WireProtocol::OpenAiResponses => compile_openai_responses(
            provider,
            model_id,
            active_segment_id,
            prior_items,
            current_turn_items,
            segment_chain_valid,
            continuations,
            tools,
            active_segment_turn_ids,
            clean_system,
            turn_contexts,
            reasoning_effort,
            compaction_summary,
            attachment_loader,
        ),
        WireProtocol::AnthropicMessages => compile_anthropic_messages(
            provider,
            model_id,
            active_segment_id,
            prior_items,
            current_turn_items,
            segment_chain_valid,
            continuations,
            tools,
            active_segment_turn_ids,
            clean_system,
            turn_contexts,
            reasoning_effort,
            compaction_summary,
            attachment_loader,
        ),
        WireProtocol::OpenAiChatCompletions => compile_chat_completions(
            provider,
            model_id,
            active_segment_id,
            prior_items,
            current_turn_items,
            segment_chain_valid,
            continuations,
            tools,
            active_segment_turn_ids,
            clean_system,
            turn_contexts,
            reasoning_effort,
            compaction_summary,
            attachment_loader,
        ),
    }
}

pub fn apply_fast_mode_to_request(
    provider: &ProviderProfile,
    model_id: &str,
    body: &mut Value,
    fast_mode: bool,
) {
    if !fast_mode {
        return;
    }
    let Some(obj) = body.as_object_mut() else {
        return;
    };
    let resolved_caps = sudex_protocol::resolve_model_capabilities(
        provider.protocol,
        model_id,
        Some(&provider.capabilities),
    );
    let supports_openai_priority = match provider.protocol {
        WireProtocol::OpenAiResponses => {
            resolved_caps.provider_family == "openai"
                || resolved_caps.provider_family == "unknown"
                || provider.id == "openai"
        }
        WireProtocol::OpenAiChatCompletions => {
            resolved_caps.provider_family == "openai" || provider.id == "openai"
        }
        WireProtocol::AnthropicMessages => false,
    };
    if supports_openai_priority {
        obj.insert("service_tier".to_string(), json!("priority"));
    }
}

fn push_responses_typed_message(
    input: &mut Vec<Value>,
    role: &str,
    content_type: &str,
    text: &str,
) {
    let part = json!({"type": content_type, "text": text});
    if let Some(parts) = input
        .last_mut()
        .filter(|m| m["type"] == "message" && m["role"] == role)
        .and_then(|m| m["content"].as_array_mut())
    {
        if let Some(tail) = parts.last_mut().filter(|p| p["type"] == content_type) {
            if let Some(previous) = tail["text"].as_str() {
                tail["text"] = json!(format!("{previous}\n\n{text}"));
                return;
            }
        }
        parts.push(part);
        return;
    }
    input.push(json!({"type": "message", "role": role, "content": [part]}));
}

fn push_responses_user_step(input: &mut Vec<Value>, text: &str, images: &[CompiledImage]) {
    if images.is_empty() {
        if !text.trim().is_empty() {
            push_responses_typed_message(input, "user", "input_text", text);
        }
        return;
    }

    let mut parts: Vec<Value> = Vec::with_capacity(images.len() + 1);
    if !text.trim().is_empty() {
        parts.push(json!({
            "type": "input_text",
            "text": text,
        }));
    }
    for img in images {
        parts.push(json!({
            "type": "input_image",
            "image_url": format!("data:{};base64,{}", img.mime_type, img.base64_data),
        }));
    }

    if let Some(last) = input.last_mut() {
        if last.get("type").and_then(Value::as_str) == Some("message")
            && last.get("role").and_then(Value::as_str) == Some("user")
        {
            if let Some(arr) = last.get_mut("content").and_then(Value::as_array_mut) {
                arr.append(&mut parts);
                return;
            }
        }
    }

    input.push(json!({
        "type": "message",
        "role": "user",
        "content": parts,
    }));
}

#[allow(clippy::too_many_arguments)]
fn compile_openai_responses(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    segment_chain_valid: bool,
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
    reasoning_effort: ReasoningEffort,
    compaction_summary: Option<&str>,
    attachment_loader: Option<&AttachmentLoader<'_>>,
) -> CompiledProviderRequest {
    // Stateless Codex-compatible Responses mode (`store: false`):
    // Always compile full portable context without relying on fragile server-side `previous_response_id`.
    // Only replay same-segment encrypted reasoning items that are self-contained under `store: false`.
    let mut reasoning_by_item: HashMap<&str, Vec<&Value>> = HashMap::new();
    if segment_chain_valid {
        for cont in continuations {
            if cont.segment_id == active_segment_id
                && cont.provider_id == provider.id
                && cont.endpoint == provider.endpoint
                && cont.protocol == WireProtocol::OpenAiResponses
                && cont.model_id == model_id
                && cont.adapter_version == ADAPTER_VERSION
                && !cont.data.reasoning_items.is_empty()
            {
                if let Some(item_id) = cont.assistant_item_id.as_deref() {
                    let encrypted: Vec<&Value> = cont
                        .data
                        .reasoning_items
                        .iter()
                        .filter(|ri| {
                            ri.get("encrypted_content")
                                .and_then(Value::as_str)
                                .is_some_and(|s| !s.is_empty())
                        })
                        .collect();
                    if !encrypted.is_empty() {
                        reasoning_by_item.insert(item_id, encrypted);
                    }
                }
            }
        }
    }

    let item_refs: Vec<&ConversationItem> =
        prior_items.iter().chain(current_turn_items.iter()).collect();

    let steps = build_logical_steps(
        &item_refs,
        current_turn_items.iter().find_map(ConversationItem::turn_id),
        active_segment_turn_ids,
        turn_contexts,
        compaction_summary,
        attachment_loader,
        !tools.is_empty(),
        true,
    );

    let mut input: Vec<Value> = Vec::new();
    let mut reused = false;
    for step in steps {
        match step {
            LogicalStep::RuntimeReminder(text) => {
                push_responses_user_step(&mut input, text, &[]);
            }
            LogicalStep::User { text, images } => {
                push_responses_user_step(&mut input, &text, &images);
            }
            LogicalStep::AssistantPlain { item_id, text } => {
                if let Some(id) = item_id {
                    if let Some(items) = reasoning_by_item.get(id) {
                        for ri in items {
                            input.push((*ri).clone());
                            reused = true;
                        }
                    }
                }
                if text.trim().is_empty() {
                    continue;
                }
                push_responses_typed_message(&mut input, "assistant", "output_text", &text);
            }
            LogicalStep::AssistantToolStep {
                item_id,
                text,
                calls,
            } => {
                if let Some(id) = item_id {
                    if let Some(items) = reasoning_by_item.get(id) {
                        for ri in items {
                            input.push((*ri).clone());
                            reused = true;
                        }
                    }
                }
                if !text.trim().is_empty() {
                    push_responses_typed_message(&mut input, "assistant", "output_text", &text);
                }
                for call in &calls {
                    input.push(json!({
                        "type": "function_call",
                        "call_id": call.tool_call_id,
                        "name": call.tool_name,
                        "arguments": call.arguments_json,
                    }));
                }
                for call in &calls {
                    input.push(json!({
                        "type": "function_call_output",
                        "call_id": call.tool_call_id,
                        "output": call.result_text,
                    }));
                }
            }
        }
    }

    let instructions = system_instructions.unwrap_or(DEFAULT_RESPONSES_INSTRUCTIONS);
    let mut body = json!({
        "model": model_id,
        "stream": true,
        "store": false,
        "instructions": instructions,
        "input": input,
    });
    if !active_segment_id.trim().is_empty() {
        body["prompt_cache_key"] = json!(derive_prompt_cache_key(
            &provider.id,
            model_id,
            active_segment_id,
        ));
    }

    let compat = &provider.capabilities.compat;
    let resolved_caps = sudex_protocol::resolve_model_capabilities(
        WireProtocol::OpenAiResponses,
        model_id,
        Some(&provider.capabilities),
    );
    let est_prompt_tokens = estimate_text_tokens(&serde_json::to_string(&input).unwrap_or_default())
        .saturating_add(estimate_text_tokens(instructions));
    if let Some(max_out) = compat.max_output_tokens.filter(|&n| n >= 16) {
        let clamped_out = clamp_allowed_output_tokens(max_out, &resolved_caps, est_prompt_tokens, 16);
        body["max_output_tokens"] = json!(clamped_out);
    }

    // Section 11.3: Only emit Responses `reasoning` for OpenAI, DeepSeek, xAI, or explicit verified perModel overrides
    let supports_responses_reasoning = matches!(
        resolved_caps.provider_family.as_str(),
        "openai" | "deepseek" | "xai"
    ) || (resolved_caps.provider_family == "unknown"
        && resolved_caps.verified);

    if resolved_caps.supports_reasoning
        && supports_responses_reasoning
        && reasoning_effort != ReasoningEffort::Auto
    {
        let policy_effort = resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
        if resolved_caps.provider_family == "deepseek" {
            if let Some(ds_wire) = map_deepseek_wire_effort(compat, policy_effort) {
                body["reasoning"] = json!({ "effort": ds_wire });
            }
        } else if resolved_caps.provider_family == "xai" {
            if policy_effort != ReasoningEffort::Auto && policy_effort != ReasoningEffort::None {
                let wire_effort = resolve_wire_effort_spelling(compat, policy_effort);
                body["reasoning"] = json!({ "effort": wire_effort });
            }
        } else if policy_effort == ReasoningEffort::None {
            let wire_effort = resolve_wire_effort_spelling(compat, policy_effort);
            body["reasoning"] = json!({
                "effort": wire_effort,
            });
        } else if policy_effort != ReasoningEffort::Auto {
            let wire_effort = resolve_wire_effort_spelling(compat, policy_effort);
            body["reasoning"] = json!({
                "effort": wire_effort,
                "summary": "auto",
            });
            body["include"] = json!(["reasoning.encrypted_content"]);
        }
    }

    if !tools.is_empty() {
        let mapped_tools: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.input_schema,
                })
            })
            .collect();
        body["tools"] = json!(mapped_tools);
    }

    CompiledProviderRequest {
        body,
        reused_continuation: reused,
    }
}

#[allow(clippy::too_many_arguments)]
fn compile_anthropic_messages(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    segment_chain_valid: bool,
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
    reasoning_effort: ReasoningEffort,
    compaction_summary: Option<&str>,
    attachment_loader: Option<&AttachmentLoader<'_>>,
) -> CompiledProviderRequest {
    let mut thinking_by_item: HashMap<&str, &[AnthropicThinkingBlock]> = HashMap::new();
    if segment_chain_valid {
        for cont in continuations {
            if cont.segment_id == active_segment_id
                && cont.provider_id == provider.id
                && cont.endpoint == provider.endpoint
                && cont.protocol == WireProtocol::AnthropicMessages
                && cont.model_id == model_id
                && cont.adapter_version == ADAPTER_VERSION
                && !cont.data.anthropic_thinking.is_empty()
            {
                if let Some(item_id) = cont.assistant_item_id.as_deref() {
                    thinking_by_item.insert(item_id, &cont.data.anthropic_thinking);
                }
            }
        }
    }

    let item_refs: Vec<&ConversationItem> =
        prior_items.iter().chain(current_turn_items.iter()).collect();
    let steps = build_logical_steps(
        &item_refs,
        current_turn_items.iter().find_map(ConversationItem::turn_id),
        active_segment_turn_ids,
        turn_contexts,
        compaction_summary,
        attachment_loader,
        !tools.is_empty(),
        true,
    );

    let mut reused = false;
    let mut merged_messages: Vec<(String, Vec<Value>)> = Vec::new();

    for step in steps {
        match step {
            LogicalStep::RuntimeReminder(text) => {
                push_anthropic_block(&mut merged_messages, "user", vec![json!({"type":"text","text":text})]);
            }
            LogicalStep::User { text, images } => {
                let mut blocks: Vec<Value> = Vec::with_capacity(images.len() + 1);
                if !text.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                for img in images {
                    blocks.push(json!({
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": img.mime_type,
                            "data": img.base64_data,
                        }
                    }));
                }
                if !blocks.is_empty() {
                    push_anthropic_block(&mut merged_messages, "user", blocks);
                }
            }
            LogicalStep::AssistantPlain { item_id, text } => {
                let mut blocks = Vec::new();
                if let Some(id) = item_id {
                    if let Some(thinking_list) = thinking_by_item.get(id) {
                        for tb in *thinking_list {
                            if !tb.thinking.is_empty() && !tb.signature.is_empty() {
                                blocks.push(json!({
                                    "type": "thinking",
                                    "thinking": tb.thinking,
                                    "signature": tb.signature,
                                }));
                                reused = true;
                            }
                        }
                    }
                }
                if !text.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                if !blocks.is_empty() {
                    push_anthropic_block(&mut merged_messages, "assistant", blocks);
                }
            }
            LogicalStep::AssistantToolStep {
                item_id,
                text,
                calls,
            } => {
                let mut assistant_blocks = Vec::new();
                if let Some(id) = item_id {
                    if let Some(thinking_list) = thinking_by_item.get(id) {
                        for tb in *thinking_list {
                            if !tb.thinking.is_empty() && !tb.signature.is_empty() {
                                assistant_blocks.push(json!({
                                    "type": "thinking",
                                    "thinking": tb.thinking,
                                    "signature": tb.signature,
                                }));
                                reused = true;
                            }
                        }
                    }
                }
                if !text.trim().is_empty() {
                    assistant_blocks.push(json!({ "type": "text", "text": text }));
                }
                for call in &calls {
                    assistant_blocks.push(json!({
                        "type": "tool_use",
                        "id": call.tool_call_id,
                        "name": call.tool_name,
                        "input": call.parsed_args,
                    }));
                }
                push_anthropic_block(&mut merged_messages, "assistant", assistant_blocks);

                let tool_results: Vec<Value> = calls
                    .iter()
                    .map(|call| {
                        json!({
                            "type": "tool_result",
                            "tool_use_id": call.tool_call_id,
                            "content": call.result_text,
                            "is_error": call.is_error,
                        })
                    })
                    .collect();
                push_anthropic_block(&mut merged_messages, "user", tool_results);
            }
        }
    }

    while merged_messages
        .first()
        .map(|(r, _)| r != "user")
        .unwrap_or(false)
    {
        merged_messages.remove(0);
    }

    let messages_json: Vec<Value> = merged_messages
        .into_iter()
        .map(|(role, content)| {
            json!({
                "role": role,
                "content": content,
            })
        })
        .collect();

    let resolved_caps = sudex_protocol::resolve_model_capabilities(
        WireProtocol::AnthropicMessages,
        model_id,
        Some(&provider.capabilities),
    );
    let est_prompt_tokens =
        estimate_text_tokens(&serde_json::to_string(&messages_json).unwrap_or_default())
            .saturating_add(system_instructions.map_or(0, estimate_text_tokens));

    let is_deepseek_messages = resolved_caps.provider_family == "deepseek";
    let is_claude_adaptive = resolved_caps.provider_family == "anthropic"
        && matches!(
            resolved_caps.reasoning_mode,
            ReasoningMode::EffortLevels | ReasoningMode::FixedAlwaysOn
        );

    let default_base_max_out = if is_claude_adaptive || is_deepseek_messages {
        16_000u32
    } else {
        8_192u32
    };
    let base_max_out = provider
        .capabilities
        .compat
        .max_output_tokens
        .filter(|&n| n >= 64)
        .unwrap_or(default_base_max_out);

    let mut adaptive_thinking_json: Option<Value> = None;
    let mut adaptive_output_config_json: Option<Value> = None;
    let mut extended_budget: Option<u32> = None;

    if is_deepseek_messages && resolved_caps.supports_reasoning {
        // Section 4.2: DeepSeek Anthropic-compatible API uses `thinking: { type: "enabled" | "disabled" }`
        if reasoning_effort == ReasoningEffort::None {
            adaptive_thinking_json = Some(json!({ "type": "disabled" }));
        } else if reasoning_effort != ReasoningEffort::Auto {
            adaptive_thinking_json = Some(json!({ "type": "enabled" }));
        }
    } else if is_claude_adaptive && resolved_caps.supports_reasoning {
        // Section 3.2: Claude 4.6+ / 5.5 Adaptive Thinking (`thinking: { type: "adaptive" }` + `output_config.effort`).
        // Never send deprecated/400-inducing `budget_tokens` to Adaptive models!
        let policy_effort = resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
        if policy_effort == ReasoningEffort::None
            && resolved_caps.reasoning_mode != ReasoningMode::FixedAlwaysOn
        {
            adaptive_thinking_json = Some(json!({ "type": "disabled" }));
        } else if policy_effort != ReasoningEffort::Auto && policy_effort != ReasoningEffort::None {
            let claude_effort = match policy_effort {
                ReasoningEffort::Minimal | ReasoningEffort::Low => "low",
                ReasoningEffort::Medium => "medium",
                ReasoningEffort::High => "high",
                ReasoningEffort::Xhigh | ReasoningEffort::Max | ReasoningEffort::Ultra => "max",
                ReasoningEffort::Auto | ReasoningEffort::None => "high",
            };
            adaptive_thinking_json = Some(json!({ "type": "adaptive" }));
            adaptive_output_config_json = Some(json!({ "effort": claude_effort }));
        } else if resolved_caps.reasoning_mode == ReasoningMode::FixedAlwaysOn
            && current_turn_items.len() <= 1
        {
            adaptive_thinking_json = Some(json!({ "type": "adaptive" }));
        }
    } else if resolved_caps.supports_reasoning
        && resolved_caps.reasoning_mode == ReasoningMode::TokenBudget
        && reasoning_effort != ReasoningEffort::Auto
        && reasoning_effort != ReasoningEffort::None
        && current_turn_items.len() <= 1
    {
        // Legacy Claude 3.7 / 4.0 / 4.1 / 4.5 Extended Thinking (`budget_tokens >= 1024 && budget_tokens < max_tokens`)
        let policy_effort = resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
        extended_budget = match policy_effort {
            ReasoningEffort::Minimal | ReasoningEffort::Low => Some(2_048u32),
            ReasoningEffort::Medium => Some(8_192u32),
            ReasoningEffort::High => Some(16_384u32),
            ReasoningEffort::Xhigh | ReasoningEffort::Max | ReasoningEffort::Ultra => {
                Some(32_000u32)
            }
            ReasoningEffort::Auto | ReasoningEffort::None => None,
        };
    }

    let requested_max_tokens = extended_budget
        .map(|b| b.saturating_add(base_max_out))
        .unwrap_or(base_max_out);
    let max_tokens =
        clamp_allowed_output_tokens(requested_max_tokens, &resolved_caps, est_prompt_tokens, 8);

    // Guardrail (Section 3.2 & 11.4): `budget_tokens` MUST be >= 1024 and strictly < `max_tokens`.
    if let Some(b) = extended_budget {
        let clamped_budget = if b >= max_tokens {
            max_tokens.saturating_sub(1_024)
        } else {
            b
        };
        extended_budget = (clamped_budget >= 1_024 && clamped_budget < max_tokens)
            .then_some(clamped_budget);
    }

    let mut body = json!({
        "model": model_id,
        "max_tokens": max_tokens,
        "stream": true,
        "messages": messages_json,
    });

    if let Some(thinking_val) = adaptive_thinking_json {
        body["thinking"] = thinking_val;
    } else if let Some(budget) = extended_budget {
        body["thinking"] = json!({
            "type": "enabled",
            "budget_tokens": budget,
        });
    }
    if let Some(out_cfg) = adaptive_output_config_json {
        body["output_config"] = out_cfg;
    }

    if let Some(sys) = system_instructions {
        let enable_ephemeral_cache = resolved_caps.provider_family == "anthropic"
            || provider.id == "anthropic"
            || provider
                .endpoint
                .to_ascii_lowercase()
                .contains("anthropic.com");
        if enable_ephemeral_cache {
            body["system"] = json!([
                {
                    "type": "text",
                    "text": sys,
                    "cache_control": { "type": "ephemeral" }
                }
            ]);
        } else {
            body["system"] = json!(sys);
        }
    }

    let enable_ephemeral_cache = resolved_caps.provider_family == "anthropic"
        || provider.id == "anthropic"
        || provider
            .endpoint
            .to_ascii_lowercase()
            .contains("anthropic.com");

    if !tools.is_empty() {
        let mut mapped_tools: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.input_schema,
                })
            })
            .collect();
        if enable_ephemeral_cache {
            if let Some(last_tool) = mapped_tools.last_mut().and_then(Value::as_object_mut) {
                last_tool.insert(
                    "cache_control".to_string(),
                    json!({ "type": "ephemeral" }),
                );
            }
        }
        body["tools"] = json!(mapped_tools);
    }

    if enable_ephemeral_cache {
        if let Some(msgs_arr) = body.get_mut("messages").and_then(Value::as_array_mut) {
            let len = msgs_arr.len();
            let mut breakpoint_indices = Vec::with_capacity(2);
            if len >= 3 {
                breakpoint_indices.push(len - 3);
            }
            if len >= 1 {
                breakpoint_indices.push(len - 1);
            }
            for idx in breakpoint_indices {
                if let Some(last_block) = msgs_arr
                    .get_mut(idx)
                    .and_then(|m| m.get_mut("content"))
                    .and_then(Value::as_array_mut)
                    .and_then(|blocks| {
                        blocks.iter_mut().rev().find(|b| {
                            let ty = b.get("type").and_then(Value::as_str).unwrap_or_default();
                            ty != "thinking" && ty != "redacted_thinking"
                        })
                    })
                    .and_then(Value::as_object_mut)
                {
                    last_block.insert(
                        "cache_control".to_string(),
                        json!({ "type": "ephemeral" }),
                    );
                }
            }
        }
    }

    CompiledProviderRequest {
        body,
        reused_continuation: reused,
    }
}

fn push_anthropic_block(
    merged: &mut Vec<(String, Vec<Value>)>,
    role: &str,
    mut blocks: Vec<Value>,
) {
    if let Some((last_role, last_blocks)) = merged.last_mut() {
        if last_role == role {
            last_blocks.append(&mut blocks);
            return;
        }
    }
    merged.push((role.to_string(), blocks));
}

#[allow(clippy::too_many_arguments)]
fn compile_chat_completions(
    provider: &ProviderProfile,
    model_id: &str,
    active_segment_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    segment_chain_valid: bool,
    continuations: &[StoredContinuation],
    tools: &[ToolSpec],
    active_segment_turn_ids: Option<&HashSet<String>>,
    system_instructions: Option<&str>,
    turn_contexts: Option<&HashMap<String, String>>,
    reasoning_effort: ReasoningEffort,
    compaction_summary: Option<&str>,
    attachment_loader: Option<&AttachmentLoader<'_>>,
) -> CompiledProviderRequest {
    let mut cont_by_item: HashMap<&str, &ContinuationData> = HashMap::new();
    if segment_chain_valid {
        for cont in continuations {
            if cont.segment_id == active_segment_id
                && cont.provider_id == provider.id
                && cont.endpoint == provider.endpoint
                && cont.protocol == WireProtocol::OpenAiChatCompletions
                && cont.model_id == model_id
                && cont.adapter_version == ADAPTER_VERSION
            {
                if let Some(item_id) = cont.assistant_item_id.as_deref() {
                    if !cont.data.is_empty() {
                        cont_by_item.insert(item_id, &cont.data);
                    }
                }
            }
        }
    }

    let item_refs: Vec<&ConversationItem> =
        prior_items.iter().chain(current_turn_items.iter()).collect();
    let steps = build_logical_steps(
        &item_refs,
        current_turn_items.iter().find_map(ConversationItem::turn_id),
        active_segment_turn_ids,
        turn_contexts,
        compaction_summary,
        attachment_loader,
        !tools.is_empty(),
        true,
    );

    let compat = &provider.capabilities.compat;
    let resolved_caps = sudex_protocol::resolve_model_capabilities(
        WireProtocol::OpenAiChatCompletions,
        model_id,
        Some(&provider.capabilities),
    );
    let use_developer_role = match compat.supports_developer_role {
        Some(flag) => flag,
        None => false,
    };

    let mut messages: Vec<Value> = Vec::new();
    if let Some(sys) = system_instructions {
        messages.push(json!({
            "role": if use_developer_role { "developer" } else { "system" },
            "content": sys,
        }));
    }
    let mut reused_tool_extra = false;

    for step in steps {
        let step = match step {
            LogicalStep::RuntimeReminder(text) if !use_developer_role => LogicalStep::User {
                text: text.to_owned(),
                images: Vec::new(),
            },
            step => step,
        };
        match step {
            LogicalStep::RuntimeReminder(text) => {
                messages.push(json!({"role": "developer", "content": text}));
            }
            LogicalStep::User { text, images } => {
                if images.is_empty() {
                    if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("user") {
                            if let Some(prev_txt) = last.get("content").and_then(Value::as_str) {
                                last["content"] = json!(format!("{prev_txt}\n\n{text}"));
                                continue;
                            } else if let Some(arr) =
                                last.get_mut("content").and_then(Value::as_array_mut)
                            {
                                if !text.trim().is_empty() {
                                    arr.push(json!({ "type": "text", "text": text }));
                                }
                                continue;
                            }
                        }
                    }
                    messages.push(json!({
                        "role": "user",
                        "content": text,
                    }));
                } else {
                    let mut parts: Vec<Value> = Vec::with_capacity(images.len() + 1);
                    if !text.trim().is_empty() {
                        parts.push(json!({ "type": "text", "text": text }));
                    }
                    for img in images {
                        parts.push(json!({
                            "type": "image_url",
                            "image_url": {
                                "url": format!("data:{};base64,{}", img.mime_type, img.base64_data),
                            }
                        }));
                    }
                    if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("user") {
                            if let Some(prev_txt) = last.get("content").and_then(Value::as_str) {
                                let mut combined = Vec::with_capacity(parts.len() + 1);
                                if !prev_txt.trim().is_empty() {
                                    combined.push(json!({ "type": "text", "text": prev_txt }));
                                }
                                combined.append(&mut parts);
                                last["content"] = json!(combined);
                                continue;
                            } else if let Some(arr) =
                                last.get_mut("content").and_then(Value::as_array_mut)
                            {
                                arr.append(&mut parts);
                                continue;
                            }
                        }
                    }
                    messages.push(json!({
                        "role": "user",
                        "content": parts,
                    }));
                }
            }
            LogicalStep::AssistantPlain { item_id, text } => {
                let plain_cont = item_id.and_then(|id| cont_by_item.get(id).copied());
                let has_plain_reasoning = plain_cont.is_some_and(|d| {
                    d.reasoning_content.as_deref().is_some_and(|s| !s.is_empty())
                        || d.reasoning_details.is_some()
                });
                if text.trim().is_empty() && !has_plain_reasoning {
                    continue;
                }
                if !has_plain_reasoning {
                    if let Some(last) = messages.last_mut() {
                        if last.get("role").and_then(Value::as_str) == Some("assistant")
                            && last.get("tool_calls").is_none()
                            && last.get("reasoning_content").is_none()
                            && last.get("reasoning_details").is_none()
                        {
                            if let Some(prev_txt) = last.get("content").and_then(Value::as_str) {
                                last["content"] = json!(format!("{prev_txt}\n\n{text}"));
                                continue;
                            }
                        }
                    }
                }
                let mut plain_msg = json!({
                    "role": "assistant",
                    "content": text,
                });
                if let Some(cont_data) = plain_cont {
                    if let Some(rc) = cont_data
                        .reasoning_content
                        .as_deref()
                        .filter(|s| !s.is_empty())
                    {
                        plain_msg["reasoning_content"] = json!(rc);
                    }
                    if let Some(ref rd) = cont_data.reasoning_details {
                        plain_msg["reasoning_details"] = rd.clone();
                    }
                }
                messages.push(plain_msg);
            }
            LogicalStep::AssistantToolStep {
                item_id,
                text,
                calls,
            } => {
                let mut combined_text = if text.trim().is_empty() {
                    String::new()
                } else {
                    text
                };
                if messages.last().is_some_and(|m| {
                    m.get("role").and_then(Value::as_str) == Some("assistant")
                        && m.get("tool_calls").is_none()
                        && m.get("reasoning_content").is_none()
                        && m.get("reasoning_details").is_none()
                }) {
                    if let Some(popped) = messages.pop() {
                        if let Some(prev_txt) = popped.get("content").and_then(Value::as_str) {
                            combined_text = if combined_text.is_empty() {
                                prev_txt.to_string()
                            } else {
                                format!("{prev_txt}\n\n{combined_text}")
                            };
                        }
                    }
                }

                let step_cont = item_id.and_then(|id| cont_by_item.get(id).copied());
                let tool_calls_json: Vec<Value> = calls
                    .iter()
                    .map(|c| {
                        let mut call_obj = json!({
                            "id": c.tool_call_id,
                            "type": "function",
                            "function": {
                                "name": c.tool_name,
                                "arguments": c.arguments_json,
                            }
                        });
                        if let Some(extra) = step_cont
                            .and_then(|d| d.tool_call_extra_content.get(c.tool_call_id))
                        {
                            call_obj["extra_content"] = extra.clone();
                            reused_tool_extra = true;
                        }
                        call_obj
                    })
                    .collect();

                let mut assistant_msg = json!({
                    "role": "assistant",
                    "content": combined_text,
                    "tool_calls": tool_calls_json,
                });

                if let Some(cont_data) = step_cont {
                    if let Some(rc) = cont_data
                        .reasoning_content
                        .as_deref()
                        .filter(|s| !s.is_empty())
                    {
                        assistant_msg["reasoning_content"] = json!(rc);
                    }
                    if let Some(ref rd) = cont_data.reasoning_details {
                        assistant_msg["reasoning_details"] = rd.clone();
                    }
                }
                messages.push(assistant_msg);

                for call in &calls {
                    messages.push(json!({
                        "role": "tool",
                        "tool_call_id": call.tool_call_id,
                        "content": call.result_text,
                    }));
                }
            }
        }
    }

    if let Some(last_user_idx) = messages.iter().rposition(|m| m["role"] == "user") {
        for message in &mut messages[..last_user_idx] {
            if message["role"] == "assistant" {
                if let Some(fields) = message.as_object_mut() {
                    fields.remove("reasoning_content");
                    fields.remove("reasoning_details");
                }
            }
        }
    }
    let reused = reused_tool_extra || messages.iter().any(|message| {
        message.get("reasoning_content").is_some() || message.get("reasoning_details").is_some()
    });

    let mut body = json!({
        "model": model_id,
        "stream": true,
        "messages": messages,
    });
    if !active_segment_id.trim().is_empty()
        && (resolved_caps.provider_family == "openai" || provider.id == "openai")
    {
        body["prompt_cache_key"] = json!(derive_prompt_cache_key(
            &provider.id,
            model_id,
            active_segment_id,
        ));
    }

    let est_prompt_tokens =
        estimate_text_tokens(&serde_json::to_string(&messages).unwrap_or_default());
    if let Some(max_out) = compat.max_output_tokens.filter(|&n| n >= 16) {
        let clamped_out =
            clamp_allowed_output_tokens(max_out, &resolved_caps, est_prompt_tokens, 16);
        let field_name = match compat.max_tokens_field {
            MaxTokensFieldMode::MaxTokens => "max_tokens",
            MaxTokensFieldMode::MaxCompletionTokens => "max_completion_tokens",
            MaxTokensFieldMode::Auto => {
                // Section 2.2 & 8.1: OpenAI reasoning models and Moonshot Kimi prefer `max_completion_tokens`
                let is_openai_reasoning = resolved_caps.supports_reasoning
                    && (resolved_caps.provider_family == "openai"
                        || provider
                            .endpoint
                            .to_ascii_lowercase()
                            .contains("api.openai.com"));
                let is_moonshot = resolved_caps.provider_family == "moonshot";
                if is_openai_reasoning || is_moonshot {
                    "max_completion_tokens"
                } else {
                    "max_tokens"
                }
            }
        };
        body[field_name] = json!(clamped_out);
    }

    match compat.thinking_format {
        ThinkingWireFormat::DeepSeekThinking => {
            if resolved_caps.supports_reasoning && reasoning_effort != ReasoningEffort::None {
                body["thinking"] = json!({ "type": "enabled" });
                if reasoning_effort != ReasoningEffort::Auto
                    && resolved_caps.reasoning_mode == ReasoningMode::EffortLevels
                {
                    let policy_eff =
                        resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
                    if let Some(ds_wire) = map_deepseek_wire_effort(compat, policy_eff) {
                        if ds_wire != "none" {
                            body["reasoning_effort"] = json!(ds_wire);
                        }
                    }
                }
            } else {
                body["thinking"] = json!({ "type": "disabled" });
            }
        }
        ThinkingWireFormat::OpenAiReasoningEffort => {
            if resolved_caps.supports_reasoning && reasoning_effort != ReasoningEffort::Auto {
                let policy_eff = if resolved_caps.reasoning_efforts.len() > 1 {
                    resolve_policy_effort(reasoning_effort, model_id, &resolved_caps)
                } else {
                    reasoning_effort
                };
                if policy_eff != ReasoningEffort::Auto {
                    body["reasoning_effort"] =
                        json!(resolve_wire_effort_spelling(compat, policy_eff));
                }
            }
        }
        ThinkingWireFormat::Auto => {
            if resolved_caps.supports_reasoning && reasoning_effort != ReasoningEffort::Auto {
                if resolved_caps.provider_family == "deepseek"
                    && resolved_caps.reasoning_mode == ReasoningMode::EffortLevels
                {
                    // Section 4.2: DeepSeek V4 / V4.1 supports both `thinking` toggle and `reasoning_effort` (low/high/max)
                    let policy_eff =
                        resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
                    if policy_eff == ReasoningEffort::None {
                        body["thinking"] = json!({ "type": "disabled" });
                    } else if let Some(ds_wire) = map_deepseek_wire_effort(compat, policy_eff) {
                        body["thinking"] = json!({ "type": "enabled" });
                        body["reasoning_effort"] = json!(ds_wire);
                    }
                } else if resolved_caps.reasoning_mode == ReasoningMode::BinaryToggle {
                    if reasoning_effort == ReasoningEffort::None {
                        if resolved_caps.provider_family == "qwen" {
                            body["enable_thinking"] = json!(false);
                        } else {
                            body["thinking"] = json!({ "type": "disabled" });
                        }
                    } else {
                        if resolved_caps.provider_family == "qwen" {
                            body["enable_thinking"] = json!(true);
                        } else {
                            body["thinking"] = json!({ "type": "enabled" });
                        }
                    }
                } else if resolved_caps.reasoning_efforts.len() > 1 {
                    let policy_eff =
                        resolve_policy_effort(reasoning_effort, model_id, &resolved_caps);
                    if policy_eff != ReasoningEffort::Auto {
                        body["reasoning_effort"] =
                            json!(resolve_wire_effort_spelling(compat, policy_eff));
                    }
                }
            }
        }
    }

    if !tools.is_empty() {
        let mapped_tools: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.input_schema,
                    }
                })
            })
            .collect();
        body["tools"] = json!(mapped_tools);
    }

    CompiledProviderRequest {
        body,
        reused_continuation: reused,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudex_protocol::ModelCapabilities;

    fn sample_tools() -> Vec<ToolSpec> {
        vec![ToolSpec {
            name: "file_read".into(),
            description: "Read file".into(),
            input_schema: json!({"type": "object"}),
        }]
    }

    #[test]
    fn user_context_tokens_match_visible_sections_with_or_without_leading_text() {
        let users: Vec<_> = ["start", "plain", "extra"]
            .into_iter()
            .map(|id| ConversationItem::UserMessage {
                id: id.into(),
                turn_id: "turn".into(),
                text: "message".into(),
                context_label: None,
                referenced_files: vec![],
                attachments: vec![],
                text_attachments: vec![],
                created_at: 0,
            })
            .collect();
        let refs: Vec<_> = users.iter().collect();
        for first in ["", "  ", " FIRST context "] {
            let contexts = HashMap::from([(
                "turn".into(),
                format!("{first}{ITEM_CONTEXT_MARKER}extra\n EXTRA context "),
            )]);
            let parsed = MessageContexts::new(Some(&contexts));
            let mut seen = HashSet::new();
            let steps = build_logical_steps(
                &refs,
                Some("turn"),
                None,
                Some(&contexts),
                None,
                None,
                false,
                false,
            );
            for ((user, step), expected) in
                users
                    .iter()
                    .zip(steps)
                    .zip([first.trim(), "", "EXTRA context"])
            {
                let LogicalStep::User { text, .. } = step else {
                    panic!("expected user step")
                };
                assert_eq!(
                    parsed.for_message("turn", user.id(), user.id() == "start"),
                    (!expected.is_empty()).then_some(expected)
                );
                assert_eq!(text, format_user_text("message", None, Some(expected)));
                let tokens = estimate_single_item_tokens(user, &mut seen, &parsed).0;
                assert_eq!(
                    tokens,
                    u64::from(estimate_text_tokens("message") + 6 + estimate_text_tokens(expected))
                );
            }
        }
    }

    #[test]
    fn chat_completions_merges_adjacent_same_role_and_strips_leading_assistant() {
        let provider = ProviderProfile {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/chat/completions".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "deepseek-reasoner".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };

        let prior = vec![
            ConversationItem::AssistantMessage {
                id: "a0".into(),
                turn_id: "t0".into(),
                text: "残留前言".into(),
                reasoning_text: None,
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: true,
                usage: None,
                created_at: 1,
            },
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "t1".into(),
                text: "第一问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 2,
            },
            ConversationItem::AssistantMessage {
                id: "a1-empty".into(),
                turn_id: "t1".into(),
                text: "   ".into(),
                reasoning_text: None,
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: true,
                usage: None,
                created_at: 3,
            },
            ConversationItem::UserMessage {
                id: "u2".into(),
                turn_id: "t2".into(),
                text: "补充第二问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 4,
            },
            ConversationItem::AssistantMessage {
                id: "a2".into(),
                turn_id: "t2".into(),
                text: "我先检查一下配置。".into(),
                reasoning_text: None,
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: 5,
            },
            ConversationItem::Action {
                id: "act2".into(),
                turn_id: "t2".into(),
                assistant_item_id: Some("a2".into()),
                tool_call_id: "c1".into(),
                tool_name: None,
                arguments_json: None,
                verb: "读取文件".into(),
                target_label: "nginx.conf".into(),
                detail: Some("listen 443 ssl".into()),
                output_text: None,
                diff_preview: None,
                exit_code: None,
                state: ActionState::Succeeded,
                operation_id: None,
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 6,
            },
        ];

        let current = vec![ConversationItem::UserMessage {
            id: "u3".into(),
            turn_id: "t3".into(),
            text: "继续总结".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 7,
        }];

        let compiled = compile_provider_request(
            &provider,
            "deepseek-reasoner",
            "seg-1",
            &prior,
            &current,
            &[],
            &[],
        );
        let msgs = compiled.body["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["content"], "第一问\n\n补充第二问");
        assert_eq!(msgs[1]["role"], "assistant");
        assert!(msgs[1]["content"].as_str().unwrap().contains("我先检查一下配置。"));
        assert!(msgs[1]["content"]
            .as_str()
            .unwrap()
            .contains("[动作 Succeeded] 读取文件 nginx.conf"));
        assert_eq!(msgs[2]["role"], "user");
        assert_eq!(msgs[2]["content"], "继续总结");
    }

    fn native_tool_turn() -> Vec<ConversationItem> {
        vec![
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "turn-1".into(),
                text: "读取两个文件".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 1,
            },
            ConversationItem::AssistantMessage {
                id: "a1".into(),
                turn_id: "turn-1".into(),
                text: "我先读取它们".into(),
                reasoning_text: None,
                provider_id: "anthropic".into(),
                model_id: "claude".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: 2,
            },
            ConversationItem::Action {
                id: "act1".into(),
                turn_id: "turn-1".into(),
                assistant_item_id: Some("a1".into()),
                tool_call_id: "toolu_1".into(),
                tool_name: Some("file_read".into()),
                arguments_json: Some("{\"path\":\"a.ts\"}".into()),
                verb: "读取文件".into(),
                target_label: "a.ts".into(),
                detail: Some("10 行".into()),
                output_text: Some("L1: const a = 1;".into()),
                diff_preview: None,
                exit_code: None,
                state: ActionState::Succeeded,
                operation_id: None,
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 3,
            },
            ConversationItem::Action {
                id: "act2".into(),
                turn_id: "turn-1".into(),
                assistant_item_id: Some("a1".into()),
                tool_call_id: "toolu_2".into(),
                tool_name: Some("file_read".into()),
                arguments_json: Some("{\"path\":\"b.ts\"}".into()),
                verb: "读取文件".into(),
                target_label: "b.ts".into(),
                detail: Some("文件不存在".into()),
                output_text: Some("错误：文件不存在".into()),
                diff_preview: None,
                exit_code: None,
                state: ActionState::Failed,
                operation_id: None,
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 4,
            },
        ]
    }

    #[test]
    fn responses_appends_text_after_an_image_to_the_same_user_message() {
        let mut input = vec![];
        let image = CompiledImage {
            mime_type: "image/png".into(),
            base64_data: "AA==".into(),
        };
        push_responses_user_step(&mut input, "", &[image]);
        push_responses_user_step(&mut input, "next", &[]);
        assert_eq!(input.len(), 1);
        assert_eq!(input[0]["content"][0]["type"], "input_image");
        assert_eq!(
            input[0]["content"][1],
            json!({"type":"input_text","text":"next"})
        );
    }

    #[test]
    fn steers_merge_after_tool_results_and_plain_replies() {
        let turn = native_tool_turn();
        let tools = sample_tools();
        let steers: Vec<_> = ["one", "two"]
            .map(|text| ConversationItem::UserMessage {
                id: text.into(),
                turn_id: "turn-1".into(),
                text: text.into(),
                context_label: None,
                attachments: vec![],
                referenced_files: vec![],
                text_attachments: vec![],
                created_at: 5,
            })
            .into();
        for protocol in [
            WireProtocol::AnthropicMessages,
            WireProtocol::OpenAiResponses,
        ] {
            let anthropic = protocol == WireProtocol::AnthropicMessages;
            let model = if anthropic { "claude" } else { "gpt-5.4" };
            let provider = ProviderProfile {
                id: model.into(),
                name: model.into(),
                protocol,
                endpoint: "http://localhost".into(),
                models: vec![],
                default_model: model.into(),
                verified_at: None,
                external_consent_granted: true,
                has_api_key: false,
                is_local_loopback: true,
                capabilities: ModelCapabilities::default(),
            };
            let messages = |items: &[ConversationItem]| {
                let req = compile_provider_request_for_segment(
                    &provider,
                    model,
                    "seg",
                    &[],
                    items,
                    &[],
                    &tools,
                    None,
                );
                let rows = req.body[if anthropic { "messages" } else { "input" }]
                    .as_array()
                    .unwrap();
                if anthropic {
                    assert!(rows
                        .windows(2)
                        .all(|pair| pair[0]["role"] != pair[1]["role"]));
                    assert!(rows
                        .iter()
                        .all(|m| !m["content"].as_array().unwrap().is_empty()));
                }
                rows.clone()
            };
            let first = messages(&turn[..1]);
            for after in [2, turn.len()] {
                for count in 1..=steers.len() {
                    let mut items = turn[..after].to_vec();
                    let before = messages(&items);
                    items.extend_from_slice(&steers[..count]);
                    let sent = messages(&items);
                    assert_eq!(
                        serde_json::to_vec(&sent[..1]).unwrap(),
                        serde_json::to_vec(&first).unwrap()
                    );
                    let last = sent.last().unwrap();
                    assert_eq!(last["role"], "user");
                    let blocks = last["content"].as_array().unwrap();
                    if anthropic {
                        let results = after - 2;
                        assert_eq!(blocks.len(), results + count);
                        assert!(blocks[..results].iter().all(|b| b["type"] == "tool_result"));
                        for (block, text) in blocks[results..].iter().zip(["one", "two"]) {
                            assert_eq!(block["text"], text);
                        }
                    } else {
                        assert_eq!(sent.len(), before.len() + 1);
                        assert_eq!(
                            serde_json::to_vec(&sent[..before.len()]).unwrap(),
                            serde_json::to_vec(&before).unwrap()
                        );
                        assert_eq!(
                            blocks[0]["text"],
                            if count == 1 { "one" } else { "one\n\ntwo" }
                        );
                    }
                    let mut reply = turn[1].clone();
                    if let ConversationItem::AssistantMessage { id, text, .. } = &mut reply {
                        *id = "reply".into();
                        *text = "done".into();
                    }
                    let mut next = turn[0].clone();
                    if let ConversationItem::UserMessage { id, turn_id, .. } = &mut next {
                        *id = "next".into();
                        *turn_id = "turn-2".into();
                    }
                    items.extend([reply, next]);
                    let resumed = messages(&items);
                    assert_eq!(
                        serde_json::to_vec(&resumed[sent.len() - 1]).unwrap(),
                        serde_json::to_vec(last).unwrap()
                    );
                }
            }
        }
    }

    #[test]
    fn native_tool_calls_encode_across_all_three_protocols_and_degrade_across_segments() {
        let tools = sample_tools();
        let current_turn = native_tool_turn();
        let mut seg1_turns = HashSet::new();
        seg1_turns.insert("turn-1".to_string());

        // 1) Anthropic Messages: both tool_use blocks in 1 assistant message, both tool_result blocks in 1 user message
        let claude = ProviderProfile {
            id: "anthropic".into(),
            name: "Claude".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "claude".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let compiled_claude = compile_provider_request_for_segment(
            &claude,
            "claude",
            "seg-1",
            &[],
            &current_turn,
            &[],
            &tools,
            Some(&seg1_turns),
        );
        let c_msgs = compiled_claude.body["messages"].as_array().unwrap();
        assert_eq!(c_msgs.len(), 3);
        assert_eq!(c_msgs[1]["role"], "assistant");
        let a_blocks = c_msgs[1]["content"].as_array().unwrap();
        assert_eq!(a_blocks.len(), 3); // text + tool_use_1 + tool_use_2
        assert_eq!(a_blocks[1]["type"], "tool_use");
        assert_eq!(a_blocks[2]["type"], "tool_use");
        assert_eq!(c_msgs[2]["role"], "user");
        let u_blocks = c_msgs[2]["content"].as_array().unwrap();
        assert_eq!(u_blocks.len(), 2); // tool_result_1 + tool_result_2
        assert_eq!(u_blocks[0]["is_error"], false);
        assert_eq!(u_blocks[1]["is_error"], true);

        // 2) OpenAI Chat Completions: assistant with tool_calls array + 2 role:"tool" messages
        let chat = ProviderProfile {
            protocol: WireProtocol::OpenAiChatCompletions,
            ..claude.clone()
        };
        let compiled_chat = compile_provider_request_for_segment(
            &chat,
            "gpt-chat",
            "seg-1",
            &[],
            &current_turn,
            &[],
            &tools,
            Some(&seg1_turns),
        );
        let chat_msgs = compiled_chat.body["messages"].as_array().unwrap();
        assert_eq!(chat_msgs.len(), 4);
        assert_eq!(chat_msgs[1]["tool_calls"].as_array().unwrap().len(), 2);
        assert_eq!(chat_msgs[2]["role"], "tool");
        assert_eq!(chat_msgs[3]["role"], "tool");

        // 3) OpenAI Responses: assistant text + 2 function_call + 2 function_call_output
        let resp = ProviderProfile {
            protocol: WireProtocol::OpenAiResponses,
            ..claude.clone()
        };
        let compiled_resp = compile_provider_request_for_segment(
            &resp,
            "gpt-5.4",
            "seg-1",
            &[],
            &current_turn,
            &[],
            &tools,
            Some(&seg1_turns),
        );
        let resp_input = compiled_resp.body["input"].as_array().unwrap();
        assert_eq!(resp_input.len(), 6);
        assert_eq!(resp_input[2]["type"], "function_call");
        assert_eq!(resp_input[4]["type"], "function_call_output");

        // 4) Cross-segment switch: seg-2 has empty turn set -> zero toolu_* IDs leaked!
        let mut prior_after_switch = current_turn.clone();
        prior_after_switch.push(ConversationItem::ModelSwitch {
            id: "sw-1".into(),
            turn_id: None,
            from_label: "Claude".into(),
            to_label: "GPT-5.4".into(),
            note: "switched".into(),
            created_at: 5,
        });
        let turn2 = vec![ConversationItem::UserMessage {
            id: "u2".into(),
            turn_id: "turn-2".into(),
            text: "现在总结".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 6,
        }];
        let mut seg2_turns = HashSet::new();
        seg2_turns.insert("turn-2".to_string());

        let switched_resp = compile_provider_request_for_segment(
            &resp,
            "gpt-5.4",
            "seg-2",
            &prior_after_switch,
            &turn2,
            &[],
            &tools,
            Some(&seg2_turns),
        );
        let raw_switched = serde_json::to_string(&switched_resp.body).unwrap();
        assert!(!raw_switched.contains("toolu_1"));
        assert!(!raw_switched.contains("function_call"));
        assert!(raw_switched.contains("[动作 Succeeded] 读取文件 a.ts"));
    }

    #[test]
    fn parallel_approved_actions_with_interleaved_approvals_stay_grouped_in_single_assistant_step() {
        use sudex_protocol::ApprovalChoice;

        let tools = vec![ToolSpec {
            name: "file_edit".into(),
            description: "Edit file".into(),
            input_schema: json!({"type": "object"}),
        }];

        let step_items = vec![
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "turn-p1".into(),
                text: "同时修改两个组件".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 1,
            },
            ConversationItem::AssistantMessage {
                id: "asst-step-1".into(),
                turn_id: "turn-p1".into(),
                text: "我将并行更新两个文件。".into(),
                reasoning_text: None,
                provider_id: "p1".into(),
                model_id: "m1".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: 2,
            },
            ConversationItem::Action {
                id: "act-edit-1".into(),
                turn_id: "turn-p1".into(),
                assistant_item_id: Some("asst-step-1".into()),
                tool_call_id: "call_edit_1".into(),
                tool_name: Some("file_edit".into()),
                arguments_json: Some("{\"path\":\"src/A.tsx\"}".into()),
                verb: "修改文件".into(),
                target_label: "src/A.tsx".into(),
                detail: Some("+2 / -1 行".into()),
                output_text: Some("{\"ok\":true,\"path\":\"src/A.tsx\"}".into()),
                diff_preview: Some("@@ -1 +1,2 @@".into()),
                exit_code: Some(0),
                state: ActionState::Succeeded,
                operation_id: Some("op-1".into()),
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 3,
            },
            ConversationItem::Approval {
                id: "app-item-1".into(),
                turn_id: "turn-p1".into(),
                approval_id: "approval-1".into(),
                title: "确认修改 src/A.tsx".into(),
                scope_label: "src/A.tsx".into(),
                steps: vec!["修改 src/A.tsx".into()],
                plan_digest: "d1".into(),
                diff_preview: Some("@@ -1 +1,2 @@".into()),
                suggested_prefix: None,
                decision: Some(ApprovalChoice::ApproveOnce),
                cancelled: false,
                created_at: 4,
            },
            ConversationItem::Action {
                id: "act-edit-2".into(),
                turn_id: "turn-p1".into(),
                assistant_item_id: Some("asst-step-1".into()),
                tool_call_id: "call_edit_2".into(),
                tool_name: Some("file_edit".into()),
                arguments_json: Some("{\"path\":\"src/B.tsx\"}".into()),
                verb: "修改文件".into(),
                target_label: "src/B.tsx".into(),
                detail: Some("+3 / -1 行".into()),
                output_text: Some("{\"ok\":true,\"path\":\"src/B.tsx\"}".into()),
                diff_preview: Some("@@ -1 +1,3 @@".into()),
                exit_code: Some(0),
                state: ActionState::Succeeded,
                operation_id: Some("op-2".into()),
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 5,
            },
            ConversationItem::Approval {
                id: "app-item-2".into(),
                turn_id: "turn-p1".into(),
                approval_id: "approval-2".into(),
                title: "确认修改 src/B.tsx".into(),
                scope_label: "src/B.tsx".into(),
                steps: vec!["修改 src/B.tsx".into()],
                plan_digest: "d2".into(),
                diff_preview: Some("@@ -1 +1,3 @@".into()),
                suggested_prefix: None,
                decision: Some(ApprovalChoice::ApproveOnce),
                cancelled: false,
                created_at: 6,
            },
        ];

        let mut seg_turns = HashSet::new();
        seg_turns.insert("turn-p1".to_string());

        // A) Anthropic Messages with signed thinking block: MUST emit 1 assistant message (thinking + text + 2 tool_use) and 1 user message (2 tool_result)
        let claude = ProviderProfile {
            id: "p1".into(),
            name: "Claude".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "m1".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let claude_cont = vec![StoredContinuation {
            id: "c1".into(),
            thread_id: "th1".into(),
            turn_id: "turn-p1".into(),
            assistant_item_id: Some("asst-step-1".into()),
            segment_id: "seg-1".into(),
            provider_id: "p1".into(),
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            protocol: WireProtocol::AnthropicMessages,
            model_id: "m1".into(),
            adapter_version: ADAPTER_VERSION.into(),
            history_prefix_hash: compute_portable_history_hash(&[]),
            data: ContinuationData {
                anthropic_thinking: vec![AnthropicThinkingBlock {
                    thinking: "并行编辑两文件".into(),
                    signature: "sig_parallel_1".into(),
                }],
                ..Default::default()
            },
            created_at: 2,
        }];

        let compiled_claude = compile_provider_request_for_segment(
            &claude,
            "m1",
            "seg-1",
            &[],
            &step_items,
            &claude_cont,
            &tools,
            Some(&seg_turns),
        );
        assert!(compiled_claude.reused_continuation);
        let c_msgs = compiled_claude.body["messages"].as_array().unwrap();
        assert_eq!(c_msgs.len(), 3, "must be [user, 1 assistant, 1 user]");
        let c_asst_blocks = c_msgs[1]["content"].as_array().unwrap();
        assert_eq!(c_asst_blocks.len(), 4); // thinking + text + tool_use_1 + tool_use_2
        assert_eq!(c_asst_blocks[0]["type"], "thinking");
        assert_eq!(c_asst_blocks[0]["signature"], "sig_parallel_1");
        assert_eq!(c_asst_blocks[2]["id"], "call_edit_1");
        assert_eq!(c_asst_blocks[3]["id"], "call_edit_2");
        let c_user_blocks = c_msgs[2]["content"].as_array().unwrap();
        assert_eq!(c_user_blocks.len(), 2);
        assert_eq!(c_user_blocks[0]["tool_use_id"], "call_edit_1");
        assert_eq!(c_user_blocks[1]["tool_use_id"], "call_edit_2");

        // B) DeepSeek Reasoner (OpenAiChatCompletions) with reasoning_content: MUST emit 1 assistant message with reasoning_content + 2 tool_calls + 2 role:"tool"
        let deepseek = ProviderProfile {
            id: "p1".into(),
            name: "DeepSeek".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/chat/completions".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "deepseek-reasoner".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let ds_cont = vec![StoredContinuation {
            id: "c2".into(),
            thread_id: "th1".into(),
            turn_id: "turn-p1".into(),
            assistant_item_id: Some("asst-step-1".into()),
            segment_id: "seg-1".into(),
            provider_id: "p1".into(),
            endpoint: "https://api.deepseek.com/chat/completions".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            model_id: "deepseek-reasoner".into(),
            adapter_version: ADAPTER_VERSION.into(),
            history_prefix_hash: compute_portable_history_hash(&[]),
            data: ContinuationData {
                reasoning_content: Some("思考：同时修改 A 和 B".into()),
                ..Default::default()
            },
            created_at: 2,
        }];

        let compiled_ds = compile_provider_request_for_segment(
            &deepseek,
            "deepseek-reasoner",
            "seg-1",
            &[],
            &step_items,
            &ds_cont,
            &tools,
            Some(&seg_turns),
        );
        assert!(compiled_ds.reused_continuation);
        let ds_msgs = compiled_ds.body["messages"].as_array().unwrap();
        assert_eq!(ds_msgs.len(), 4, "must be [user, 1 assistant, tool_1, tool_2]");
        assert_eq!(ds_msgs[1]["role"], "assistant");
        assert_eq!(ds_msgs[1]["reasoning_content"], "思考：同时修改 A 和 B");
        assert_eq!(ds_msgs[1]["tool_calls"].as_array().unwrap().len(), 2);
        assert_eq!(ds_msgs[2]["role"], "tool");
        assert_eq!(ds_msgs[2]["tool_call_id"], "call_edit_1");
        assert_eq!(ds_msgs[3]["role"], "tool");
        assert_eq!(ds_msgs[3]["tool_call_id"], "call_edit_2");
    }

    #[test]
    fn async_queued_running_and_unknown_actions_stay_grouped_across_all_three_protocols() {
        let tools = vec![ToolSpec {
            name: "sftp_transfer".into(),
            description: "transfer".into(),
            input_schema: serde_json::json!({ "type": "object" }),
        }];
        let mut seg_turns = HashSet::new();
        seg_turns.insert("turn-async".to_string());

        let step_items = vec![
            ConversationItem::UserMessage {
                id: "u-async".into(),
                turn_id: "turn-async".into(),
                text: "批量传输三个文件".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 1,
            },
            ConversationItem::AssistantMessage {
                id: "asst-async".into(),
                turn_id: "turn-async".into(),
                text: "已提交三项任务".into(),
                reasoning_text: None,
                provider_id: "p1".into(),
                model_id: "m1".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: 2,
            },
            ConversationItem::Action {
                id: "act-q".into(),
                turn_id: "turn-async".into(),
                assistant_item_id: Some("asst-async".into()),
                tool_call_id: "call_q".into(),
                tool_name: Some("sftp_transfer".into()),
                arguments_json: Some("{\"file\":\"a.bin\"}".into()),
                verb: "上传".into(),
                target_label: "a.bin".into(),
                detail: Some("排队中".into()),
                output_text: None,
                diff_preview: None,
                exit_code: None,
                state: ActionState::Queued,
                operation_id: Some("op-q".into()),
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 3,
            },
            ConversationItem::Action {
                id: "act-u".into(),
                turn_id: "turn-async".into(),
                assistant_item_id: Some("asst-async".into()),
                tool_call_id: "call_u".into(),
                tool_name: Some("sftp_transfer".into()),
                arguments_json: Some("{\"file\":\"b.bin\"}".into()),
                verb: "上传".into(),
                target_label: "b.bin".into(),
                detail: None,
                output_text: None,
                diff_preview: None,
                exit_code: None,
                state: ActionState::Unknown,
                operation_id: Some("op-u".into()),
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 4,
            },
            ConversationItem::Action {
                id: "act-r".into(),
                turn_id: "turn-async".into(),
                assistant_item_id: Some("asst-async".into()),
                tool_call_id: "call_r".into(),
                tool_name: Some("sftp_transfer".into()),
                arguments_json: Some("{\"file\":\"c.bin\"}".into()),
                verb: "上传".into(),
                target_label: "c.bin".into(),
                detail: Some("传输中".into()),
                output_text: None,
                diff_preview: None,
                exit_code: None,
                state: ActionState::Running,
                operation_id: Some("op-r".into()),
                artifact_ref: None,
                undo_token: None,
                undone: false,
                created_at: 5,
            },
        ];

        // 1. Anthropic Messages: single assistant message with 1 thinking block (never duplicated!) + 3 tool_use + 3 tool_result
        let claude = ProviderProfile {
            id: "p1".into(),
            name: "Claude".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "m1".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let claude_cont = vec![StoredContinuation {
            id: "c-async".into(),
            thread_id: "th-async".into(),
            turn_id: "turn-async".into(),
            assistant_item_id: Some("asst-async".into()),
            segment_id: "seg-a".into(),
            provider_id: "p1".into(),
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            protocol: WireProtocol::AnthropicMessages,
            model_id: "m1".into(),
            adapter_version: ADAPTER_VERSION.into(),
            history_prefix_hash: compute_portable_history_hash(&[]),
            data: ContinuationData {
                anthropic_thinking: vec![AnthropicThinkingBlock {
                    thinking: "规划三文件传输".into(),
                    signature: "sig_async_1".into(),
                }],
                ..Default::default()
            },
            created_at: 2,
        }];
        let c_req = compile_provider_request_for_segment(
            &claude,
            "m1",
            "seg-a",
            &[],
            &step_items,
            &claude_cont,
            &tools,
            Some(&seg_turns),
        );
        let c_msgs = c_req.body["messages"].as_array().unwrap();
        assert_eq!(c_msgs.len(), 3, "must stay grouped into [user, 1 assistant, 1 user]");
        let c_asst = c_msgs[1]["content"].as_array().unwrap();
        assert_eq!(c_asst.iter().filter(|b| b["type"] == "thinking").count(), 1);
        assert_eq!(c_asst.iter().filter(|b| b["type"] == "tool_use").count(), 3);
        let c_results = c_msgs[2]["content"].as_array().unwrap();
        assert_eq!(c_results.len(), 3);
        assert!(c_results[1]["content"]
            .as_str()
            .unwrap()
            .contains("待人工核实"));

        // 2. OpenAI Responses: 3 function_call + 3 function_call_output
        let openai = ProviderProfile {
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1/responses".into(),
            ..claude.clone()
        };
        let o_req = compile_provider_request_for_segment(
            &openai,
            "m1",
            "seg-a",
            &[],
            &step_items,
            &[],
            &tools,
            Some(&seg_turns),
        );
        let o_input = o_req.body["input"].as_array().unwrap();
        assert_eq!(
            o_input.iter().filter(|i| i["type"] == "function_call").count(),
            3
        );
        assert_eq!(
            o_input
                .iter()
                .filter(|i| i["type"] == "function_call_output")
                .count(),
            3
        );

        // 3. OpenAI Chat Completions: 1 assistant with 3 tool_calls + 3 role:"tool"
        let chat = ProviderProfile {
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/chat/completions".into(),
            ..claude
        };
        let ch_req = compile_provider_request_for_segment(
            &chat,
            "m1",
            "seg-a",
            &[],
            &step_items,
            &[],
            &tools,
            Some(&seg_turns),
        );
        let ch_msgs = ch_req.body["messages"].as_array().unwrap();
        assert_eq!(ch_msgs.len(), 5, "[user, 1 assistant, tool_q, tool_u, tool_r]");
        assert_eq!(ch_msgs[1]["tool_calls"].as_array().unwrap().len(), 3);
    }

    #[test]
    fn openai_responses_uses_codex_typed_items_stateless_store_false_and_reasoning_effort() {
        let provider = ProviderProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://zzz.suyi92.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "gpt-5.4".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let prior = vec![
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "t1".into(),
                text: "第一问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 1,
            },
            ConversationItem::AssistantMessage {
                id: "a1".into(),
                turn_id: "t1".into(),
                text: "第一答".into(),
                reasoning_text: Some("这是不应串协议下发的思考摘要".into()),
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: 2,
            },
        ];
        let current = vec![ConversationItem::UserMessage {
            id: "u2".into(),
            turn_id: "t2".into(),
            text: "第二问".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 3,
        }];

        let compiled = compile_provider_request_with_options(
            &provider,
            "gpt-5.4",
            "seg-1",
            &prior,
            &current,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::High,
        );
        assert_eq!(compiled.body["store"], false);
        assert!(compiled.body.get("previous_response_id").is_none());
        assert_eq!(compiled.body["instructions"], DEFAULT_RESPONSES_INSTRUCTIONS);
        assert_eq!(compiled.body["reasoning"]["effort"], "high");
        assert_eq!(compiled.body["reasoning"]["summary"], "auto");
        assert_eq!(
            compiled.body["include"],
            json!(["reasoning.encrypted_content"])
        );

        let input = compiled.body["input"].as_array().unwrap();
        assert_eq!(input.len(), 3);
        assert_eq!(input[0]["type"], "message");
        assert_eq!(input[0]["role"], "user");
        assert_eq!(input[0]["content"][0]["type"], "input_text");
        assert_eq!(input[0]["content"][0]["text"], "第一问");
        assert_eq!(input[1]["type"], "message");
        assert_eq!(input[1]["role"], "assistant");
        assert_eq!(input[1]["content"][0]["type"], "output_text");
        assert_eq!(input[1]["content"][0]["text"], "第一答");
        assert_eq!(input[2]["content"][0]["text"], "第二问");

        // Auto effort omits `reasoning`, and Chat Completions never sends unknown `reasoning` field
        let auto_compiled = compile_provider_request_with_options(
            &provider,
            "gpt-5.4",
            "seg-1",
            &prior,
            &current,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Auto,
        );
        assert!(auto_compiled.body.get("reasoning").is_none());
        assert!(auto_compiled.body.get("include").is_none());

        let chat_provider = ProviderProfile {
            protocol: WireProtocol::OpenAiChatCompletions,
            ..provider
        };
        let chat_compiled = compile_provider_request_with_options(
            &chat_provider,
            "deepseek-chat",
            "seg-2",
            &prior,
            &current,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Xhigh,
        );
        assert!(chat_compiled.body.get("reasoning").is_none());
        assert!(!serde_json::to_string(&chat_compiled.body)
            .unwrap()
            .contains("这是不应串协议下发的思考摘要"));
    }

    #[test]
    fn filter_pure_failed_turns_drops_empty_failures_but_keeps_partial_output_or_executed_actions() {
        let turns = vec![
            TurnRecord {
                id: "t-fail-pure".into(),
                thread_id: "th1".into(),
                client_command_id: "c1".into(),
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                status: TurnStatus::Failed,
                error: Some("HTTP 404".into()),
                started_at: 1,
                finished_at: Some(2),
            },
            TurnRecord {
                id: "t-fail-partial".into(),
                thread_id: "th1".into(),
                client_command_id: "c2".into(),
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                status: TurnStatus::Failed,
                error: Some("stream dropped".into()),
                started_at: 3,
                finished_at: Some(4),
            },
            TurnRecord {
                id: "t-ok".into(),
                thread_id: "th1".into(),
                client_command_id: "c3".into(),
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                status: TurnStatus::Completed,
                error: None,
                started_at: 5,
                finished_at: Some(6),
            },
        ];

        let items = vec![
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "t-fail-pure".into(),
                text: "纯失败提问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 1,
            },
            ConversationItem::AssistantMessage {
                id: "a1".into(),
                turn_id: "t-fail-pure".into(),
                text: String::new(),
                reasoning_text: None,
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                streaming: false,
                interrupted: true,
                usage: None,
                created_at: 2,
            },
            ConversationItem::UserMessage {
                id: "u2".into(),
                turn_id: "t-fail-partial".into(),
                text: "半途失败提问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 3,
            },
            ConversationItem::AssistantMessage {
                id: "a2".into(),
                turn_id: "t-fail-partial".into(),
                text: "已经输出了一半有效内容".into(),
                reasoning_text: None,
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                streaming: false,
                interrupted: true,
                usage: None,
                created_at: 4,
            },
            ConversationItem::UserMessage {
                id: "u3".into(),
                turn_id: "t-ok".into(),
                text: "重试成功提问".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 5,
            },
        ];

        let filtered = filter_pure_failed_turn_items(&items, &turns);
        let ids: Vec<&str> = filtered.iter().map(|i| i.id()).collect();
        assert_eq!(ids, vec!["u2", "a2", "u3"]);
    }

    #[test]
    fn multimodal_image_attachments_compile_for_all_three_protocols_and_preserve_plain_text() {
        use sudex_protocol::ImageAttachmentMeta;

        let loader = |id: &str| -> Option<(String, String)> {
            if id == "img-1.png" {
                Some(("image/png".into(), "iVBORw0KGgo=".into()))
            } else {
                None
            }
        };

        let items = vec![ConversationItem::UserMessage {
            id: "u-img".into(),
            turn_id: "t-img".into(),
            text: "请帮我分析这张截图中的报错".into(),
            context_label: None,
            referenced_files: vec!["src/App.tsx".into()],
            attachments: vec![ImageAttachmentMeta {
                id: "img-1.png".into(),
                name: "error.png".into(),
                mime_type: "image/png".into(),
                byte_len: 128,
                preview_data_url: None,
            }],
            text_attachments: Vec::new(),
            created_at: 10,
        }];
        let mut turn_ctxs = HashMap::new();
        turn_ctxs.insert(
            "t-img".to_string(),
            "[引用文件: src/App.tsx]\nexport function App() {}".to_string(),
        );

        let base_provider = ProviderProfile {
            id: "p1".into(),
            name: "P1".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "gpt-5.4".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };

        // 1) OpenAI Responses -> input_text + input_image + compaction summary
        let resp_req = compile_provider_request_full(
            &base_provider,
            "gpt-5.4",
            "seg-1",
            &[],
            &items,
            &[],
            &[],
            None,
            None,
            Some(&turn_ctxs),
            ReasoningEffort::Auto,
            Some("此前已完成架构梳理"),
            Some(&loader),
        );
        let resp_input = resp_req.body["input"].as_array().unwrap();
        let resp_content = resp_input[0]["content"].as_array().unwrap();
        assert!(resp_content.iter().any(|c| {
            c["type"] == "input_text"
                && c["text"]
                    .as_str()
                    .unwrap_or("")
                    .contains("此前对话摘要（已压缩历史事实）")
        }));
        assert!(resp_content.iter().any(|c| {
            c["type"] == "input_text"
                && c["text"]
                    .as_str()
                    .unwrap_or("")
                    .contains("[引用文件: src/App.tsx]")
        }));
        assert!(resp_content.iter().any(|c| {
            c["type"] == "input_image" && c["image_url"] == "data:image/png;base64,iVBORw0KGgo="
        }));

        // 2) OpenAI Chat Completions -> array content with text + image_url
        let chat_provider = ProviderProfile {
            protocol: WireProtocol::OpenAiChatCompletions,
            ..base_provider.clone()
        };
        let chat_req = compile_provider_request_full(
            &chat_provider,
            "gpt-4o",
            "seg-1",
            &[],
            &items,
            &[],
            &[],
            None,
            None,
            Some(&turn_ctxs),
            ReasoningEffort::Auto,
            None,
            Some(&loader),
        );
        let chat_content = chat_req.body["messages"][0]["content"].as_array().unwrap();
        assert_eq!(chat_content[0]["type"], "text");
        assert_eq!(chat_content[1]["type"], "image_url");
        assert_eq!(
            chat_content[1]["image_url"]["url"],
            "data:image/png;base64,iVBORw0KGgo="
        );

        // 3) Anthropic Messages -> text + image (base64 source)
        let claude_provider = ProviderProfile {
            protocol: WireProtocol::AnthropicMessages,
            ..base_provider
        };
        let claude_req = compile_provider_request_full(
            &claude_provider,
            "claude-sonnet-4-5",
            "seg-1",
            &[],
            &items,
            &[],
            &[],
            None,
            None,
            Some(&turn_ctxs),
            ReasoningEffort::Auto,
            None,
            Some(&loader),
        );
        let claude_content = claude_req.body["messages"][0]["content"].as_array().unwrap();
        assert_eq!(claude_content[0]["type"], "text");
        assert_eq!(claude_content[1]["type"], "image");
        assert_eq!(claude_content[1]["source"]["type"], "base64");
        assert_eq!(claude_content[1]["source"]["media_type"], "image/png");
        assert_eq!(claude_content[1]["source"]["data"], "iVBORw0KGgo=");

        // 4) Context usage estimator counts CJK/ASCII, summary, and image overhead
        let usage = estimate_context_usage(
            Some("system prompt"),
            Some("压缩摘要内容"),
            &items,
            Some(&turn_ctxs),
            10_000,
        );
        assert!(usage.estimated_tokens > 1000);
        assert_eq!(usage.context_window, 10_000);
        assert!(usage.usage_percent >= 10);
        assert_eq!(usage.active_message_count, 1);
        assert!(usage.has_compaction_summary);
    }

    #[test]
    fn provider_compat_config_and_hybrid_usage_anchor_work_end_to_end() {
        use std::collections::BTreeMap;
        use sudex_protocol::{ModelCapabilities, StepUsageStats};

        let mut effort_map = BTreeMap::new();
        effort_map.insert("xhigh".to_string(), "max".to_string());

        let mut caps = ModelCapabilities::default();
        caps.supports_reasoning = true;
        caps.compat = ProviderCompatConfig {
            supports_developer_role: Some(false),
            max_tokens_field: MaxTokensFieldMode::MaxTokens,
            thinking_format: ThinkingWireFormat::DeepSeekThinking,
            max_output_tokens: Some(8192),
            effort_wire_map: effort_map.clone(),
            cost_multiplier: None,
        };

        let ds_provider = ProviderProfile {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: vec![],
            default_model: "deepseek-reasoner".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: caps.clone(),
        };

        let user_item = ConversationItem::UserMessage {
            id: "u1".into(),
            turn_id: "t1".into(),
            text: "请开启深度思考分析".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 1,
        };

        let compiled_enabled = compile_provider_request_full(
            &ds_provider,
            "deepseek-reasoner",
            "seg-1",
            &[],
            std::slice::from_ref(&user_item),
            &[],
            &[],
            None,
            Some("系统约束"),
            None,
            ReasoningEffort::High,
            None,
            None,
        );
        assert_eq!(compiled_enabled.body["messages"][0]["role"], "system");
        assert_eq!(compiled_enabled.body["max_tokens"], 8192);
        assert!(compiled_enabled.body.get("max_completion_tokens").is_none());
        assert_eq!(compiled_enabled.body["thinking"]["type"], "enabled");
        assert!(compiled_enabled.body.get("reasoning_effort").is_none());

        // Effort wire map (`xhigh -> max`) under OpenAI reasoning effort format
        let mut oai_caps = ModelCapabilities::default();
        oai_caps.supports_reasoning = true;
        oai_caps.compat = ProviderCompatConfig {
            supports_developer_role: Some(true),
            max_tokens_field: MaxTokensFieldMode::MaxCompletionTokens,
            thinking_format: ThinkingWireFormat::OpenAiReasoningEffort,
            max_output_tokens: Some(16384),
            effort_wire_map: effort_map,
            cost_multiplier: None,
        };
        let relay_provider = ProviderProfile {
            capabilities: oai_caps,
            ..ds_provider
        };
        let compiled_mapped = compile_provider_request_full(
            &relay_provider,
            "gpt-5.4",
            "seg-1",
            &[],
            std::slice::from_ref(&user_item),
            &[],
            &[],
            None,
            Some("系统约束"),
            None,
            ReasoningEffort::Xhigh,
            None,
            None,
        );
        assert_eq!(compiled_mapped.body["messages"][0]["role"], "developer");
        assert_eq!(compiled_mapped.body["max_completion_tokens"], 16384);
        assert_eq!(compiled_mapped.body["reasoning_effort"], "max");

        // Hybrid provider-usage anchored ContextUsage
        let history = vec![
            user_item,
            ConversationItem::AssistantMessage {
                id: "a1".into(),
                turn_id: "t1".into(),
                text: "好的，这是第一轮回复。".into(),
                reasoning_text: None,
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: false,
                created_at: 2,
                usage: Some(StepUsageStats {
                    input_tokens: 400,
                    cache_read_tokens: 1600,
                    cache_write_tokens: 0,
                    output_tokens: 120,
                    reasoning_tokens: 50,
                    ttft_ms: Some(320),
                    duration_ms: Some(1500),
                }),
            },
            ConversationItem::UserMessage {
                id: "u2".into(),
                turn_id: "t2".into(),
                text: "继续追问第二轮".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 3,
            },
        ];

        let anchored = estimate_context_usage_for_route(
            Some("系统约束"),
            None,
            &history,
            &history,
            None,
            128_000,
            Some(("deepseek", "deepseek-reasoner")),
        );
        assert!(anchored.anchored_to_provider_usage);
        // Anchor is 2000 prompt tokens + assistant a1 + user u2 tail tokens (> 2000)
        assert!(anchored.estimated_tokens > 2000 && anchored.estimated_tokens < 2100);
        assert_eq!(anchored.session_input_tokens, 2000);
        assert_eq!(anchored.session_cache_read_tokens, 1600);
        assert_eq!(anchored.session_output_tokens, 120);
        assert_eq!(anchored.last_ttft_ms, Some(320));
        assert_eq!(anchored.last_duration_ms, Some(1500));
        assert_eq!(anchored.last_output_tokens, Some(120));

        // Switching route invalidates prompt anchor while retaining session cumulative totals
        let switched = estimate_context_usage_for_route(
            Some("系统约束"),
            None,
            &history,
            &history,
            None,
            200_000,
            Some(("anthropic", "claude-sonnet-4-5")),
        );
        assert!(!switched.anchored_to_provider_usage);
        assert_eq!(switched.session_input_tokens, 2000);
    }

    #[test]
    fn four_layer_protocol_guardrails_and_vendor_thinking_adapters_work_cleanly() {
        use sudex_protocol::ModelCapabilities;

        let user_item = vec![ConversationItem::UserMessage {
            id: "u1".into(),
            turn_id: "t1".into(),
            text: "分析大型工程重构方案".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 1,
        }];

        // 1) GPT-6.2 Astra & Sol MUST block `effort: "none"` (HTTP 400 guardrail) while allowing `"max"`
        let openai_resp = ProviderProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "gpt-6.2-astra".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let astra_none = compile_provider_request_with_options(
            &openai_resp,
            "gpt-6.2-astra",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::None,
        );
        assert!(
            astra_none.body.get("reasoning").is_none(),
            "GPT-6.2 Astra must NEVER send effort:none (400 error)"
        );
        let astra_max = compile_provider_request_with_options(
            &openai_resp,
            "gpt-6.2-astra",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Max,
        );
        assert_eq!(astra_max.body["reasoning"]["effort"], "max");
        assert_eq!(astra_max.body["reasoning"]["summary"], "auto");

        let astra_ultra = compile_provider_request_with_options(
            &openai_resp,
            "gpt-6.2-astra",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Ultra,
        );
        assert_eq!(astra_ultra.body["reasoning"]["effort"], "max");
        assert_eq!(astra_ultra.body["instructions"], astra_max.body["instructions"]);

        // Explicit `compat.effort_wire_map["ultra"]` still overrides the default `"max"` wire mapping
        let mut custom_ultra_caps = ModelCapabilities::default();
        custom_ultra_caps
            .compat
            .effort_wire_map
            .insert("ultra".to_string(), "ultra_custom".to_string());
        let custom_ultra_prov = ProviderProfile {
            capabilities: custom_ultra_caps,
            ..openai_resp.clone()
        };
        let astra_ultra_custom = compile_provider_request_with_options(
            &custom_ultra_prov,
            "gpt-6.2-astra",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Ultra,
        );
        assert_eq!(astra_ultra_custom.body["reasoning"]["effort"], "ultra_custom");

        // 2) Claude 4.6+ / 5.5 Adaptive Thinking (`thinking: {type: "adaptive"}` + `output_config.effort`, ZERO `budget_tokens`)
        let anthropic_prov = ProviderProfile {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "claude-opus-4-6".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let claude46 = compile_provider_request_with_options(
            &anthropic_prov,
            "claude-opus-4-6",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::High,
        );
        assert_eq!(claude46.body["thinking"]["type"], "adaptive");
        assert!(claude46.body["thinking"].get("budget_tokens").is_none());
        assert_eq!(claude46.body["output_config"]["effort"], "high");

        // Claude Opus 5.5 FixedAlwaysOn refuses `disabled`
        let claude55_off = compile_provider_request_with_options(
            &anthropic_prov,
            "claude-opus-5-5",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::None,
        );
        assert_eq!(claude55_off.body["thinking"]["type"], "adaptive");

        // Legacy Claude Sonnet 4.5 keeps Extended Thinking `budget_tokens < max_tokens`
        let claude45 = compile_provider_request_with_options(
            &anthropic_prov,
            "claude-sonnet-4-5",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::High,
        );
        assert_eq!(claude45.body["thinking"]["type"], "enabled");
        assert_eq!(claude45.body["thinking"]["budget_tokens"], 16_384);
        assert!(claude45.body["max_tokens"].as_u64().unwrap() > 16_384);
        assert!(claude45.body.get("output_config").is_none());

        // 3) DeepSeek V4 Pro maps `medium -> high` in Chat Completions & emits `thinking: enabled` on Anthropic compat
        let ds_chat_prov = ProviderProfile {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "deepseek-v4-pro".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let ds_med = compile_provider_request_with_options(
            &ds_chat_prov,
            "deepseek-v4-pro",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Medium,
        );
        assert_eq!(ds_med.body["thinking"]["type"], "enabled");
        assert_eq!(ds_med.body["reasoning_effort"], "high");

        // 4) xAI Grok 4.7 blocks `none`; Grok 4.5 downgrades `xhigh -> high`; Qwen4-Max uses `enable_thinking`; Kimi K3 uses `max_completion_tokens` & omits unverified reasoning
        let grok47_none = compile_provider_request_with_options(
            &ds_chat_prov,
            "grok-4.7",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::None,
        );
        assert!(grok47_none.body.get("reasoning_effort").is_none());

        let grok45_xhigh = compile_provider_request_with_options(
            &ds_chat_prov,
            "grok-4.5",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Xhigh,
        );
        assert_eq!(grok45_xhigh.body["reasoning_effort"], "high");

        let qwen_on = compile_provider_request_with_options(
            &ds_chat_prov,
            "qwen4-max",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::High,
        );
        assert_eq!(qwen_on.body["enable_thinking"], true);
        assert!(qwen_on.body.get("reasoning_effort").is_none());

        let mut kimi_caps = ModelCapabilities::default();
        kimi_caps.compat.max_output_tokens = Some(16_384);
        let kimi_prov = ProviderProfile {
            capabilities: kimi_caps,
            ..ds_chat_prov
        };
        let kimi_req = compile_provider_request_with_options(
            &kimi_prov,
            "kimi-k3",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Xhigh,
        );
        assert_eq!(kimi_req.body["max_completion_tokens"], 16_384);
        assert!(kimi_req.body.get("reasoning_effort").is_none());
        assert!(kimi_req.body.get("thinking").is_none());

        // Fast mode (`service_tier: "priority"`) is OFF by default and only injected when enabled on OpenAI routes
        let openai_resp_prov = ProviderProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1/responses".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "gpt-6.2-sol".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let mut sol_req = compile_provider_request_with_options(
            &openai_resp_prov,
            "gpt-6.2-sol",
            "seg-1",
            &[],
            &user_item,
            &[],
            &[],
            None,
            None,
            None,
            ReasoningEffort::Ultra,
        );
        assert!(sol_req.body.get("service_tier").is_none());
        apply_fast_mode_to_request(&openai_resp_prov, "gpt-6.2-sol", &mut sol_req.body, false);
        assert!(sol_req.body.get("service_tier").is_none());
        apply_fast_mode_to_request(&openai_resp_prov, "gpt-6.2-sol", &mut sol_req.body, true);
        assert_eq!(sol_req.body["service_tier"], "priority");
        assert_eq!(sol_req.body["reasoning"]["effort"], "max");
        assert!(
            !sol_req.body["instructions"]
                .as_str()
                .unwrap_or_default()
                .contains("Ultra 深度编排模式")
        );

        let mut claude_body = json!({ "model": "claude-opus-4-6" });
        let claude_prov = ProviderProfile {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "claude-opus-4-6".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        apply_fast_mode_to_request(&claude_prov, "claude-opus-4-6", &mut claude_body, true);
        assert!(claude_body.get("service_tier").is_none());
    }

    #[test]
    fn batch4_prompt_cache_keys_anthropic_breakpoints_plain_reasoning_and_stale_spill_folding() {
        use sudex_protocol::{ModelCapabilities, OperationState};

        let oai_prov = ProviderProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1/responses".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "gpt-6.2-sol".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let u1 = ConversationItem::UserMessage {
            id: "u1".into(),
            turn_id: "t1".into(),
            text: "测试显式缓存键".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 1,
        };
        let r1 = compile_provider_request_full(
            &oai_prov,
            "gpt-6.2-sol",
            "seg-alpha",
            &[],
            std::slice::from_ref(&u1),
            &[],
            &[],
            None,
            Some("系统约束"),
            None,
            ReasoningEffort::Medium,
            None,
            None,
        );
        let cache_key = r1.body["prompt_cache_key"]
            .as_str()
            .expect("OpenAI Responses must inject prompt_cache_key");
        assert!(cache_key.starts_with("sdx-") && cache_key.len() == 32);
        assert_eq!(
            cache_key,
            derive_prompt_cache_key("openai", "gpt-6.2-sol", "seg-alpha")
        );

        // Anthropic Messages: ephemeral cache_control on system, last tool, and message boundary
        let claude_prov = ProviderProfile {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "claude-sonnet-4-6".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let dummy_tools = vec![
            ToolSpec {
                name: "file_read".into(),
                description: "read".into(),
                input_schema: json!({"type":"object"}),
            },
            ToolSpec {
                name: "workspace_search".into(),
                description: "search".into(),
                input_schema: json!({"type":"object"}),
            },
        ];
        let claude_req = compile_provider_request_full(
            &claude_prov,
            "claude-sonnet-4-6",
            "seg-claude",
            &[],
            std::slice::from_ref(&u1),
            &[],
            &dummy_tools,
            None,
            Some("Claude 系统指令"),
            None,
            ReasoningEffort::High,
            None,
            None,
        );
        assert_eq!(
            claude_req.body["system"][0]["cache_control"]["type"],
            "ephemeral"
        );
        assert!(claude_req.body["tools"][0].get("cache_control").is_none());
        assert_eq!(
            claude_req.body["tools"][1]["cache_control"]["type"],
            "ephemeral"
        );
        assert_eq!(
            claude_req.body["messages"][0]["content"][0]["cache_control"]["type"],
            "ephemeral"
        );

        // A new user message closes the previous Chat Completions reasoning chain.
        let ds_prov = ProviderProfile {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/v1".into(),
            has_api_key: true,
            is_local_loopback: false,
            models: Vec::new(),
            default_model: "deepseek-reasoner".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities::default(),
        };
        let a1 = ConversationItem::AssistantMessage {
            id: "asst-plain-1".into(),
            turn_id: "t1".into(),
            text: "第一轮纯文本结论".into(),
            reasoning_text: Some("第一轮思考链".into()),
            provider_id: "deepseek".into(),
            model_id: "deepseek-reasoner".into(),
            streaming: false,
            interrupted: false,
            usage: None,
            created_at: 2,
        };
        let u2 = ConversationItem::UserMessage {
            id: "u2".into(),
            turn_id: "t2".into(),
            text: "继续".into(),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: 3,
        };
        let prior_ds = vec![u1.clone(), a1];
        let cont = StoredContinuation {
            id: "cont-1".into(),
            thread_id: "th-1".into(),
            turn_id: "t1".into(),
            assistant_item_id: Some("asst-plain-1".into()),
            segment_id: "seg-ds".into(),
            provider_id: "deepseek".into(),
            endpoint: "https://api.deepseek.com/v1".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            model_id: "deepseek-reasoner".into(),
            adapter_version: ADAPTER_VERSION.into(),
            history_prefix_hash: compute_portable_history_hash(&prior_ds),
            data: ContinuationData {
                reasoning_content: Some("第一轮思考链".into()),
                reasoning_details: Some(json!([{"text":"旧推理"}])),
                ..Default::default()
            },
            created_at: 2,
        };
        let mut seg_set = HashSet::new();
        seg_set.insert("t1".to_string());
        seg_set.insert("t2".to_string());
        let ds_req = compile_provider_request_full(
            &ds_prov,
            "deepseek-reasoner",
            "seg-ds",
            &prior_ds,
            std::slice::from_ref(&u2),
            &[cont],
            &[],
            Some(&seg_set),
            None,
            None,
            ReasoningEffort::Auto,
            None,
            None,
        );
        assert!(!ds_req.reused_continuation);
        let historical = &ds_req.body["messages"][1];
        assert_eq!(historical["content"], "第一轮纯文本结论");
        assert!(historical.get("reasoning_content").is_none());
        assert!(historical.get("reasoning_details").is_none());
        assert!(ds_req.body.get("prompt_cache_key").is_none());

        let reminder = ConversationItem::SystemNotice {
            id: "notice".into(),
            turn_id: Some("t2".into()),
            tone: sudex_protocol::NoticeTone::Info,
            text: format!("{STOP_REMINDER}请复验"),
            created_at: 4,
        };
        let items = [u2, reminder];
        let mut provider = ds_prov;
        for developer_role in [false, true] {
            provider.capabilities.compat.supports_developer_role = Some(developer_role);
            let request = compile_provider_request_for_segment(
                &provider, "deepseek-reasoner", "seg-ds", &[], &items, &[], &[], Some(&seg_set),
            );
            let messages = request.body["messages"].as_array().unwrap();
            assert_eq!(messages.len(), if developer_role { 2 } else { 1 });
            let last = messages.last().unwrap();
            assert_eq!(last["role"], if developer_role { "developer" } else { "user" });
            assert!(last["content"].as_str().unwrap().ends_with("请复验"));
        }

        // Stale SpillStore output folding across > 4 turns
        let huge_log = "X".repeat(8000);
        let mut multi_items: Vec<ConversationItem> = Vec::new();
        let mut all_turn_set = HashSet::new();
        let mut memory = crate::thread_memory::ThreadMemory::default();
        let mut previous = Vec::new();
        for idx in 1..=9 {
            let tid = format!("turn-{idx}");
            all_turn_set.insert(tid.clone());
            multi_items.push(ConversationItem::UserMessage {
                id: format!("u-{idx}"),
                turn_id: tid.clone(),
                text: format!("问题 {idx}"),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: idx as i64,
            });
            let aid = format!("a-{idx}");
            multi_items.push(ConversationItem::AssistantMessage {
                id: aid.clone(),
                turn_id: tid.clone(),
                text: String::new(),
                reasoning_text: None,
                provider_id: "openai".into(),
                model_id: "gpt-6.2-sol".into(),
                streaming: false,
                interrupted: false,
                usage: None,
                created_at: idx as i64,
            });
            multi_items.push(ConversationItem::Action {
                id: format!("act-{idx}"),
                turn_id: tid,
                assistant_item_id: Some(aid),
                tool_call_id: format!("call-{idx}"),
                tool_name: Some("file_read".into()),
                arguments_json: Some("{\"path\":\"a.rs\"}".into()),
                verb: "读取文件".into(),
                target_label: "a.rs".into(),
                detail: None,
                output_text: Some(huge_log.clone()),
                diff_preview: None,
                exit_code: Some(0),
                state: ActionState::Succeeded,
                operation_id: Some(format!("op-{idx}")),
                artifact_ref: Some(format!("spill-turn-{idx}")),
                undo_token: None,
                undone: false,
                created_at: idx as i64,
            });

            let folded_req = compile_provider_request_full(
                &oai_prov,
                "gpt-6.2-sol",
                "seg-fold",
                &multi_items[..multi_items.len() - 3],
                &multi_items[multi_items.len() - 3..],
                &[],
                &dummy_tools,
                Some(&all_turn_set),
                None,
                None,
                ReasoningEffort::Medium,
                None,
                None,
            );
            let input = folded_req.body["input"].as_array().unwrap();
            let serialized = serde_json::to_string(input).unwrap();
            let cutoff = match idx { 1..=4 => 0, 5..=8 => 2, _ => 6 };
            for turn in 1..=idx {
                assert_eq!(serialized.contains(&format!("spill_id=spill-turn-{turn}")), turn <= cutoff);
            }
            memory.record_request(&folded_req.body, "seg-fold", None);
            assert_eq!(memory.cache_note == Some("历史消息前缀已重整"), matches!(idx, 5 | 9));
            if matches!(idx, 6..=8) {
                assert_eq!(serde_json::to_vec(&input[..previous.len()]).unwrap(), serde_json::to_vec(&previous).unwrap());
            }
            previous = input.clone();
        }
        assert_eq!((1..=11).map(|n| staged_cutoff(n, 6)).collect::<Vec<_>>(), [0,0,0,0,0,0,2,2,2,2,6]);
        let _ = OperationState::Succeeded;
    }
}
