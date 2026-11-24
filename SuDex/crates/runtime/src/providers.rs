use crate::context::{AnthropicThinkingBlock, ContinuationData, DEFAULT_RESPONSES_INSTRUCTIONS};
use crate::credentials::{resolve_models_url, resolve_request_url, sanitize_url_for_display};
use crate::sse::{SseEvent, SseParser};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};
use sudex_protocol::{FetchModelsResult, ModelOption, ProviderProfile, WireProtocol};
use tokio::sync::watch;

pub const MAX_TOOL_ARGS_BYTES: usize = 512 * 1024;
const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;
const MAX_MODELS_BODY_BYTES: usize = 2 * 1024 * 1024;
const MAX_PROBE_SNIFF_BYTES: usize = 8 * 1024;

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
    pub reasoning_text: String,
    pub tool_calls: Vec<CompletedToolCall>,
    pub continuation: ContinuationData,
    pub termination: StreamTermination,
}

async fn read_bounded_body_bytes(
    mut resp: reqwest::Response,
    max_bytes: usize,
    reject_overflow: bool,
) -> Result<Vec<u8>, String> {
    let mut collected = Vec::with_capacity(1024.min(max_bytes));
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取响应正文失败：{}", e.without_url()))?
    {
        if collected.len().saturating_add(chunk.len()) > max_bytes {
            if reject_overflow {
                return Err(format!(
                    "服务端响应体超过安全上限（{} MiB），已停止读取",
                    max_bytes / (1024 * 1024)
                ));
            }
            let remain = max_bytes.saturating_sub(collected.len());
            collected.extend_from_slice(&chunk[..remain]);
            break;
        }
        collected.extend_from_slice(&chunk);
    }
    Ok(collected)
}

async fn read_bounded_error_body(resp: reqwest::Response, max_chars: usize) -> String {
    match read_bounded_body_bytes(resp, MAX_ERROR_BODY_BYTES, false).await {
        Ok(bytes) => {
            let decoded = String::from_utf8_lossy(&bytes);
            decoded
                .chars()
                .take(max_chars)
                .collect::<String>()
                .trim()
                .to_string()
        }
        Err(_) => String::new(),
    }
}

pub(crate) fn format_http_error(
    method: &str,
    display_url: &str,
    status: reqwest::StatusCode,
    location: Option<&str>,
    body_brief: &str,
) -> String {
    let code = status.as_u16();
    let detail = if body_brief.trim().is_empty() {
        "服务端未返回正文".to_string()
    } else {
        body_brief.trim().to_string()
    };

    let hint = if status.is_redirection() {
        if let Some(loc) = location.map(str::trim).filter(|s| !s.is_empty()) {
            format!(
                "接口发生重定向（目标：{}），为防 API 密钥跨站外泄已拒绝自动跳转，请直接填写最终 https:// 地址。",
                sanitize_url_for_display(loc)
            )
        } else {
            "接口发生重定向，为防 API 密钥跨站外泄已拒绝自动跳转，请核对最终接口地址。".to_string()
        }
    } else {
        match code {
            401 => "建议：API 密钥无效、已过期或格式不匹配，请重新填写并核对。".to_string(),
            403 => "建议：当前密钥无权访问该接口或模型，请检查权限、余额或中转站分组限制。".to_string(),
            404 => "建议：请核对接口地址（Base URL）是否正确，或尝试切换 OpenAI Responses / Chat Completions 协议。".to_string(),
            400 | 422 => "建议：请求参数或模型标识不被目标接口接受，请核对模型 ID 与通信协议。".to_string(),
            429 => "建议：请求频率超限或额度不足，请稍后重试。".to_string(),
            500..=599 => "建议：上游服务端暂时异常，请稍后重试。".to_string(),
            _ => "请检查服务商接口地址、协议类型与鉴权配置。".to_string(),
        }
    };

    format!("{method} {display_url} 返回 HTTP {code}（{detail}）。{hint}")
}

