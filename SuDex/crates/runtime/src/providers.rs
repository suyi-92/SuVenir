use crate::context::{AnthropicThinkingBlock, ContinuationData};
use crate::credentials::validate_endpoint;
use crate::sse::{SseEvent, SseParser};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};
use sudex_protocol::{ProviderProfile, WireProtocol};
use tokio::sync::watch;

pub const MAX_TOOL_ARGS_BYTES: usize = 512 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone)]
pub struct CompletedToolCall {
    pub call_id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StreamTermination {
    Completed,
    Cancelled,
    Interrupted(String),
}

#[derive(Debug)]
pub struct ProviderStreamResult {
    pub full_text: String,
    pub tool_calls: Vec<CompletedToolCall>,
    pub continuation: ContinuationData,
    pub termination: StreamTermination,
}

async fn read_bounded_error_body(mut resp: reqwest::Response, max_chars: usize) -> String {
    let mut collected = Vec::with_capacity(1024);
    while collected.len() < MAX_ERROR_BODY_BYTES {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                let remain = MAX_ERROR_BODY_BYTES - collected.len();
                let take_len = chunk.len().min(remain);
                collected.extend_from_slice(&chunk[..take_len]);
                if take_len < chunk.len() {
                    break;
                }
            }
            Ok(None) | Err(_) => break,
        }
    }
    let decoded = String::from_utf8_lossy(&collected);
    decoded.chars().take(max_chars).collect::<String>().trim().to_string()
}

pub async fn probe_provider(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
) -> Result<(u64, String), String> {
    let checked = validate_endpoint(&provider.endpoint)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !checked.is_local_loopback && trimmed_key.is_none() {
        return Err("公网服务商尚未配置 API 密钥".into());
    }

    let model = provider
        .models
        .first()
        .map(|m| m.id.as_str())
        .unwrap_or(provider.default_model.as_str());

    let probe_body = match provider.protocol {
        WireProtocol::OpenAiResponses => json!({
            "model": model,
            "stream": true,
            "max_output_tokens": 16,
            "input": [{ "role": "user", "content": "ping" }],
        }),
        WireProtocol::AnthropicMessages => json!({
            "model": model,
            "max_tokens": 8,
            "stream": true,
            "messages": [{ "role": "user", "content": [{ "type": "text", "text": "ping" }] }],
        }),
        WireProtocol::OpenAiChatCompletions => json!({
            "model": model,
            "stream": true,
            "max_tokens": 8,
            "messages": [{ "role": "user", "content": "ping" }],
        }),
    };

    let started = Instant::now();
    let mut req = http
        .post(&checked.normalized)
        .timeout(Duration::from_secs(15))
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");

    let payload_bytes =
        serde_json::to_vec(&probe_body).map_err(|e| format!("序列化探测请求失败：{e}"))?;
    req = attach_auth_headers(req, provider.protocol, trimmed_key);
    let resp = req
        .body(payload_bytes)
        .send()
        .await
        .map_err(|e| format!("连接接口失败：{e}"))?;

    let status = resp.status();
    let latency_ms = started.elapsed().as_millis() as u64;
    if !status.is_success() {
        let brief = read_bounded_error_body(resp, 180).await;
        return Err(format!("HTTP {}：{}", status.as_u16(), brief));
    }

    Ok((
        latency_ms,
        format!("连接成功（HTTP {}，耗时 {} ms）", status.as_u16(), latency_ms),
    ))
}

