use crate::tools::ToolSpec;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use sudex_protocol::{ConversationItem, ProviderProfile, WireProtocol};

pub const ADAPTER_VERSION: &str = "sudex-adapter-v1";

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

pub fn compute_portable_history_hash(items: &[ConversationItem]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"sudex-portable-v1\n");
    for item in items {
        match item {
            ConversationItem::UserMessage {
                id,
                text,
                context_label,
                ..
            } => {
                hasher.update(b"U:");
                hasher.update(id.as_bytes());
                hasher.update(b":");
                if let Some(ctx) = context_label {
                    hasher.update(ctx.as_bytes());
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
                state,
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
                hasher.update(format!("{state:?}").as_bytes());
                hasher.update(b"\n");
            }
            ConversationItem::Approval { .. }
            | ConversationItem::ModelSwitch { .. }
            | ConversationItem::SystemNotice { .. } => {}
        }
    }
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn format_user_text(text: &str, context_label: Option<&str>) -> String {
    match context_label {
        Some(ctx) if !ctx.trim().is_empty() => format!("[上下文: {}]\n{}", ctx.trim(), text),
        _ => text.to_string(),
    }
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

    match provider.protocol {
        WireProtocol::OpenAiResponses => compile_openai_responses(
            model_id,
            prior_items,
            current_turn_items,
            matching_latest,
            tools,
        ),
        WireProtocol::AnthropicMessages => compile_anthropic_messages(
            provider,
            model_id,
            active_segment_id,
            prior_items,
            current_turn_items,
            matching_latest.is_some(),
            continuations,
            tools,
        ),
        WireProtocol::OpenAiChatCompletions => {
            compile_chat_completions(model_id, prior_items, current_turn_items, tools)
        }
    }
}

fn item_to_portable_role_text(item: &ConversationItem) -> Option<(&'static str, String)> {
    match item {
        ConversationItem::UserMessage {
            text,
            context_label,
            ..
        } => {
            let formatted = format_user_text(text, context_label.as_deref());
            if formatted.trim().is_empty() {
                None
            } else {
                Some(("user", formatted))
            }
        }
        ConversationItem::AssistantMessage { text, .. } => {
            if text.trim().is_empty() {
                None
            } else {
                Some(("assistant", text.clone()))
            }
        }
        ConversationItem::Action {
            verb,
            target_label,
            detail,
            state,
            ..
        } => {
            let summary = match detail {
                Some(d) if !d.trim().is_empty() => {
                    format!("[动作 {state:?}] {verb} {target_label}: {d}")
                }
                _ => format!("[动作 {state:?}] {verb} {target_label}"),
            };
            Some(("assistant", summary))
        }
        _ => None,
    }
}

fn compile_alternating_role_messages<'a>(
    items: impl Iterator<Item = &'a ConversationItem>,
    strip_leading_non_user: bool,
) -> Vec<Value> {
    let mut merged: Vec<(&'static str, String)> = Vec::new();
    for item in items {
        let Some((role, content)) = item_to_portable_role_text(item) else {
            continue;
        };
        if let Some((last_role, last_content)) = merged.last_mut() {
            if *last_role == role {
                last_content.push_str("\n\n");
                last_content.push_str(&content);
                continue;
            }
        }
        merged.push((role, content));
    }

    if strip_leading_non_user {
        while merged.first().map(|(r, _)| *r != "user").unwrap_or(false) {
            merged.remove(0);
        }
    }

    merged
        .into_iter()
        .map(|(role, content)| {
            json!({
                "role": role,
                "content": content,
            })
        })
        .collect()
}

fn compile_openai_responses(
    model_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    matching_latest: Option<&StoredContinuation>,
    tools: &[ToolSpec],
) -> CompiledProviderRequest {
    let prev_resp_id = matching_latest.and_then(|c| c.data.response_id.as_deref());
    let input = if prev_resp_id.is_some() {
        compile_alternating_role_messages(current_turn_items.iter(), false)
    } else {
        compile_alternating_role_messages(prior_items.iter().chain(current_turn_items.iter()), true)
    };

    let mut body = json!({
        "model": model_id,
        "stream": true,
        "input": input,
    });

    if let Some(resp_id) = prev_resp_id {
        body["previous_response_id"] = json!(resp_id);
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
        reused_continuation: prev_resp_id.is_some(),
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

    let mut reused = false;
    let mut merged_messages: Vec<(String, Vec<Value>)> = Vec::new();

    for item in prior_items.iter().chain(current_turn_items.iter()) {
        match item {
            ConversationItem::UserMessage {
                text,
                context_label,
                ..
            } => {
                let formatted = format_user_text(text, context_label.as_deref());
                if formatted.trim().is_empty() {
                    continue;
                }
                let block = json!({ "type": "text", "text": formatted });
                push_anthropic_block(&mut merged_messages, "user", vec![block]);
            }
            ConversationItem::AssistantMessage { id, text, .. } => {
                let mut blocks = Vec::new();
                if let Some(thinking_list) = thinking_by_item.get(id.as_str()) {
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
                if !text.trim().is_empty() {
                    blocks.push(json!({ "type": "text", "text": text }));
                }
                if !blocks.is_empty() {
                    push_anthropic_block(&mut merged_messages, "assistant", blocks);
                }
            }
            ConversationItem::Action {
                verb,
                target_label,
                detail,
                state,
                ..
            } => {
                let summary = match detail {
                    Some(d) if !d.trim().is_empty() => {
                        format!("[动作 {state:?}] {verb} {target_label}: {d}")
                    }
                    _ => format!("[动作 {state:?}] {verb} {target_label}"),
                };
                push_anthropic_block(
                    &mut merged_messages,
                    "assistant",
                    vec![json!({ "type": "text", "text": summary })],
                );
            }
            _ => {}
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

    let mut body = json!({
        "model": model_id,
        "max_tokens": 4096,
        "stream": true,
        "messages": messages_json,
    });

    if !tools.is_empty() {
        let mapped_tools: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.input_schema,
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

fn compile_chat_completions(
    model_id: &str,
    prior_items: &[ConversationItem],
    current_turn_items: &[ConversationItem],
    tools: &[ToolSpec],
) -> CompiledProviderRequest {
    let messages = compile_alternating_role_messages(
        prior_items.iter().chain(current_turn_items.iter()),
        true,
    );

    let mut body = json!({
        "model": model_id,
        "stream": true,
        "messages": messages,
    });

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
        reused_continuation: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sudex_protocol::{ActionState, ModelCapabilities};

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
            // Leading orphan assistant message -> stripped
            ConversationItem::AssistantMessage {
                id: "a0".into(),
                turn_id: "t0".into(),
                text: "残留前言".into(),
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: true,
                created_at: 1,
            },
            ConversationItem::UserMessage {
                id: "u1".into(),
                turn_id: "t1".into(),
                text: "第一问".into(),
                context_label: None,
                created_at: 2,
            },
            // Cancelled empty assistant reply -> skipped
            ConversationItem::AssistantMessage {
                id: "a1-empty".into(),
                turn_id: "t1".into(),
                text: "   ".into(),
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: true,
                created_at: 3,
            },
            // Next user question -> merged with u1 so no two adjacent "user" messages
            ConversationItem::UserMessage {
                id: "u2".into(),
                turn_id: "t2".into(),
                text: "补充第二问".into(),
                context_label: None,
                created_at: 4,
            },
            // Assistant text + Action in same turn -> merged into one "assistant" message
            ConversationItem::AssistantMessage {
                id: "a2".into(),
                turn_id: "t2".into(),
                text: "我先检查一下配置。".into(),
                provider_id: "deepseek".into(),
                model_id: "deepseek-reasoner".into(),
                streaming: false,
                interrupted: false,
                created_at: 5,
            },
            ConversationItem::Action {
                id: "act2".into(),
                turn_id: "t2".into(),
                tool_call_id: "c1".into(),
                verb: "读取文件".into(),
                target_label: "nginx.conf".into(),
                detail: Some("listen 443 ssl".into()),
                state: ActionState::Succeeded,
                operation_id: None,
                artifact_ref: None,
                created_at: 6,
            },
        ];

        let current = vec![ConversationItem::UserMessage {
            id: "u3".into(),
            turn_id: "t3".into(),
            text: "继续总结".into(),
            context_label: None,
            created_at: 7,
        }];

        let compiled =
            compile_provider_request(&provider, "deepseek-reasoner", "seg-1", &prior, &current, &[], &[]);
        let msgs = compiled.body["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 3);
        assert_eq!(msgs[0]["role"], "user");
        assert_eq!(msgs[0]["content"], "第一问\n\n补充第二问");
        assert_eq!(msgs[1]["role"], "assistant");
        assert!(msgs[1]["content"].as_str().unwrap().contains("我先检查一下配置。"));
        assert!(msgs[1]["content"].as_str().unwrap().contains("[动作 Succeeded] 读取文件 nginx.conf"));
        assert_eq!(msgs[2]["role"], "user");
        assert_eq!(msgs[2]["content"], "继续总结");
    }
}