pub(crate) fn format_network_error(
    method: &str,
    display_url: &str,
    err: reqwest::Error,
) -> String {
    let kind = if err.is_timeout() {
        "请求超时"
    } else if err.is_connect() {
        "无法建立连接（请检查网络、代理设置或地址是否可达）"
    } else if err.is_decode() {
        "响应内容解码失败"
    } else {
        "网络请求异常"
    };
    let clean = err.without_url();
    format!("{method} {display_url} {kind}：{clean}")
}

fn extract_json_error_detail(val: &Value) -> Option<String> {
    let candidate = val
        .get("error")
        .filter(|e| !e.is_null() && **e != Value::Bool(false))
        .or_else(|| {
            val.get("response")
                .and_then(|r| r.get("error"))
                .filter(|e| !e.is_null() && **e != Value::Bool(false))
        });

    let err_val = match candidate {
        Some(v) => v,
        None => {
            if matches!(
                val.get("type").and_then(Value::as_str),
                Some("error" | "response.failed")
            ) {
                val
            } else {
                return None;
            }
        }
    };

    if let Some(s) = err_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
        return Some(s.chars().take(240).collect());
    }
    if let Some(msg) = err_val
        .get("message")
        .or_else(|| err_val.get("msg"))
        .or_else(|| err_val.get("detail"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(msg.chars().take(240).collect());
    }
    let compact = err_val.to_string();
    let trimmed = compact.trim();
    if trimmed.is_empty() {
        Some("未知接口错误".into())
    } else {
        Some(trimmed.chars().take(240).collect())
    }
}

pub(crate) fn inspect_probe_success_payload(
    display_url: &str,
    status: reqwest::StatusCode,
    bytes: &[u8],
) -> Result<(), String> {
    if bytes.is_empty() {
        return Ok(());
    }
    let decoded = String::from_utf8_lossy(bytes);
    let trimmed = decoded
        .strip_prefix('\u{FEFF}')
        .unwrap_or(&decoded)
        .trim_start();
    if trimmed.is_empty() {
        return Ok(());
    }

    let head_lower: String = trimmed.chars().take(32).collect::<String>().to_ascii_lowercase();
    if head_lower.starts_with("<!doctype") || head_lower.starts_with("<html") {
        return Err(format!(
            "POST {display_url} 返回了 HTML 网页而非 API 响应，请检查接口地址（Base URL）是否正确。"
        ));
    }

    if trimmed.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if let Some(detail) = extract_json_error_detail(&val) {
                return Err(format!(
                    "POST {display_url} 返回 HTTP {}，但响应体包含接口错误：{detail}",
                    status.as_u16()
                ));
            }
        }
        return Ok(());
    }

    if trimmed.contains("data:") || trimmed.contains("event:") {
        let mut parser = SseParser::new();
        let mut events = parser.push_bytes(bytes).unwrap_or_default();
        if let Ok(tail) = parser.finish() {
            events.extend(tail);
        }
        for ev in events {
            let is_err_event = matches!(
                ev.event.as_deref(),
                Some("error" | "response.failed")
            );
            let data_trimmed = ev.data.trim();
            if let Ok(val) = serde_json::from_str::<Value>(data_trimmed) {
                if let Some(detail) = extract_json_error_detail(&val) {
                    return Err(format!(
                        "POST {display_url} 返回流式错误：{detail}"
                    ));
                }
            }
            if is_err_event {
                let detail = if data_trimmed.is_empty() {
                    "服务端返回错误事件".to_string()
                } else {
                    data_trimmed.chars().take(240).collect()
                };
                return Err(format!("POST {display_url} 返回流式错误：{detail}"));
            }
        }
    }

    Ok(())
}

