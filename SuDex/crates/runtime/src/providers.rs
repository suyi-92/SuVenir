use crate::context::{AnthropicThinkingBlock, ContinuationData, DEFAULT_RESPONSES_INSTRUCTIONS};
use crate::credentials::{resolve_models_url, resolve_request_url, sanitize_url_for_display};
use crate::sse::{SseEvent, SseParser};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, Instant};
use sudex_protocol::{
    FetchModelsResult, ModelOption, PerModelCapability, ProviderProfile, ReasoningEffort,
    WireProtocol,
};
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

async fn send_json_post_once(
    client: &reqwest::Client,
    url: &str,
    protocol: WireProtocol,
    api_key: Option<&str>,
    body_val: &Value,
    timeout_opt: Option<Duration>,
) -> Result<Result<reqwest::Response, reqwest::Error>, String> {
    let payload_bytes =
        serde_json::to_vec(body_val).map_err(|e| format!("序列化请求体失败：{e}"))?;
    let mut req = client
        .post(url)
        .header("Content-Type", "application/json")
        .header("Accept", "text/event-stream, application/json");
    if let Some(dur) = timeout_opt {
        req = req.timeout(dur);
    }
    req = attach_auth_headers(req, protocol, api_key);
    Ok(req.body(payload_bytes).send().await)
}

async fn send_models_get_once(
    client: &reqwest::Client,
    url: &str,
    protocol: WireProtocol,
    api_key: Option<&str>,
) -> Result<reqwest::Response, reqwest::Error> {
    let mut req = client
        .get(url)
        .timeout(Duration::from_secs(15))
        .header("Accept", "application/json");
    req = attach_auth_headers(req, protocol, api_key);
    req.send().await
}

fn is_retryable_pre_response_error(err: &reqwest::Error) -> bool {
    err.is_connect() || err.is_request()
}

fn strip_rejected_optional_fields(
    protocol: WireProtocol,
    original: &Value,
    err_body: &str,
) -> Option<Value> {
    let lower = err_body.to_ascii_lowercase();
    let mut cloned = original.clone();
    let obj = cloned.as_object_mut()?;
    let mut changed = false;

    match protocol {
        WireProtocol::OpenAiResponses => {
            if obj.contains_key("include")
                && (lower.contains("include") || lower.contains("encrypted_content"))
            {
                obj.remove("include");
                changed = true;
            }
            if let Some(r_obj) = obj.get_mut("reasoning").and_then(Value::as_object_mut) {
                if r_obj.contains_key("summary") && lower.contains("summary") {
                    r_obj.remove("summary");
                    changed = true;
                }
            }
            if obj.contains_key("store") && lower.contains("store") {
                obj.remove("store");
                changed = true;
            }
            if obj.contains_key("reasoning")
                && (lower.contains("reasoning")
                    || lower.contains("effort")
                    || (!changed
                        && (lower.contains("unsupported parameter")
                            || lower.contains("unknown parameter")
                            || lower.contains("unrecognized"))))
            {
                obj.remove("reasoning");
                obj.remove("include");
                changed = true;
            }
        }
        WireProtocol::OpenAiChatCompletions => {
            if obj.contains_key("reasoning_effort")
                && (lower.contains("reasoning_effort")
                    || lower.contains("reasoning")
                    || lower.contains("unsupported")
                    || lower.contains("unknown")
                    || lower.contains("unrecognized"))
            {
                obj.remove("reasoning_effort");
                changed = true;
            }
        }
        WireProtocol::AnthropicMessages => {
            if obj.contains_key("thinking")
                && (lower.contains("thinking")
                    || lower.contains("budget_tokens")
                    || lower.contains("unsupported")
                    || lower.contains("unknown"))
            {
                obj.remove("thinking");
                obj.insert("max_tokens".to_string(), json!(8192));
                changed = true;
            }
        }
    }

    changed.then_some(cloned)
}

pub async fn probe_endpoint(
    http: &reqwest::Client,
    protocol: WireProtocol,
    raw_endpoint: &str,
    api_key: Option<&str>,
    model_id: &str,
) -> Result<(u64, String, String), String> {
    probe_endpoint_with_fallback(http, None, protocol, raw_endpoint, api_key, model_id).await
}