pub async fn stream_provider_response<F>(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
    request_body: &Value,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_text_delta: F,
) -> Result<ProviderStreamResult, String>
where
    F: FnMut(&str),
{
    let checked = validate_endpoint(&provider.endpoint)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !checked.is_local_loopback && trimmed_key.is_none() {
        return Err(format!(
            "服务商「{}」尚未配置 API 密钥，请在设置页填写密钥后再试",
            provider.name
        ));
    }

    if *cancel_rx.borrow() {
        return Ok(ProviderStreamResult {
            full_text: String::new(),
            tool_calls: Vec::new(),
            continuation: ContinuationData::default(),
            termination: StreamTermination::Cancelled,
        });
    }

    let payload_bytes =
        serde_json::to_vec(request_body).map_err(|e| format!("序列化请求体失败：{e}"))?;
    let mut req = http
        .post(&checked.normalized)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");
    req = attach_auth_headers(req, provider.protocol, trimmed_key);

    let mut response = tokio::select! {
        _ = wait_cancelled(cancel_rx) => {
            return Ok(ProviderStreamResult {
                full_text: String::new(),
                tool_calls: Vec::new(),
                continuation: ContinuationData::default(),
                termination: StreamTermination::Cancelled,
            });
        }
        res = req.body(payload_bytes).send() => {
            res.map_err(|e| format!("请求服务商「{}」失败：{e}", provider.name))?
        }
    };

    let status = response.status();
    if !status.is_success() {
        let brief = read_bounded_error_body(response, 240).await;
        return Err(format!(
            "服务商「{}」返回 HTTP {}：{}",
            provider.name,
            status.as_u16(),
            brief
        ));
    }

    let mut sse = SseParser::new();
    let mut state = ProtocolStreamState::new(provider.protocol);

    loop {
        let next_chunk = tokio::select! {
            _ = wait_cancelled(cancel_rx) => {
                return Ok(ProviderStreamResult {
                    full_text: state.full_text,
                    tool_calls: Vec::new(),
                    continuation: ContinuationData::default(),
                    termination: StreamTermination::Cancelled,
                });
            }
            chunk_res = response.chunk() => chunk_res,
        };

        match next_chunk {
            Ok(Some(chunk)) => {
                let events = sse.push_bytes(&chunk)?;
                for ev in events {
                    state.handle_event(ev, &mut on_text_delta)?;
                }
            }
            Ok(None) => {
                let tail_events = sse.finish()?;
                for ev in tail_events {
                    state.handle_event(ev, &mut on_text_delta)?;
                }
                break;
            }
            Err(err) => {
                return Ok(ProviderStreamResult {
                    full_text: state.full_text,
                    tool_calls: Vec::new(),
                    continuation: ContinuationData::default(),
                    termination: StreamTermination::Interrupted(format!(
                        "流式网络连接中断：{err}"
                    )),
                });
            }
        }
    }

    Ok(state.finalize())
}