async fn sniff_probe_response_bytes(
    resp: &mut reqwest::Response,
    display_url: &str,
) -> Result<Vec<u8>, String> {
    let mut buf = Vec::with_capacity(1024);
    let first = match tokio::time::timeout(Duration::from_secs(5), resp.chunk()).await {
        Ok(Ok(Some(chunk))) => chunk,
        Ok(Ok(None)) => return Ok(buf),
        Ok(Err(err)) => return Err(format_network_error("POST", display_url, err)),
        Err(_) => return Ok(buf),
    };
    let take_first = first.len().min(MAX_PROBE_SNIFF_BYTES);
    buf.extend_from_slice(&first[..take_first]);

    // If first chunk starts a JSON envelope or SSE frame that isn't complete yet, read briefly
    // within a short cap so we catch multi-chunk 200 HTML/JSON/SSE errors without blocking streams.
    for _ in 0..3 {
        if buf.len() >= MAX_PROBE_SNIFF_BYTES {
            break;
        }
        let text = String::from_utf8_lossy(&buf);
        let trimmed = text.trim_start();
        let needs_more_json =
            trimmed.starts_with('{') && serde_json::from_str::<Value>(trimmed).is_err();
        let needs_more_sse = (trimmed.starts_with("event:") || trimmed.starts_with("data:"))
            && !trimmed.contains("\n\n")
            && !trimmed.contains("\r\n\r\n");
        if !needs_more_json && !needs_more_sse {
            break;
        }
        match tokio::time::timeout(Duration::from_millis(250), resp.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let remain = MAX_PROBE_SNIFF_BYTES.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..chunk.len().min(remain)]);
            }
            Ok(Ok(None)) | Err(_) => break,
            Ok(Err(err)) => return Err(format_network_error("POST", display_url, err)),
        }
    }
    Ok(buf)
}