pub async fn probe_endpoint_with_fallback(
    http: &reqwest::Client,
    http_fallback: Option<&reqwest::Client>,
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
    let mut active_client = http;
    let first_res = send_json_post_once(
        active_client,
        &resolved.url,
        protocol,
        trimmed_key,
        &probe_body,
        Some(Duration::from_secs(15)),
    )
    .await?;
    let mut resp = match first_res {
        Ok(r) => r,
        Err(err) => {
            if let Some(fb) = http_fallback.filter(|_| is_retryable_pre_response_error(&err)) {
                active_client = fb;
                send_json_post_once(
                    active_client,
                    &resolved.url,
                    protocol,
                    trimmed_key,
                    &probe_body,
                    Some(Duration::from_secs(15)),
                )
                .await?
                .map_err(|e2| format_network_error("POST", &resolved.display_url, e2))?
            } else {
                return Err(format_network_error("POST", &resolved.display_url, err));
            }
        }
    };

    let mut status = resp.status();
    if matches!(status.as_u16(), 400 | 422) {
        let location = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let brief = read_bounded_error_body(resp, 240).await;
        if let Some(stripped) = strip_rejected_optional_fields(protocol, &probe_body, &brief) {
            if let Ok(r2) = send_json_post_once(
                active_client,
                &resolved.url,
                protocol,
                trimmed_key,
                &stripped,
                Some(Duration::from_secs(15)),
            )
            .await?
            {
                resp = r2;
                status = resp.status();
            } else {
                return Err(format_http_error(
                    "POST",
                    &resolved.display_url,
                    status,
                    location.as_deref(),
                    &brief,
                ));
            }
        } else {
            return Err(format_http_error(
                "POST",
                &resolved.display_url,
                status,
                location.as_deref(),
                &brief,
            ));
        }
    }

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
    fetch_models_from_endpoint_with_fallback(http, None, protocol, raw_endpoint, api_key).await
}

pub async fn fetch_models_from_endpoint_with_fallback(
    http: &reqwest::Client,
    http_fallback: Option<&reqwest::Client>,
    protocol: WireProtocol,
    raw_endpoint: &str,
    api_key: Option<&str>,
) -> Result<FetchModelsResult, String> {
    let resolved = resolve_models_url(raw_endpoint, protocol)?;
    let trimmed_key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if !resolved.is_local_loopback && trimmed_key.is_none() {
        return Err("公网服务商尚未配置 API 密钥，请先填写 API Key 再拉取模型列表".into());
    }

    let resp = match send_models_get_once(http, &resolved.url, protocol, trimmed_key).await {
        Ok(r) => r,
        Err(err) => {
            if let Some(fb) = http_fallback.filter(|_| is_retryable_pre_response_error(&err)) {
                send_models_get_once(fb, &resolved.url, protocol, trimmed_key)
                    .await
                    .map_err(|e2| format_network_error("GET", &resolved.display_url, e2))?
            } else {
                return Err(format_network_error("GET", &resolved.display_url, err));
            }
        }
    };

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

    let (models, model_capabilities) = parse_model_list_payload_with_capabilities(&val);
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
        model_capabilities,
    })
}