fn attach_auth_headers(
    req: reqwest::RequestBuilder,
    protocol: WireProtocol,
    api_key: Option<&str>,
) -> reqwest::RequestBuilder {
    match protocol {
        WireProtocol::AnthropicMessages => {
            let req = req.header("anthropic-version", "2023-06-01");
            if let Some(key) = api_key {
                req.header("x-api-key", key)
            } else {
                req
            }
        }
        WireProtocol::OpenAiResponses | WireProtocol::OpenAiChatCompletions => {
            if let Some(key) = api_key {
                req.header("Authorization", format!("Bearer {key}"))
            } else {
                req
            }
        }
    }
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

fn append_bounded_tool_buf(target: &mut String, part: &str) -> Result<(), String> {
    if target.len().saturating_add(part.len()) > MAX_TOOL_ARGS_BYTES {
        return Err(format!(
            "工具调用参数体积超出安全上限 ({} bytes)",
            MAX_TOOL_ARGS_BYTES
        ));
    }
    target.push_str(part);
    Ok(())
}

#[derive(Default)]
struct PendingFunctionCall {
    call_id: String,
    name: String,
    arguments_buf: String,
    completed: bool,
}

enum AnthropicBlock {
    Text,
    Thinking {
        thinking: String,
        signature: String,
    },
    ToolUse {
        id: String,
        name: String,
        json_buf: String,
        has_initial_empty_object: bool,
        stopped: bool,
    },
}

struct ProtocolStreamState {
    protocol: WireProtocol,
    full_text: String,
    saw_clean_end: bool,
    // OpenAI Responses
    response_id: Option<String>,
    responses_incomplete_reason: Option<String>,
    reasoning_items: Vec<Value>,
    responses_calls: BTreeMap<String, PendingFunctionCall>,
    // Anthropic Messages
    anthropic_blocks: BTreeMap<usize, AnthropicBlock>,
    anthropic_stop_reason: Option<String>,
    // Chat Completions
    reasoning_buf: String,
    chat_calls: BTreeMap<usize, PendingFunctionCall>,
    chat_finish_reason: Option<String>,
}

impl ProtocolStreamState {
    fn new(protocol: WireProtocol) -> Self {
        Self {
            protocol,
            full_text: String::new(),
            saw_clean_end: false,
            response_id: None,
            responses_incomplete_reason: None,
            reasoning_items: Vec::new(),
            responses_calls: BTreeMap::new(),
            anthropic_blocks: BTreeMap::new(),
            anthropic_stop_reason: None,
            reasoning_buf: String::new(),
            chat_calls: BTreeMap::new(),
            chat_finish_reason: None,
        }
    }

    fn handle_event<F>(&mut self, ev: SseEvent, on_text_delta: &mut F) -> Result<(), String>
    where
        F: FnMut(&str),
    {
        match self.protocol {
            WireProtocol::OpenAiResponses => self.handle_openai_responses(ev, on_text_delta),
            WireProtocol::AnthropicMessages => self.handle_anthropic(ev, on_text_delta),
            WireProtocol::OpenAiChatCompletions => self.handle_chat_completions(ev, on_text_delta),
        }
    }

    fn handle_openai_responses<F>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut F,
    ) -> Result<(), String>
    where
        F: FnMut(&str),
    {
        let trimmed = ev.data.trim();
        if trimmed.is_empty() || trimmed == "[DONE]" {
            if trimmed == "[DONE]" {
                self.saw_clean_end = true;
            }
            return Ok(());
        }
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("解析 OpenAI Responses 事件失败：{e}"))?;
        let event_type = ev
            .event
            .as_deref()
            .or_else(|| val.get("type").and_then(Value::as_str))
            .unwrap_or("");

        match event_type {
            "response.created" => {
                if let Some(id) = val
                    .pointer("/response/id")
                    .or_else(|| val.get("id"))
                    .and_then(Value::as_str)
                {
                    self.response_id = Some(id.to_string());
                }
            }
            "response.output_text.delta" => {
                if let Some(delta) = val.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        self.full_text.push_str(delta);
                        on_text_delta(delta);
                    }
                }
            }
            "response.output_item.added" => {
                if let Some(item) = val.get("item") {
                    if item.get("type").and_then(Value::as_str) == Some("function_call") {
                        let key = item
                            .get("id")
                            .or_else(|| item.get("call_id"))
                            .and_then(Value::as_str)
                            .unwrap_or("call_0")
                            .to_string();
                        let call_id = item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or(&key)
                            .to_string();
                        let name = item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let mut arguments_buf = String::new();
                        if let Some(init_args) = item.get("arguments").and_then(Value::as_str) {
                            append_bounded_tool_buf(&mut arguments_buf, init_args)?;
                        }
                        self.responses_calls.insert(
                            key,
                            PendingFunctionCall {
                                call_id,
                                name,
                                arguments_buf,
                                completed: false,
                            },
                        );
                    }
                }
            }
            "response.function_call_arguments.delta" => {
                let item_id = val
                    .get("item_id")
                    .and_then(Value::as_str)
                    .unwrap_or("call_0");
                let delta = val.get("delta").and_then(Value::as_str).unwrap_or("");
                if let Some(entry) = self.responses_calls.get_mut(item_id) {
                    append_bounded_tool_buf(&mut entry.arguments_buf, delta)?;
                } else if let Some((_, first)) = self.responses_calls.iter_mut().next_back() {
                    append_bounded_tool_buf(&mut first.arguments_buf, delta)?;
                }
            }
            "response.output_item.done" => {
                if let Some(item) = val.get("item") {
                    match item.get("type").and_then(Value::as_str) {
                        Some("function_call") => {
                            let key = item
                                .get("id")
                                .or_else(|| item.get("call_id"))
                                .and_then(Value::as_str)
                                .unwrap_or("call_0")
                                .to_string();
                            let call_id = item
                                .get("call_id")
                                .or_else(|| item.get("id"))
                                .and_then(Value::as_str)
                                .unwrap_or(&key)
                                .to_string();
                            let name = item
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let entry = self.responses_calls.entry(key).or_default();
                            if !call_id.is_empty() {
                                entry.call_id = call_id;
                            }
                            if !name.is_empty() {
                                entry.name = name;
                            }
                            if let Some(args) = item.get("arguments").and_then(Value::as_str) {
                                if !args.is_empty() {
                                    if args.len() > MAX_TOOL_ARGS_BYTES {
                                        return Err(format!(
                                            "工具调用参数体积超出安全上限 ({} bytes)",
                                            MAX_TOOL_ARGS_BYTES
                                        ));
                                    }
                                    entry.arguments_buf = args.to_string();
                                }
                            }
                            entry.completed = true;
                        }
                        Some("reasoning") => {
                            self.reasoning_items.push(item.clone());
                        }
                        Some("message") if self.full_text.is_empty() => {
                            if let Some(arr) = item.get("content").and_then(Value::as_array) {
                                for part in arr {
                                    if let Some(txt) = part.get("text").and_then(Value::as_str) {
                                        if !txt.is_empty() {
                                            self.full_text.push_str(txt);
                                            on_text_delta(txt);
                                        }
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            "response.incomplete" => {
                let reason = val
                    .pointer("/response/incomplete_details/reason")
                    .and_then(Value::as_str)
                    .unwrap_or("incomplete");
                self.responses_incomplete_reason = Some(reason.to_string());
                self.saw_clean_end = true;
            }
            "response.completed" => {
                if let Some(id) = val
                    .pointer("/response/id")
                    .or_else(|| val.get("id"))
                    .and_then(Value::as_str)
                {
                    self.response_id = Some(id.to_string());
                }
                if let Some(st) = val.pointer("/response/status").and_then(Value::as_str) {
                    if st != "completed" {
                        self.responses_incomplete_reason = Some(st.to_string());
                    }
                }
                self.saw_clean_end = true;
            }
            "response.failed" | "error" => {
                let msg = val
                    .pointer("/error/message")
                    .or_else(|| val.pointer("/response/error/message"))
                    .or_else(|| val.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("服务商返回流式错误");
                return Err(msg.to_string());
            }
            _ => {}
        }
        Ok(())
    }

    fn handle_anthropic<F>(&mut self, ev: SseEvent, on_text_delta: &mut F) -> Result<(), String>
    where
        F: FnMut(&str),
    {
        let trimmed = ev.data.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let val: Value =
            serde_json::from_str(trimmed).map_err(|e| format!("解析 Anthropic 事件失败：{e}"))?;
        let event_type = ev
            .event
            .as_deref()
            .or_else(|| val.get("type").and_then(Value::as_str))
            .unwrap_or("");

        match event_type {
            "message_start" => {
                if let Some(id) = val.pointer("/message/id").and_then(Value::as_str) {
                    self.response_id = Some(id.to_string());
                }
            }
            "content_block_start" => {
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                if let Some(cb) = val.get("content_block") {
                    match cb.get("type").and_then(Value::as_str) {
                        Some("text") => {
                            if let Some(init_text) = cb.get("text").and_then(Value::as_str) {
                                if !init_text.is_empty() {
                                    self.full_text.push_str(init_text);
                                    on_text_delta(init_text);
                                }
                            }
                            self.anthropic_blocks.insert(idx, AnthropicBlock::Text);
                        }
                        Some("thinking") => {
                            let thinking = cb
                                .get("thinking")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let signature = cb
                                .get("signature")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            self.anthropic_blocks.insert(
                                idx,
                                AnthropicBlock::Thinking {
                                    thinking,
                                    signature,
                                },
                            );
                        }
                        Some("tool_use") => {
                            let id = cb
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or("toolu_0")
                                .to_string();
                            let name = cb
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            let has_initial_empty_object = cb
                                .get("input")
                                .and_then(Value::as_object)
                                .is_some_and(|m| m.is_empty());
                            self.anthropic_blocks.insert(
                                idx,
                                AnthropicBlock::ToolUse {
                                    id,
                                    name,
                                    json_buf: String::new(),
                                    has_initial_empty_object,
                                    stopped: false,
                                },
                            );
                        }
                        _ => {}
                    }
                }
            }
            "content_block_delta" => {
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                if let Some(delta) = val.get("delta") {
                    match delta.get("type").and_then(Value::as_str) {
                        Some("text_delta") => {
                            if let Some(txt) = delta.get("text").and_then(Value::as_str) {
                                if !txt.is_empty() {
                                    self.full_text.push_str(txt);
                                    on_text_delta(txt);
                                }
                            }
                        }
                        Some("thinking_delta") => {
                            if let Some(AnthropicBlock::Thinking { thinking, .. }) =
                                self.anthropic_blocks.get_mut(&idx)
                            {
                                if let Some(part) = delta.get("thinking").and_then(Value::as_str) {
                                    thinking.push_str(part);
                                }
                            }
                        }
                        Some("signature_delta") => {
                            if let Some(AnthropicBlock::Thinking { signature, .. }) =
                                self.anthropic_blocks.get_mut(&idx)
                            {
                                if let Some(sig) = delta.get("signature").and_then(Value::as_str) {
                                    signature.push_str(sig);
                                }
                            }
                        }
                        Some("input_json_delta") => {
                            if let Some(AnthropicBlock::ToolUse { json_buf, .. }) =
                                self.anthropic_blocks.get_mut(&idx)
                            {
                                if let Some(part) =
                                    delta.get("partial_json").and_then(Value::as_str)
                                {
                                    append_bounded_tool_buf(json_buf, part)?;
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            "content_block_stop" => {
                let idx = val.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                if let Some(AnthropicBlock::ToolUse { stopped, .. }) =
                    self.anthropic_blocks.get_mut(&idx)
                {
                    *stopped = true;
                }
            }
            "message_delta" => {
                if let Some(sr) = val.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    if !sr.is_empty() {
                        self.anthropic_stop_reason = Some(sr.to_string());
                    }
                }
            }
            "message_stop" => {
                self.saw_clean_end = true;
            }
            "error" => {
                let msg = val
                    .pointer("/error/message")
                    .or_else(|| val.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Anthropic 返回流式错误");
                return Err(msg.to_string());
            }
            _ => {}
        }
        Ok(())
    }

    fn handle_chat_completions<F>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut F,
    ) -> Result<(), String>
    where
        F: FnMut(&str),
    {
        let trimmed = ev.data.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        if trimmed == "[DONE]" {
            self.saw_clean_end = true;
            return Ok(());
        }
        let val: Value = serde_json::from_str(trimmed)
            .map_err(|e| format!("解析 Chat Completions 块失败：{e}"))?;
        if let Some(err_msg) = val.pointer("/error/message").and_then(Value::as_str) {
            return Err(err_msg.to_string());
        }

        if let Some(choice) = val
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            if let Some(delta) = choice.get("delta") {
                if let Some(txt) = delta.get("content").and_then(Value::as_str) {
                    if !txt.is_empty() {
                        self.full_text.push_str(txt);
                        on_text_delta(txt);
                    }
                }
                if let Some(rc) = delta.get("reasoning_content").and_then(Value::as_str) {
                    self.reasoning_buf.push_str(rc);
                }
                if let Some(tcs) = delta.get("tool_calls").and_then(Value::as_array) {
                    for tc in tcs {
                        let idx = tc.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
                        let entry = self.chat_calls.entry(idx).or_default();
                        if let Some(id) = tc.get("id").and_then(Value::as_str) {
                            if !id.is_empty() {
                                entry.call_id = id.to_string();
                            }
                        }
                        if let Some(fn_obj) = tc.get("function") {
                            if let Some(name) = fn_obj.get("name").and_then(Value::as_str) {
                                entry.name.push_str(name);
                            }
                            if let Some(args) = fn_obj.get("arguments").and_then(Value::as_str) {
                                append_bounded_tool_buf(&mut entry.arguments_buf, args)?;
                            }
                        }
                    }
                }
            }
            if let Some(fr) = choice.get("finish_reason").and_then(Value::as_str) {
                if !fr.is_empty() {
                    self.saw_clean_end = true;
                    self.chat_finish_reason = Some(fr.to_string());
                    if matches!(fr, "stop" | "tool_calls" | "function_call") {
                        for entry in self.chat_calls.values_mut() {
                            entry.completed = true;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn finalize(self) -> ProviderStreamResult {
        if !self.saw_clean_end {
            return ProviderStreamResult {
                full_text: self.full_text,
                tool_calls: Vec::new(),
                continuation: ContinuationData::default(),
                termination: StreamTermination::Interrupted(
                    "流式响应未收到结束标记即断开，未完整收口的工具调用已丢弃".into(),
                ),
            };
        }

        let mut tool_calls = Vec::new();
        let mut continuation = ContinuationData {
            response_id: self.response_id,
            reasoning_items: self.reasoning_items,
            anthropic_thinking: Vec::new(),
            reasoning_content: (!self.reasoning_buf.is_empty()).then_some(self.reasoning_buf),
        };

        match self.protocol {
            WireProtocol::OpenAiResponses => {
                if let Some(reason) = self.responses_incomplete_reason {
                    return ProviderStreamResult {
                        full_text: self.full_text,
                        tool_calls: Vec::new(),
                        continuation: ContinuationData::default(),
                        termination: StreamTermination::Interrupted(format!(
                            "OpenAI Responses 响应因 {reason} 未完整收口，工具调用已安全丢弃"
                        )),
                    };
                }
                for (_, call) in self.responses_calls {
                    if !call.completed || call.name.trim().is_empty() {
                        return ProviderStreamResult {
                            full_text: self.full_text,
                            tool_calls: Vec::new(),
                            continuation: ContinuationData::default(),
                            termination: StreamTermination::Interrupted(
                                "工具参数流未完成即结束，已安全丢弃".into(),
                            ),
                        };
                    }
                    match parse_tool_json(&call.arguments_buf) {
                        Ok(args) => tool_calls.push(CompletedToolCall {
                            call_id: call.call_id,
                            name: call.name,
                            arguments: args,
                        }),
                        Err(reason) => {
                            return ProviderStreamResult {
                                full_text: self.full_text,
                                tool_calls: Vec::new(),
                                continuation: ContinuationData::default(),
                                termination: StreamTermination::Interrupted(reason),
                            };
                        }
                    }
                }
            }
            WireProtocol::AnthropicMessages => {
                if let Some(sr) = self.anthropic_stop_reason.as_deref() {
                    if !matches!(sr, "end_turn" | "tool_use" | "stop_sequence") {
                        return ProviderStreamResult {
                            full_text: self.full_text,
                            tool_calls: Vec::new(),
                            continuation: ContinuationData::default(),
                            termination: StreamTermination::Interrupted(format!(
                                "Claude 响应因 {sr} 截断或中止，未授权的工具调用已安全丢弃"
                            )),
                        };
                    }
                }

                for (_, block) in self.anthropic_blocks {
                    match block {
                        AnthropicBlock::Text => {}
                        AnthropicBlock::Thinking {
                            thinking,
                            signature,
                        } => {
                            if !thinking.is_empty() {
                                continuation
                                    .anthropic_thinking
                                    .push(AnthropicThinkingBlock {
                                        thinking,
                                        signature,
                                    });
                            }
                        }
                        AnthropicBlock::ToolUse {
                            id,
                            name,
                            json_buf,
                            has_initial_empty_object,
                            stopped,
                        } => {
                            if !stopped || name.trim().is_empty() {
                                return ProviderStreamResult {
                                    full_text: self.full_text,
                                    tool_calls: Vec::new(),
                                    continuation: ContinuationData::default(),
                                    termination: StreamTermination::Interrupted(
                                        "Claude tool_use 未收口即断开，已安全丢弃".into(),
                                    ),
                                };
                            }
                            let raw_json = if json_buf.trim().is_empty() && has_initial_empty_object
                            {
                                "{}"
                            } else {
                                json_buf.as_str()
                            };
                            match parse_tool_json(raw_json) {
                                Ok(args) => tool_calls.push(CompletedToolCall {
                                    call_id: id,
                                    name,
                                    arguments: args,
                                }),
                                Err(reason) => {
                                    return ProviderStreamResult {
                                        full_text: self.full_text,
                                        tool_calls: Vec::new(),
                                        continuation: ContinuationData::default(),
                                        termination: StreamTermination::Interrupted(reason),
                                    };
                                }
                            }
                        }
                    }
                }
            }
            WireProtocol::OpenAiChatCompletions => {
                if let Some(fr) = self.chat_finish_reason.as_deref() {
                    if !matches!(fr, "stop" | "tool_calls" | "function_call") {
                        return ProviderStreamResult {
                            full_text: self.full_text,
                            tool_calls: Vec::new(),
                            continuation: ContinuationData::default(),
                            termination: StreamTermination::Interrupted(format!(
                                "模型输出因 {fr} 截断或拦截，未完整收口的工具调用已安全丢弃"
                            )),
                        };
                    }
                }

                for (idx, call) in self.chat_calls {
                    if !call.completed || call.name.trim().is_empty() {
                        return ProviderStreamResult {
                            full_text: self.full_text,
                            tool_calls: Vec::new(),
                            continuation: ContinuationData::default(),
                            termination: StreamTermination::Interrupted(
                                "Chat Completions 工具调用未收到合法完成标记，已安全丢弃".into(),
                            ),
                        };
                    }
                    match parse_tool_json(&call.arguments_buf) {
                        Ok(args) => tool_calls.push(CompletedToolCall {
                            call_id: if call.call_id.is_empty() {
                                format!("call_{idx}")
                            } else {
                                call.call_id
                            },
                            name: call.name,
                            arguments: args,
                        }),
                        Err(reason) => {
                            return ProviderStreamResult {
                                full_text: self.full_text,
                                tool_calls: Vec::new(),
                                continuation: ContinuationData::default(),
                                termination: StreamTermination::Interrupted(reason),
                            };
                        }
                    }
                }
            }
        }

        ProviderStreamResult {
            full_text: self.full_text,
            tool_calls,
            continuation,
            termination: StreamTermination::Completed,
        }
    }
}

fn parse_tool_json(raw: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("工具调用参数为空（流可能已截断），已安全丢弃".into());
    }
    let parsed: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("工具调用参数 JSON 半截或无效：{e}"))?;
    if !parsed.is_object() {
        return Err("工具调用参数必须是 JSON 对象".into());
    }
    Ok(parsed)
}