pub async fn probe_endpoint(
    http: &reqwest::Client,
    protocol: WireProtocol,
    raw_endpoint: &str,
    api_key: Option<&str>,
    model_id: &str,
) -> Result<(u64, String, String), String> {
    let resolved = resolve_request_url(raw_endpoint, protocol)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !resolved.is_local_loopback && trimmed_key.is_none() {
        return Err("公网服务商尚未配置 API 密钥，请先填写 API Key 再测试连接".into());
    }
    let model = model_id.trim();
    if model.is_empty() {
        return Err("请先指定至少一个模型 ID 再测试连接".into());
    }

    let probe_body = match protocol {
        WireProtocol::OpenAiResponses => json!({
            "model": model,
            "stream": true,
            "store": false,
            "instructions": DEFAULT_RESPONSES_INSTRUCTIONS,
            "input": [{
                "type": "message",
                "role": "user",
                "content": [{ "type": "input_text", "text": "ping" }],
            }],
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
        .post(&resolved.url)
        .timeout(Duration::from_secs(15))
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");

    let payload_bytes =
        serde_json::to_vec(&probe_body).map_err(|e| format!("序列化探测请求失败：{e}"))?;
    req = attach_auth_headers(req, protocol, trimmed_key);
    let mut resp = req
        .body(payload_bytes)
        .send()
        .await
        .map_err(|e| format_network_error("POST", &resolved.display_url, e))?;

    let status = resp.status();
    let latency_ms = started.elapsed().as_millis() as u64;
    if !status.is_success() {
        let location = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let brief = read_bounded_error_body(resp, 240).await;
        return Err(format_http_error(
            "POST",
            &resolved.display_url,
            status,
            location.as_deref(),
            &brief,
        ));
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("text/html") || content_type.contains("application/xhtml") {
        let ct_short = content_type
            .split(';')
            .next()
            .unwrap_or("text/html")
            .trim();
        return Err(format!(
            "POST {} 返回了网页内容（Content-Type: {ct_short}）而非 API 响应，请检查接口地址（Base URL）是否正确。",
            resolved.display_url
        ));
    }

    let sniffed = sniff_probe_response_bytes(&mut resp, &resolved.display_url).await?;
    inspect_probe_success_payload(&resolved.display_url, status, &sniffed)?;

    Ok((
        latency_ms,
        format!(
            "连接成功（HTTP {}，耗时 {} ms · {}）",
            status.as_u16(),
            latency_ms,
            resolved.display_url
        ),
        resolved.display_url,
    ))
}

pub async fn probe_provider(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
) -> Result<(u64, String), String> {
    let model = if !provider.default_model.trim().is_empty() {
        provider.default_model.as_str()
    } else {
        provider
            .models
            .first()
            .map(|m| m.id.as_str())
            .unwrap_or("")
    };
    let (latency, msg, _url) =
        probe_endpoint(http, provider.protocol, &provider.endpoint, api_key, model).await?;
    Ok((latency, msg))
}

pub async fn fetch_models_from_endpoint(
    http: &reqwest::Client,
    protocol: WireProtocol,
    raw_endpoint: &str,
    api_key: Option<&str>,
) -> Result<FetchModelsResult, String> {
    let resolved = resolve_models_url(raw_endpoint, protocol)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !resolved.is_local_loopback && trimmed_key.is_none() {
        return Err("公网服务商尚未配置 API 密钥，请先填写 API Key 再拉取模型列表".into());
    }

    let mut req = http
        .get(&resolved.url)
        .timeout(Duration::from_secs(15))
        .header("Accept", "application/json");
    req = attach_auth_headers(req, protocol, trimmed_key);

    let resp = req
        .send()
        .await
        .map_err(|e| format_network_error("GET", &resolved.display_url, e))?;

    let status = resp.status();
    if !status.is_success() {
        let location = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let brief = read_bounded_error_body(resp, 240).await;
        return Err(format_http_error(
            "GET",
            &resolved.display_url,
            status,
            location.as_deref(),
            &brief,
        ));
    }

    let body_bytes = read_bounded_body_bytes(resp, MAX_MODELS_BODY_BYTES, true).await?;
    let val: Value = serde_json::from_slice(&body_bytes)
        .map_err(|e| format!("解析模型列表 JSON 失败（{}）：{e}", resolved.display_url))?;

    let models = parse_model_list_payload(&val);
    if models.is_empty() {
        return Err(format!(
            "GET {} 返回成功，但未解析出可用模型条目（可手动添加模型 ID）",
            resolved.display_url
        ));
    }

    let count = models.len();
    Ok(FetchModelsResult {
        models,
        resolved_url: resolved.display_url.clone(),
        message: Some(format!(
            "已从 {} 拉取 {} 个可用模型",
            resolved.display_url, count
        )),
    })
}

pub fn parse_model_list_payload(val: &Value) -> Vec<ModelOption> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    let mut push_entry = |id_raw: &str, label_raw: Option<&str>| {
        let id = id_raw.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            return;
        }
        let label = label_raw
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        out.push(ModelOption {
            id: id.to_string(),
            label: label.to_string(),
        });
    };

    if let Some(arr) = val.get("data").and_then(Value::as_array) {
        for item in arr {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                let label = item
                    .get("display_name")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str);
                push_entry(id, label);
            } else if let Some(id) = item.as_str() {
                push_entry(id, None);
            }
        }
    } else if let Some(arr) = val.get("models").and_then(Value::as_array) {
        for item in arr {
            if let Some(id) = item
                .get("id")
                .or_else(|| item.get("name"))
                .or_else(|| item.get("model"))
                .and_then(Value::as_str)
            {
                let label = item
                    .get("display_name")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str);
                push_entry(id, label);
            } else if let Some(id) = item.as_str() {
                push_entry(id, None);
            }
        }
    } else if let Some(arr) = val.as_array() {
        for item in arr {
            if let Some(id) = item
                .get("id")
                .or_else(|| item.get("name"))
                .and_then(Value::as_str)
            {
                let label = item
                    .get("display_name")
                    .or_else(|| item.get("name"))
                    .and_then(Value::as_str);
                push_entry(id, label);
            } else if let Some(id) = item.as_str() {
                push_entry(id, None);
            }
        }
    }

    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

pub async fn stream_provider_response<F>(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
    request_body: &Value,
    cancel_rx: &mut watch::Receiver<bool>,
    on_text_delta: F,
) -> Result<ProviderStreamResult, String>
where
    F: FnMut(&str),
{
    stream_provider_response_with_reasoning(
        http,
        provider,
        api_key,
        request_body,
        cancel_rx,
        on_text_delta,
        |_| {},
    )
    .await
}