fn extract_per_model_capability(item: &Value) -> Option<PerModelCapability> {
    let obj = item.as_object()?;

    let context_window = obj
        .get("context_length")
        .or_else(|| obj.get("max_context_length"))
        .or_else(|| obj.get("context_window"))
        .or_else(|| obj.get("max_input_tokens"))
        .or_else(|| obj.get("input_token_limit"))
        .or_else(|| item.pointer("/top_provider/context_length"))
        .or_else(|| item.pointer("/limits/max_context_tokens"))
        .and_then(Value::as_u64)
        .filter(|&n| n >= 4_096 && n <= u64::from(u32::MAX))
        .map(|n| n as u32);

    let mut reasoning_efforts: Option<Vec<ReasoningEffort>> = None;
    if let Some(arr) = obj
        .get("supported_reasoning_efforts")
        .or_else(|| obj.get("reasoning_efforts"))
        .or_else(|| item.pointer("/capabilities/reasoning_efforts"))
        .and_then(Value::as_array)
    {
        let mut parsed = vec![ReasoningEffort::Auto];
        for entry in arr {
            if let Some(s) = entry.as_str() {
                let eff = ReasoningEffort::from_db(s);
                if eff != ReasoningEffort::Auto && !parsed.contains(&eff) {
                    parsed.push(eff);
                }
            }
        }
        if parsed.len() > 1 {
            reasoning_efforts = Some(parsed);
        }
    }

    let mut supports_reasoning = obj
        .get("supports_reasoning")
        .or_else(|| obj.get("reasoning"))
        .or_else(|| obj.get("thinking"))
        .or_else(|| item.pointer("/capabilities/reasoning"))
        .or_else(|| item.pointer("/capabilities/thinking"))
        .and_then(Value::as_bool);

    if supports_reasoning.is_none() {
        if let Some(params) = obj.get("supported_parameters").and_then(Value::as_array) {
            let has_reasoning_param = params.iter().any(|p| {
                p.as_str().is_some_and(|s| {
                    matches!(
                        s,
                        "reasoning" | "reasoning_effort" | "include_reasoning" | "thinking"
                    )
                })
            });
            if has_reasoning_param {
                supports_reasoning = Some(true);
            }
        }
    }
    if reasoning_efforts.is_some() {
        supports_reasoning = Some(true);
    }

    let mut supports_vision = obj
        .get("supports_vision")
        .or_else(|| obj.get("vision"))
        .or_else(|| item.pointer("/capabilities/vision"))
        .and_then(Value::as_bool);

    if supports_vision.is_none() {
        if let Some(modalities) = item
            .pointer("/architecture/input_modalities")
            .or_else(|| obj.get("input_modalities"))
            .and_then(Value::as_array)
        {
            supports_vision = Some(modalities.iter().any(|m| {
                m.as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case("image") || s.eq_ignore_ascii_case("vision"))
            }));
        }
    }

    let supports_tools = obj
        .get("supports_tools")
        .or_else(|| item.pointer("/capabilities/tools"))
        .or_else(|| item.pointer("/capabilities/function_calling"))
        .and_then(Value::as_bool);

    if context_window.is_none()
        && supports_reasoning.is_none()
        && reasoning_efforts.is_none()
        && supports_vision.is_none()
        && supports_tools.is_none()
    {
        None
    } else {
        Some(PerModelCapability {
            context_window,
            supports_reasoning,
            reasoning_efforts,
            supports_vision,
            supports_tools,
        })
    }
}

pub fn parse_model_list_payload(val: &Value) -> Vec<ModelOption> {
    parse_model_list_payload_with_capabilities(val).0
}

pub fn parse_model_list_payload_with_capabilities(
    val: &Value,
) -> (Vec<ModelOption>, BTreeMap<String, PerModelCapability>) {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut caps_map = BTreeMap::new();

    let mut push_entry = |id_raw: &str, label_raw: Option<&str>, item_opt: Option<&Value>| {
        let id = id_raw.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            return;
        }
        let label = label_raw
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        if let Some(cap) = item_opt.and_then(extract_per_model_capability) {
            caps_map.insert(id.to_string(), cap);
        }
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
                push_entry(id, label, Some(item));
            } else if let Some(id) = item.as_str() {
                push_entry(id, None, None);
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
                push_entry(id, label, Some(item));
            } else if let Some(id) = item.as_str() {
                push_entry(id, None, None);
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
                push_entry(id, label, Some(item));
            } else if let Some(id) = item.as_str() {
                push_entry(id, None, None);
            }
        }
    }

    out.sort_by(|a, b| a.id.cmp(&b.id));
    (out, caps_map)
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