pub async fn stream_provider_response_with_reasoning<FText, FReason>(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
    request_body: &Value,
    cancel_rx: &mut watch::Receiver<bool>,
    mut on_text_delta: FText,
    mut on_reasoning_delta: FReason,
) -> Result<ProviderStreamResult, String>
where
    FText: FnMut(&str),
    FReason: FnMut(&str),
{
    let resolved = resolve_request_url(&provider.endpoint, provider.protocol)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !resolved.is_local_loopback && trimmed_key.is_none() {
        return Err(format!(
            "服务商「{}」尚未配置 API 密钥，请在设置页填写密钥后再试",
            provider.name
        ));
    }

    if *cancel_rx.borrow() {
        return Ok(ProviderStreamResult {
            full_text: String::new(),
            reasoning_text: String::new(),
            tool_calls: Vec::new(),
            continuation: ContinuationData::default(),
            termination: StreamTermination::Cancelled,
        });
    }

    let payload_bytes =
        serde_json::to_vec(request_body).map_err(|e| format!("序列化请求体失败：{e}"))?;
    let mut req = http
        .post(&resolved.url)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream");
    req = attach_auth_headers(req, provider.protocol, trimmed_key);

    let mut response = tokio::select! {
        _ = wait_cancelled(cancel_rx) => {
            return Ok(ProviderStreamResult {
                full_text: String::new(),
                reasoning_text: String::new(),
                tool_calls: Vec::new(),
                continuation: ContinuationData::default(),
                termination: StreamTermination::Cancelled,
            });
        }
        res = req.body(payload_bytes).send() => {
            res.map_err(|e| format_network_error("POST", &resolved.display_url, e))?
        }
    };

    let status = response.status();
    if !status.is_success() {
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let brief = read_bounded_error_body(response, 320).await;
        return Err(format_http_error(
            "POST",
            &resolved.display_url,
            status,
            location.as_deref(),
            &brief,
        ));
    }

    let mut sse = SseParser::new();
    let mut state = ProtocolStreamState::new(provider.protocol);

    loop {
        let next_chunk = tokio::select! {
            _ = wait_cancelled(cancel_rx) => {
                let reasoning_text = state.display_reasoning_text();
                return Ok(ProviderStreamResult {
                    full_text: state.full_text,
                    reasoning_text,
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
                    state.handle_event(ev, &mut on_text_delta, &mut on_reasoning_delta)?;
                }
            }
            Ok(None) => {
                let tail_events = sse.finish()?;
                for ev in tail_events {
                    state.handle_event(ev, &mut on_text_delta, &mut on_reasoning_delta)?;
                }
                break;
            }
            Err(err) => {
                let reasoning_text = state.display_reasoning_text();
                let clean = err.without_url();
                return Ok(ProviderStreamResult {
                    full_text: state.full_text,
                    reasoning_text,
                    tool_calls: Vec::new(),
                    continuation: ContinuationData::default(),
                    termination: StreamTermination::Interrupted(format!(
                        "流式网络连接中断（{}）：{clean}",
                        resolved.display_url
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
    reasoning_display_buf: String,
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
            reasoning_display_buf: String::new(),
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

    fn display_reasoning_text(&self) -> String {
        if !self.reasoning_display_buf.is_empty() {
            self.reasoning_display_buf.clone()
        } else {
            self.reasoning_buf.clone()
        }
    }

    fn handle_event<FText, FReason>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut FText,
        on_reasoning_delta: &mut FReason,
    ) -> Result<(), String>
    where
        FText: FnMut(&str),
        FReason: FnMut(&str),
    {
        match self.protocol {
            WireProtocol::OpenAiResponses => {
                self.handle_openai_responses(ev, on_text_delta, on_reasoning_delta)
            }
            WireProtocol::AnthropicMessages => {
                self.handle_anthropic(ev, on_text_delta, on_reasoning_delta)
            }
            WireProtocol::OpenAiChatCompletions => {
                self.handle_chat_completions(ev, on_text_delta, on_reasoning_delta)
            }
        }
    }

    fn handle_openai_responses<FText, FReason>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut FText,
        on_reasoning_delta: &mut FReason,
    ) -> Result<(), String>
    where
        FText: FnMut(&str),
        FReason: FnMut(&str),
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
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                if let Some(delta) = val.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        self.reasoning_display_buf.push_str(delta);
                        on_reasoning_delta(delta);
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
                            if self.reasoning_display_buf.is_empty() {
                                let fallback = extract_responses_reasoning_summary(item);
                                if !fallback.is_empty() {
                                    self.reasoning_display_buf.push_str(&fallback);
                                    on_reasoning_delta(&fallback);
                                }
                            }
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

    fn handle_anthropic<FText, FReason>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut FText,
        on_reasoning_delta: &mut FReason,
    ) -> Result<(), String>
    where
        FText: FnMut(&str),
        FReason: FnMut(&str),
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
                            if !thinking.is_empty() {
                                self.reasoning_display_buf.push_str(&thinking);
                                on_reasoning_delta(&thinking);
                            }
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
                            if let Some(part) = delta.get("thinking").and_then(Value::as_str) {
                                if !part.is_empty() {
                                    self.reasoning_display_buf.push_str(part);
                                    on_reasoning_delta(part);
                                }
                                if let Some(AnthropicBlock::Thinking { thinking, .. }) =
                                    self.anthropic_blocks.get_mut(&idx)
                                {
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

    fn handle_chat_completions<FText, FReason>(
        &mut self,
        ev: SseEvent,
        on_text_delta: &mut FText,
        on_reasoning_delta: &mut FReason,
    ) -> Result<(), String>
    where
        FText: FnMut(&str),
        FReason: FnMut(&str),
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
                if let Some(rc) = delta
                    .get("reasoning_content")
                    .or_else(|| delta.get("reasoning"))
                    .and_then(Value::as_str)
                {
                    if !rc.is_empty() {
                        self.reasoning_buf.push_str(rc);
                        self.reasoning_display_buf.push_str(rc);
                        on_reasoning_delta(rc);
                    }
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
        let reasoning_text = self.display_reasoning_text();
        if !self.saw_clean_end {
            return ProviderStreamResult {
                full_text: self.full_text,
                reasoning_text,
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
                        reasoning_text,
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
                            reasoning_text,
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
                                reasoning_text,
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
                            reasoning_text,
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
                                    reasoning_text,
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
                                        reasoning_text,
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
                            reasoning_text,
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
                            reasoning_text,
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
                                reasoning_text,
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
            reasoning_text,
            tool_calls,
            continuation,
            termination: StreamTermination::Completed,
        }
    }
}

fn extract_responses_reasoning_summary(item: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(summary_arr) = item.get("summary").and_then(Value::as_array) {
        for entry in summary_arr {
            if let Some(txt) = entry.get("text").and_then(Value::as_str) {
                let clean = txt.trim();
                if !clean.is_empty() {
                    parts.push(clean.to_string());
                }
            }
        }
    }
    if parts.is_empty() {
        if let Some(content_arr) = item.get("content").and_then(Value::as_array) {
            for entry in content_arr {
                if let Some(txt) = entry.get("text").and_then(Value::as_str) {
                    let clean = txt.trim();
                    if !clean.is_empty() {
                        parts.push(clean.to_string());
                    }
                }
            }
        }
    }
    parts.join("\n")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_model_list_supports_openai_anthropic_and_ollama_formats() {
        let openai = json!({
            "data": [
                { "id": "gpt-5.4-mini" },
                { "id": "gpt-5.4" },
                { "id": "gpt-5.4" }
            ]
        });
        let parsed_oai = parse_model_list_payload(&openai);
        assert_eq!(parsed_oai.len(), 2);
        assert_eq!(parsed_oai[0].id, "gpt-5.4");
        assert_eq!(parsed_oai[1].id, "gpt-5.4-mini");

        let anthropic = json!({
            "data": [
                { "id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5" }
            ]
        });
        let parsed_ant = parse_model_list_payload(&anthropic);
        assert_eq!(parsed_ant.len(), 1);
        assert_eq!(parsed_ant[0].label, "Claude Sonnet 4.5");

        let ollama = json!({
            "models": [
                { "name": "qwen2.5-coder:14b" },
                { "name": "deepseek-r1:14b" }
            ]
        });
        let parsed_ol = parse_model_list_payload(&ollama);
        assert_eq!(parsed_ol.len(), 2);
        assert_eq!(parsed_ol[0].id, "deepseek-r1:14b");
        assert_eq!(parsed_ol[1].id, "qwen2.5-coder:14b");
    }

    #[test]
    fn format_http_error_includes_sanitized_url_empty_body_notice_and_actionable_hint() {
        let msg_404 = format_http_error(
            "POST",
            "https://zzz.suyi92.com/v1/responses",
            reqwest::StatusCode::NOT_FOUND,
            None,
            "",
        );
        assert!(msg_404.contains("POST https://zzz.suyi92.com/v1/responses"));
        assert!(msg_404.contains("HTTP 404"));
        assert!(msg_404.contains("服务端未返回正文"));
        assert!(msg_404.contains("Base URL"));

        let msg_307 = format_http_error(
            "POST",
            "https://relay.example/v1/responses",
            reqwest::StatusCode::TEMPORARY_REDIRECT,
            Some("https://user:secret@target.example/v2/responses?token=abc"),
            "",
        );
        assert!(msg_307.contains("https://target.example/v2/responses"));
        assert!(!msg_307.contains("secret"));
        assert!(!msg_307.contains("token=abc"));
    }

    #[tokio::test]
    async fn network_error_strips_query_secrets_via_without_url() {
        // Bind and immediately drop a loopback TCP listener to get a guaranteed refused port
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = listener.local_addr().unwrap();
        drop(listener);

        let client = reqwest::Client::builder()
            .no_proxy()
            .connect_timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        let err = probe_endpoint(
            &client,
            WireProtocol::OpenAiResponses,
            &format!("http://{closed_addr}/v1?api_key=sk-leak-test"),
            None,
            "gpt-5.4",
        )
        .await
        .unwrap_err();

        assert!(err.contains(&format!("http://{closed_addr}/v1/responses")));
        assert!(
            !err.contains("sk-leak-test"),
            "network error leaked query secret: {err}"
        );
    }

    #[tokio::test]
    async fn probe_endpoint_rejects_200_html_json_error_and_sse_error_but_accepts_valid_sse() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let responses = [
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n<!DOCTYPE html><html><body>Login Page</body></html>",
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n<html><body>Proxy Landing</body></html>",
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"error\":{\"message\":\"invalid_api_key_detected\"}}",
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: response.failed\ndata: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"quota_exceeded_200\"}}}\n\n",
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"pong\"}\n\ndata: [DONE]\n\n",
            ];
            for resp in responses {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 4096];
                let _ = sock.read(&mut req_buf).await;
                sock.write_all(resp.as_bytes()).await.unwrap();
                let _ = sock.shutdown().await;
            }
        });

        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let base = format!("http://{addr}/v1");

        let err_html_ct = probe_endpoint(&client, WireProtocol::OpenAiResponses, &base, None, "gpt-5.4")
            .await
            .unwrap_err();
        assert!(err_html_ct.contains("网页内容"), "unexpected: {err_html_ct}");

        let err_html_body = probe_endpoint(&client, WireProtocol::OpenAiResponses, &base, None, "gpt-5.4")
            .await
            .unwrap_err();
        assert!(err_html_body.contains("HTML 网页"), "unexpected: {err_html_body}");

        let err_json = probe_endpoint(&client, WireProtocol::OpenAiResponses, &base, None, "gpt-5.4")
            .await
            .unwrap_err();
        assert!(
            err_json.contains("invalid_api_key_detected"),
            "unexpected: {err_json}"
        );

        let err_sse = probe_endpoint(&client, WireProtocol::OpenAiResponses, &base, None, "gpt-5.4")
            .await
            .unwrap_err();
        assert!(
            err_sse.contains("quota_exceeded_200"),
            "unexpected: {err_sse}"
        );

        let ok = probe_endpoint(&client, WireProtocol::OpenAiResponses, &base, None, "gpt-5.4")
            .await
            .unwrap();
        assert!(ok.1.contains("连接成功"));

        server.await.unwrap();
    }
}