fn parse_non_streaming_json_response<FText, FReason>(
    protocol: WireProtocol,
    raw_bytes: &[u8],
    on_text_delta: &mut FText,
    on_reasoning_delta: &mut FReason,
) -> Option<Result<ProviderStreamResult, String>>
where
    FText: FnMut(&str),
    FReason: FnMut(&str),
{
    let text = std::str::from_utf8(raw_bytes).ok()?;
    let trimmed = text.strip_prefix('\u{FEFF}').unwrap_or(text).trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let val: Value = serde_json::from_str(trimmed).ok()?;
    if let Some(err_msg) = extract_json_error_detail(&val) {
        return Some(Err(err_msg));
    }

    let mut full_text = String::new();
    let mut reasoning_text = String::new();
    let mut tool_calls = Vec::new();
    let mut continuation = ContinuationData::default();

    match protocol {
        WireProtocol::OpenAiResponses => {
            if let Some(id) = val.get("id").and_then(Value::as_str) {
                continuation.response_id = Some(id.to_string());
            }
            let output_arr = val.get("output").and_then(Value::as_array)?;
            for item in output_arr {
                match item.get("type").and_then(Value::as_str) {
                    Some("message") => {
                        if let Some(content) = item.get("content").and_then(Value::as_array) {
                            for part in content {
                                if let Some(txt) = part.get("text").and_then(Value::as_str) {
                                    if !txt.is_empty() {
                                        full_text.push_str(txt);
                                        on_text_delta(txt);
                                    }
                                }
                            }
                        }
                    }
                    Some("reasoning") => {
                        continuation.reasoning_items.push(item.clone());
                        let summary = extract_responses_reasoning_summary(item);
                        if !summary.is_empty() {
                            if !reasoning_text.is_empty() {
                                reasoning_text.push('\n');
                            }
                            reasoning_text.push_str(&summary);
                            on_reasoning_delta(&summary);
                        }
                    }
                    Some("function_call") => {
                        let call_id = item
                            .get("call_id")
                            .or_else(|| item.get("id"))
                            .and_then(Value::as_str)
                            .unwrap_or("call_0")
                            .to_string();
                        let name = item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let raw_args = item.get("arguments").and_then(Value::as_str).unwrap_or("{}");
                        match parse_tool_json(raw_args) {
                            Ok(args) if !name.trim().is_empty() => {
                                tool_calls.push(CompletedToolCall {
                                    call_id,
                                    name,
                                    arguments: args,
                                });
                            }
                            Err(reason) => {
                                return Some(Ok(ProviderStreamResult {
                                    full_text,
                                    reasoning_text,
                                    tool_calls: Vec::new(),
                                    continuation: ContinuationData::default(),
                                    termination: StreamTermination::Interrupted(reason),
                                }));
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
            if let Some(st) = val.get("status").and_then(Value::as_str) {
                if st != "completed" {
                    return Some(Ok(ProviderStreamResult {
                        full_text,
                        reasoning_text,
                        tool_calls: Vec::new(),
                        continuation: ContinuationData::default(),
                        termination: StreamTermination::Interrupted(format!(
                            "OpenAI Responses 非流式响应状态为 {st}"
                        )),
                    }));
                }
            }
        }
        WireProtocol::OpenAiChatCompletions => {
            let choice = val
                .get("choices")
                .and_then(Value::as_array)
                .and_then(|a| a.first())?;
            let msg = choice.get("message")?;
            if let Some(rc) = msg
                .get("reasoning_content")
                .or_else(|| msg.get("reasoning"))
                .and_then(Value::as_str)
            {
                if !rc.is_empty() {
                    reasoning_text.push_str(rc);
                    continuation.reasoning_content = Some(rc.to_string());
                    on_reasoning_delta(rc);
                }
            }
            if let Some(txt) = msg.get("content").and_then(Value::as_str) {
                if !txt.is_empty() {
                    full_text.push_str(txt);
                    on_text_delta(txt);
                }
            }
            if let Some(tcs) = msg.get("tool_calls").and_then(Value::as_array) {
                for (idx, tc) in tcs.iter().enumerate() {
                    let call_id = tc
                        .get("id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("call_{idx}"));
                    let fn_obj = tc.get("function");
                    let name = fn_obj
                        .and_then(|f| f.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let raw_args = fn_obj
                        .and_then(|f| f.get("arguments"))
                        .and_then(Value::as_str)
                        .unwrap_or("{}");
                    match parse_tool_json(raw_args) {
                        Ok(args) if !name.trim().is_empty() => {
                            tool_calls.push(CompletedToolCall {
                                call_id,
                                name,
                                arguments: args,
                            });
                        }
                        Err(reason) => {
                            return Some(Ok(ProviderStreamResult {
                                full_text,
                                reasoning_text,
                                tool_calls: Vec::new(),
                                continuation: ContinuationData::default(),
                                termination: StreamTermination::Interrupted(reason),
                            }));
                        }
                        _ => {}
                    }
                }
            }
        }
        WireProtocol::AnthropicMessages => {
            if let Some(id) = val.get("id").and_then(Value::as_str) {
                continuation.response_id = Some(id.to_string());
            }
            let content = val.get("content").and_then(Value::as_array)?;
            for block in content {
                match block.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(txt) = block.get("text").and_then(Value::as_str) {
                            if !txt.is_empty() {
                                full_text.push_str(txt);
                                on_text_delta(txt);
                            }
                        }
                    }
                    Some("thinking") => {
                        let th = block
                            .get("thinking")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let sig = block
                            .get("signature")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        if !th.is_empty() {
                            reasoning_text.push_str(&th);
                            on_reasoning_delta(&th);
                            continuation
                                .anthropic_thinking
                                .push(AnthropicThinkingBlock {
                                    thinking: th,
                                    signature: sig,
                                });
                        }
                    }
                    Some("tool_use") => {
                        let call_id = block
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("toolu_0")
                            .to_string();
                        let name = block
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let input_val = block.get("input").cloned().unwrap_or_else(|| json!({}));
                        if !name.trim().is_empty() && input_val.is_object() {
                            tool_calls.push(CompletedToolCall {
                                call_id,
                                name,
                                arguments: input_val,
                            });
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    Some(Ok(ProviderStreamResult {
        full_text,
        reasoning_text,
        tool_calls,
        continuation,
        termination: StreamTermination::Completed,
    }))
}

pub async fn stream_provider_response_with_reasoning<FText, FReason>(
    http: &reqwest::Client,
    provider: &ProviderProfile,
    api_key: Option<&str>,
    request_body: &Value,
    cancel_rx: &mut watch::Receiver<bool>,
    on_text_delta: FText,
    on_reasoning_delta: FReason,
) -> Result<ProviderStreamResult, String>
where
    FText: FnMut(&str),
    FReason: FnMut(&str),
{
    stream_provider_response_with_reasoning_and_fallback(
        http,
        None,
        provider,
        api_key,
        request_body,
        cancel_rx,
        on_text_delta,
        on_reasoning_delta,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn stream_provider_response_with_reasoning_and_fallback<FText, FReason>(
    http: &reqwest::Client,
    http_fallback: Option<&reqwest::Client>,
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

    let mut active_client = http;
    let first_send = tokio::select! {
        _ = wait_cancelled(cancel_rx) => {
            return Ok(ProviderStreamResult {
                full_text: String::new(),
                reasoning_text: String::new(),
                tool_calls: Vec::new(),
                continuation: ContinuationData::default(),
                termination: StreamTermination::Cancelled,
            });
        }
        res = send_json_post_once(active_client, &resolved.url, provider.protocol, trimmed_key, request_body, None) => res?,
    };

    let mut response = match first_send {
        Ok(r) => r,
        Err(err) => {
            if let Some(fb) = http_fallback.filter(|_| is_retryable_pre_response_error(&err)) {
                active_client = fb;
                let retry_send = tokio::select! {
                    _ = wait_cancelled(cancel_rx) => {
                        return Ok(ProviderStreamResult {
                            full_text: String::new(),
                            reasoning_text: String::new(),
                            tool_calls: Vec::new(),
                            continuation: ContinuationData::default(),
                            termination: StreamTermination::Cancelled,
                        });
                    }
                    res = send_json_post_once(active_client, &resolved.url, provider.protocol, trimmed_key, request_body, None) => res?,
                };
                retry_send.map_err(|e2| format_network_error("POST", &resolved.display_url, e2))?
            } else {
                return Err(format_network_error("POST", &resolved.display_url, err));
            }
        }
    };

    let mut status = response.status();
    if matches!(status.as_u16(), 400 | 422) {
        let location = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        let brief = read_bounded_error_body(response, 320).await;
        if let Some(stripped_body) =
            strip_rejected_optional_fields(provider.protocol, request_body, &brief)
        {
            let retry_res = tokio::select! {
                _ = wait_cancelled(cancel_rx) => {
                    return Ok(ProviderStreamResult {
                        full_text: String::new(),
                        reasoning_text: String::new(),
                        tool_calls: Vec::new(),
                        continuation: ContinuationData::default(),
                        termination: StreamTermination::Cancelled,
                    });
                }
                res = send_json_post_once(active_client, &resolved.url, provider.protocol, trimmed_key, &stripped_body, None) => res?,
            };
            response =
                retry_res.map_err(|e| format_network_error("POST", &resolved.display_url, e))?;
            status = response.status();
        } else {
            return Err(format_http_error(
                "POST",
                &resolved.display_url,
                status,
                location.as_deref(),
                &brief,
            ));
        }
    }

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

    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if content_type.contains("application/json") && !content_type.contains("event-stream") {
        let raw_json_bytes = read_bounded_body_bytes(response, 8 * 1024 * 1024, true).await?;
        return match parse_non_streaming_json_response(
            provider.protocol,
            &raw_json_bytes,
            &mut on_text_delta,
            &mut on_reasoning_delta,
        ) {
            Some(parsed) => parsed,
            None => Err(format!(
                "POST {} 返回了无法解析的 JSON 响应结构",
                resolved.display_url
            )),
        };
    }

    let mut sse = SseParser::new();
    let mut state = ProtocolStreamState::new(provider.protocol);
    let mut raw_fallback_buf: Vec<u8> = Vec::new();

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
                if !state.saw_clean_end && state.full_text.is_empty() && raw_fallback_buf.len() < 256 * 1024 {
                    let take = chunk.len().min(256 * 1024 - raw_fallback_buf.len());
                    raw_fallback_buf.extend_from_slice(&chunk[..take]);
                }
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

    if !state.saw_clean_end && state.full_text.is_empty() && !raw_fallback_buf.is_empty() {
        if let Some(parsed) = parse_non_streaming_json_response(
            provider.protocol,
            &raw_fallback_buf,
            &mut on_text_delta,
            &mut on_reasoning_delta,
        ) {
            return parsed;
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

    #[test]
    fn parse_model_list_extracts_per_model_capabilities_and_non_streaming_json_parses() {
        let rich_models = json!({
            "data": [
                {
                    "id": "openai/gpt-6.2-sol",
                    "name": "GPT-6.2 Sol",
                    "context_length": 400000,
                    "supported_reasoning_efforts": ["low", "medium", "high", "xhigh"],
                    "architecture": { "input_modalities": ["text", "image"] }
                },
                {
                    "id": "deepseek/deepseek-chat",
                    "context_length": 128000,
                    "supports_reasoning": false
                }
            ]
        });
        let (models, caps) = parse_model_list_payload_with_capabilities(&rich_models);
        assert_eq!(models.len(), 2);
        let g6 = caps.get("openai/gpt-6.2-sol").unwrap();
        assert_eq!(g6.context_window, Some(400_000));
        assert_eq!(g6.supports_reasoning, Some(true));
        assert_eq!(g6.supports_vision, Some(true));
        assert!(g6
            .reasoning_efforts
            .as_ref()
            .unwrap()
            .contains(&ReasoningEffort::Xhigh));

        let non_sse_resp = br#"{"id":"resp_1","status":"completed","output":[{"type":"reasoning","summary":[{"text":"step 1"}]},{"type":"message","content":[{"type":"output_text","text":"hello non-stream"}]}]}"#;
        let mut text_out = String::new();
        let mut reason_out = String::new();
        let parsed = parse_non_streaming_json_response(
            WireProtocol::OpenAiResponses,
            non_sse_resp,
            &mut |d| text_out.push_str(d),
            &mut |r| reason_out.push_str(r),
        )
        .unwrap()
        .unwrap();
        assert_eq!(parsed.termination, StreamTermination::Completed);
        assert_eq!(parsed.full_text, "hello non-stream");
        assert_eq!(parsed.reasoning_text, "step 1");
        assert_eq!(text_out, "hello non-stream");
        assert_eq!(reason_out, "step 1");

        let req_body = json!({
            "model": "gpt-5.4",
            "stream": true,
            "store": false,
            "reasoning": { "effort": "high", "summary": "auto" },
            "include": ["reasoning.encrypted_content"],
            "input": []
        });
        let stripped = strip_rejected_optional_fields(
            WireProtocol::OpenAiResponses,
            &req_body,
            "Unsupported parameter: 'include' is not supported by this relay",
        )
        .unwrap();
        assert!(stripped.get("include").is_none());
        assert!(stripped.get("reasoning").is_some());
    }
}
