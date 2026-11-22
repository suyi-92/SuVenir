use super::profile::{ valid_model, ProxyMode };
use reqwest::{header, Client, RequestBuilder, Response, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, future::Future, time::Duration};
use tokio::time::{timeout_at, Instant};

const MAX_JSON_BYTES: usize = 256 * 1024;
const MAX_MODELS_BYTES: usize = 2 * 1024 * 1024;
const MAX_EMBEDDINGS_BYTES: usize = 8 * 1024 * 1024;
const MAX_MODELS: usize = 1024;
const MIN_EMBED_DIMS: usize = 8;
const MAX_EMBED_DIMS: usize = 4096;
const MIN_KEY_SUBSTRING_BYTES: usize = 12;
const MAX_STREAM_BYTES: usize = 2 * 1024 * 1024;
const MAX_EVENT_BYTES: usize = 64 * 1024;
const MAX_ANSWER_BYTES: usize = 64 * 1024;
const MAX_RAW_TOOL_CALLS: usize = 8;
const MAX_TOOL_ID_BYTES: usize = 128;
const MAX_TOOL_NAME_BYTES: usize = 128;
const MAX_TOOL_ARG_BYTES: usize = 8 * 1024;
const CHANNEL_TEXT_BYTES: usize = 1024;
const LOCAL_SOCKS5_PROXY: &str = "socks5h://127.0.0.1:7890";
const INVALID_FORMAT: &str = "助手服务返回的格式不兼容。";
const RESPONSE_TOO_LARGE: &str = "助手回复超过大小上限。";
const MODELS_TOO_LARGE: &str = "助手模型列表超过大小上限，请手动填写模型名称。";
const UNSUPPORTED_MODELS: &str = "助手服务未提供可用的模型列表，请手动填写模型名称。";
const EMBEDDINGS_TOO_LARGE: &str = "向量服务响应超过大小上限。";
const INVALID_EMBEDDINGS: &str = "向量服务返回的格式不兼容，请确认所选模型为 Embedding 向量模型。";

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct ChatOutcome {
    pub(super) truncated: bool,
    pub(super) tool_calls: Vec<RawToolCall>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct RawToolCall {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) arguments: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ToolCallPreview {
    pub(super) index: usize,
    pub(super) id: Option<String>,
    pub(super) name: String,
}

pub(super) struct OpenFailure {
    pub(super) message: String,
    pub(super) status: Option<StatusCode>,
}

#[derive(Clone, Copy)]
pub(super) struct Limits {
    pub(super) first: Duration,
    pub(super) idle: Duration,
    pub(super) total: Duration,
}

pub(super) const CHAT_LIMITS: Limits = Limits {
    first: Duration::from_secs(30),
    idle: Duration::from_secs(30),
    total: Duration::from_secs(120),
};

pub(super) const TEST_LIMITS: Limits = Limits {
    first: Duration::from_secs(15),
    idle: Duration::from_secs(15),
    total: Duration::from_secs(30),
};

pub(super) const EMBED_QUERY_LIMITS: Limits = Limits {
    first: Duration::from_secs(8),
    idle: Duration::from_secs(8),
    total: Duration::from_secs(12),
};

pub(super) const EMBED_INDEX_LIMITS: Limits = Limits {
    first: Duration::from_secs(25),
    idle: Duration::from_secs(25),
    total: Duration::from_secs(60),
};

struct Deadlines {
    first: Instant,
    total: Instant,
    idle: Duration,
}

impl Deadlines {
    fn new(limits: Limits) -> Self {
        let start = Instant::now();
        Self {
            first: start + limits.first,
            total: start + limits.total,
            idle: limits.idle,
        }
    }

    async fn wait<T>(&self, first: bool, future: impl Future<Output = T>) -> Result<T, String> {
        let (deadline, message) = if first {
            (self.first, "等待助手首包超时。")
        } else {
            (Instant::now() + self.idle, "等待助手后续回复超时。")
        };
        let (deadline, message) = if self.total <= deadline {
            (self.total, "助手请求超过总时限。")
        } else {
            (deadline, message)
        };
        if Instant::now() >= deadline {
            return Err(message.into());
        }
        timeout_at(deadline, future)
            .await
            .map_err(|_| message.into())
    }
}

const POOL_MAX_IDLE_PER_HOST: usize = 4;
const POOL_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

pub(super) fn client(https_only: bool, proxy_mode: ProxyMode) -> Result<Client, String> {
    client_with_proxy(https_only, proxy_mode, LOCAL_SOCKS5_PROXY)
}

pub(super) fn pooled_client(https_only: bool, proxy_mode: ProxyMode) -> Result<Client, String> {
    client_with_proxy_and_pool(https_only, proxy_mode, LOCAL_SOCKS5_PROXY, true)
}

pub(super) fn client_with_proxy(
    https_only: bool,
    proxy_mode: ProxyMode,
    local_proxy_url: &str,
) -> Result<Client, String> {
    client_with_proxy_and_pool(https_only, proxy_mode, local_proxy_url, false)
}

pub(super) fn client_with_proxy_and_pool(
    https_only: bool,
    proxy_mode: ProxyMode,
    local_proxy_url: &str,
    pooled: bool,
) -> Result<Client, String> {
    let mut builder = Client::builder()
        .https_only(https_only)
        .user_agent(concat!("SuTerm/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .connect_timeout(Duration::from_secs(12));
    builder = if pooled {
        builder
            .pool_max_idle_per_host(POOL_MAX_IDLE_PER_HOST)
            .pool_idle_timeout(POOL_IDLE_TIMEOUT)
    } else {
        builder.pool_max_idle_per_host(0)
    };
    builder = match proxy_mode {
        ProxyMode::System => builder,
        ProxyMode::Direct => builder.no_proxy(),
        ProxyMode::Local => builder.no_proxy().proxy(
            reqwest::Proxy::all(local_proxy_url).map_err(|_| "助手本地代理初始化失败。")?,
        ),
    };
    builder.build().map_err(|_| "助手连接初始化失败。".into())
}

fn status_error(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            "助手服务拒绝访问，请核对 API 密钥和权限。".into()
        }
        StatusCode::TOO_MANY_REQUESTS => "助手服务限制了本次请求，请稍后再试。".into(),
        StatusCode::BAD_REQUEST
        | StatusCode::UNSUPPORTED_MEDIA_TYPE
        | StatusCode::UNPROCESSABLE_ENTITY => format!(
            "助手服务返回 HTTP {}。请核对网址、模型名称，或确认当前模型是否支持图片与工具。",
            status.as_u16()
        ),
        status if status.is_redirection() => "助手服务返回重定向，请填写最终 HTTPS 网址。".into(),
        status => format!(
            "助手服务返回 HTTP {}。请核对网址、模型和服务格式。",
            status.as_u16()
        ),
    }
}

pub(super) fn scrub(mut message: String, api_key: Option<&str>) -> String {
    if let Some(key) = api_key
        .map(str::trim)
        .filter(|k| k.len() >= MIN_KEY_SUBSTRING_BYTES)
    {
        if message.contains(key) {
            message = message.replace(key, "[REDACTED]");
        }
    }
    message
}

fn embeddings_status_error(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            "向量服务拒绝访问，请核对 API 密钥和权限。".into()
        }
        StatusCode::TOO_MANY_REQUESTS => "向量服务限制了本次请求，请稍后再试。".into(),
        StatusCode::BAD_REQUEST
        | StatusCode::NOT_FOUND
        | StatusCode::UNPROCESSABLE_ENTITY => format!(
            "向量服务返回 HTTP {}。请核对服务是否支持 /embeddings 接口及 Embedding 模型名称。",
            status.as_u16()
        ),
        status if status.is_redirection() => "向量服务返回重定向，请填写最终 HTTPS 网址。".into(),
        status => format!(
            "向量服务返回 HTTP {}。请稍后重试或核对 Embedding 模型服务。",
            status.as_u16()
        ),
    }
}

pub(super) struct Transport {
    response: Response,
    deadlines: Deadlines,
    received: usize,
    max_bytes: usize,
    size_error: &'static str,
    is_sse: bool,
}

impl Transport {
    pub(super) async fn open(
        client: &Client,
        endpoint: Url,
        api_key: Option<&str>,
        body: Vec<u8>,
        stream: bool,
        limits: Limits,
    ) -> Result<Self, String> {
        Self::open_checked(client, endpoint, api_key, body, stream, limits)
            .await
            .map_err(|failure| failure.message)
    }

    pub(super) async fn open_checked(
        client: &Client,
        endpoint: Url,
        api_key: Option<&str>,
        body: Vec<u8>,
        stream: bool,
        limits: Limits,
    ) -> Result<Self, OpenFailure> {
        let accept = if stream {
            "text/event-stream, application/json"
        } else {
            "application/json"
        };
        let request = client
            .post(endpoint)
            .header(header::ACCEPT, accept)
            .header(header::CONTENT_TYPE, "application/json")
            .body(body);
        let (response, deadlines) = Self::send(request, api_key, limits)
            .await
            .map_err(|message| OpenFailure {
                message,
                status: None,
            })?;
        let status = response.status();
        if status != StatusCode::OK {
            return Err(OpenFailure {
                message: status_error(status),
                status: Some(status),
            });
        }
        let is_sse = stream
            && response
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.split(';').next())
                .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream"));
        let max_bytes = if is_sse {
            MAX_STREAM_BYTES
        } else {
            MAX_JSON_BYTES
        };
        Self::bounded(response, deadlines, max_bytes, RESPONSE_TOO_LARGE, is_sse).map_err(
            |message| OpenFailure {
                message,
                status: None,
            },
        )
    }

    pub(super) async fn list_models(
        client: &Client,
        endpoint: Url,
        api_key: Option<&str>,
        limits: Limits,
    ) -> Result<Vec<String>, String> {
        let request = client
            .get(endpoint)
            .header(header::ACCEPT, "application/json");
        let (response, deadlines) = Self::send(request, api_key, limits).await?;
        let status = response.status();
        if status != StatusCode::OK {
            return Err(match status {
                StatusCode::UNAUTHORIZED
                | StatusCode::FORBIDDEN
                | StatusCode::TOO_MANY_REQUESTS => status_error(status),
                StatusCode::NOT_IMPLEMENTED => UNSUPPORTED_MODELS.into(),
                status if status.is_redirection() => {
                    "助手模型列表返回重定向，请核对 HTTPS 网址或手动填写模型名称。".into()
                }
                status if status.is_server_error() => format!(
                    "助手服务返回 HTTP {}。请稍后重试或手动填写模型名称。",
                    status.as_u16()
                ),
                _ => UNSUPPORTED_MODELS.into(),
            });
        }
        let body = Self::bounded(
            response,
            deadlines,
            MAX_MODELS_BYTES,
            MODELS_TOO_LARGE,
            false,
        )?
        .read_body()
        .await?;
        model_ids(&body, api_key)
    }

    pub(super) async fn embeddings(
        client: &Client,
        endpoint: Url,
        api_key: Option<&str>,
        model: &str,
        inputs: &[String],
        limits: Limits,
    ) -> Result<Vec<Vec<f32>>, String> {
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let payload = serde_json::to_vec(&EmbeddingsRequest {
            model,
            input: inputs,
        })
        .map_err(|_| "无法编码向量请求。".to_string())?;
        let request = client
            .post(endpoint)
            .header(header::ACCEPT, "application/json")
            .header(header::CONTENT_TYPE, "application/json")
            .body(payload);
        let (response, deadlines) = Self::send(request, api_key, limits)
            .await
            .map_err(|err| scrub(err, api_key))?;
        let status = response.status();
        if status != StatusCode::OK {
            return Err(scrub(embeddings_status_error(status), api_key));
        }
        let body = Self::bounded(
            response,
            deadlines,
            MAX_EMBEDDINGS_BYTES,
            EMBEDDINGS_TOO_LARGE,
            false,
        )
        .map_err(|err| scrub(err, api_key))?
        .read_body()
        .await
        .map_err(|err| scrub(err, api_key))?;
        parse_embeddings_body(&body, inputs.len(), api_key)
    }

    async fn send(
        mut request: RequestBuilder,
        api_key: Option<&str>,
        limits: Limits,
    ) -> Result<(Response, Deadlines), String> {
        let deadlines = Deadlines::new(limits);
        if let Some(key) = api_key {
            request = request.bearer_auth(key);
        }
        let response = deadlines
            .wait(true, request.send())
            .await?
            .map_err(|error| {
                if error.is_timeout() {
                    "连接助手服务超时，请核对网络或在 AI 设置中调整代理（如系统代理 / 本地 7890）。"
                } else if error.is_connect() {
                    "无法连接助手服务，请核对网址或在 AI 设置中调整代理（如系统代理 / 本地 7890）。"
                } else {
                    "未收到助手服务回复，请核对 HTTPS 连接或在 AI 设置中调整代理。"
                }
            })?;
        Ok((response, deadlines))
    }

    fn bounded(
        response: Response,
        deadlines: Deadlines,
        max_bytes: usize,
        size_error: &'static str,
        is_sse: bool,
    ) -> Result<Self, String> {
        if response
            .content_length()
            .is_some_and(|length| length > max_bytes as u64)
        {
            return Err(size_error.into());
        }
        Ok(Self {
            response,
            deadlines,
            received: 0,
            max_bytes,
            size_error,
            is_sse,
        })
    }

    async fn next(&mut self) -> Result<Option<bytes::Bytes>, String> {
        let chunk = self
            .deadlines
            .wait(self.received == 0, self.response.chunk())
            .await?
            .map_err(|_| "助手回复读取未完成。")?;
        if let Some(chunk) = &chunk {
            if chunk.len() > self.max_bytes - self.received {
                return Err(self.size_error.into());
            }
            self.received += chunk.len();
        }
        Ok(chunk)
    }

    async fn read_body(mut self) -> Result<Vec<u8>, String> {
        let mut body = Vec::new();
        while let Some(chunk) = self.next().await? {
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }

    async fn read_json(self) -> Result<Completion, String> {
        serde_json::from_slice(&self.read_body().await?).map_err(|_| INVALID_FORMAT.into())
    }

    pub(super) async fn check(self) -> Result<(), String> {
        self.read_json().await?.first_choice().map(|_| ())
    }

    #[cfg(test)]
    pub(super) async fn chat(
        self,
        emit: impl FnMut(String) -> Result<(), String>,
    ) -> Result<bool, String> {
        self.chat_with_tools(false, emit, |_| Ok(()))
            .await
            .map(|outcome| outcome.truncated)
    }

    pub(super) async fn chat_with_tools(
        mut self,
        allow_tools: bool,
        mut emit: impl FnMut(String) -> Result<(), String>,
        mut emit_tool_delta: impl FnMut(ToolCallPreview) -> Result<(), String>,
    ) -> Result<ChatOutcome, String> {
        let mut answer = Answer::default();
        let mut write = |text: &str| answer.push(text, &mut emit);
        let outcome = if self.is_sse {
            let mut events = EventStream::with_tools(allow_tools);
            let mut completed = false;
            while let Some(chunk) = self.next().await? {
                if events.feed(&chunk, &mut write, &mut emit_tool_delta)? {
                    completed = true;
                    break;
                }
            }
            if !completed && !events.finished_at_eof() {
                return Err("助手回复在结束前中断。".into());
            }
            ChatOutcome {
                truncated: events.truncated(),
                tool_calls: events.take_tool_calls(),
            }
        } else {
            let choice = self.read_json().await?.first_choice()?;
            if let Some(text) = choice.message.content {
                write(&text)?;
            }
            let tool_calls = if allow_tools {
                extract_json_tool_calls(choice.message.tool_calls.unwrap_or_default())?
            } else {
                Vec::new()
            };
            ChatOutcome {
                truncated: choice.finish_reason.as_deref() == Some("length"),
                tool_calls,
            }
        };
        answer.finish(!outcome.tool_calls.is_empty())?;
        Ok(outcome)
    }
}

#[derive(Serialize)]
struct EmbeddingsRequest<'a> {
    model: &'a str,
    input: &'a [String],
}

#[derive(Deserialize)]
struct EmbeddingsResponse {
    data: Vec<EmbeddingDataItem>,
}

#[derive(Deserialize)]
struct EmbeddingDataItem {
    index: usize,
    embedding: Vec<f32>,
}

fn parse_embeddings_body(
    body: &[u8],
    expected_count: usize,
    api_key: Option<&str>,
) -> Result<Vec<Vec<f32>>, String> {
    let parsed: EmbeddingsResponse =
        serde_json::from_slice(body).map_err(|_| scrub(INVALID_EMBEDDINGS.into(), api_key))?;
    if parsed.data.len() != expected_count {
        return Err(scrub(
            "向量服务返回的条目数与请求不一致。".into(),
            api_key,
        ));
    }
    let mut ordered: Vec<Option<Vec<f32>>> = vec![None; expected_count];
    let mut batch_dims: Option<usize> = None;
    for item in parsed.data {
        if item.index >= expected_count || ordered[item.index].is_some() {
            return Err(scrub(
                "向量服务返回的索引顺序无效或存在重复。".into(),
                api_key,
            ));
        }
        let dims = item.embedding.len();
        if !(MIN_EMBED_DIMS..=MAX_EMBED_DIMS).contains(&dims) {
            return Err(scrub(
                format!("Embedding 向量维度（{dims}）超出受支持范围（{MIN_EMBED_DIMS}–{MAX_EMBED_DIMS}）。"),
                api_key,
            ));
        }
        if !item.embedding.iter().all(|v| v.is_finite()) {
            return Err(scrub(
                "向量服务返回的浮点数包含无效值（NaN 或 Infinity）。".into(),
                api_key,
            ));
        }
        match batch_dims {
            None => batch_dims = Some(dims),
            Some(expected_dims) if expected_dims != dims => {
                return Err(scrub(
                    "向量服务返回的同批次向量维度不一致。".into(),
                    api_key,
                ));
            }
            Some(_) => {}
        }
        ordered[item.index] = Some(item.embedding);
    }
    ordered
        .into_iter()
        .collect::<Option<Vec<Vec<f32>>>>()
        .ok_or_else(|| scrub(INVALID_EMBEDDINGS.into(), api_key))
}

fn model_ids(body: &[u8], api_key: Option<&str>) -> Result<Vec<String>, String> {
    let list: Value = serde_json::from_slice(body).map_err(|_| UNSUPPORTED_MODELS)?;
    let entries = list
        .get("data")
        .and_then(Value::as_array)
        .ok_or(UNSUPPORTED_MODELS)?;
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for entry in entries {
        let Some(id) = entry.get("id").and_then(Value::as_str) else {
            continue;
        };
        // Short placeholder keys can occur by coincidence within real model IDs.
        let echoes_key = api_key.is_some_and(|key| {
            id == key || (key.len() >= MIN_KEY_SUBSTRING_BYTES && id.contains(key))
        });
        if valid_model(id) && !echoes_key && seen.insert(id) {
            if ids.len() == MAX_MODELS {
                return Err("助手模型数量超过上限，请手动填写模型名称。".into());
            }
            ids.push(id.to_owned());
        }
    }
    if ids.is_empty() {
        return Err(UNSUPPORTED_MODELS.into());
    }
    Ok(ids)
}

#[derive(Deserialize)]
struct Completion {
    choices: Vec<Choice>,
}

impl Completion {
    fn first_choice(self) -> Result<Choice, String> {
        self.choices
            .into_iter()
            .next()
            .ok_or_else(|| INVALID_FORMAT.into())
    }
}

#[derive(Deserialize)]
struct Choice {
    message: Reply,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Reply {
    content: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<JsonToolCall>>,
}

#[derive(Deserialize)]
struct JsonToolCall {
    id: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    function: Option<JsonFunctionCall>,
}

#[derive(Deserialize)]
struct JsonFunctionCall {
    name: Option<String>,
    arguments: Option<Value>,
}

fn extract_json_tool_calls(calls: Vec<JsonToolCall>) -> Result<Vec<RawToolCall>, String> {
    let mut out = Vec::new();
    for (idx, call) in calls.into_iter().enumerate() {
        if call
            .kind
            .as_deref()
            .is_some_and(|kind| !kind.is_empty() && kind != "function")
        {
            continue;
        }
        let Some(function) = call.function else {
            continue;
        };
        let Some(name) = function.name.map(|name| name.trim().to_owned()) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        if name.len() > MAX_TOOL_NAME_BYTES {
            return Err(INVALID_FORMAT.into());
        }
        if out.len() == MAX_RAW_TOOL_CALLS {
            return Err("助手返回的工具调用数量超过上限。".into());
        }
        let id = call
            .id
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty())
            .unwrap_or_else(|| format!("call_{}", idx + 1));
        if id.len() > MAX_TOOL_ID_BYTES {
            return Err(INVALID_FORMAT.into());
        }
        let arguments = match function.arguments {
            None | Some(Value::Null) => "{}".to_owned(),
            Some(Value::String(raw)) => {
                if raw.trim().is_empty() {
                    "{}".to_owned()
                } else {
                    raw
                }
            }
            Some(other) => other.to_string(),
        };
        if arguments.len() > MAX_TOOL_ARG_BYTES {
            return Err("助手工具参数超过大小上限。".into());
        }
        out.push(RawToolCall {
            id,
            name,
            arguments,
        });
    }
    Ok(out)
}

#[derive(Deserialize)]
struct StreamEvent {
    #[serde(default)]
    choices: Option<Vec<StreamChoice>>,
    #[serde(default)]
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct StreamChoice {
    #[serde(default)]
    index: usize,
    delta: Option<StreamDelta>,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct StreamDelta {
    content: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<StreamToolCallDelta>>,
}

#[derive(Deserialize)]
struct StreamToolCallDelta {
    index: Option<usize>,
    id: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    function: Option<StreamFunctionDelta>,
}

#[derive(Deserialize)]
struct StreamFunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

#[derive(Default)]
struct ToolCallBuilder {
    id: String,
    name: String,
    arguments: String,
    announced_name_len: usize,
    ignored: bool,
}

#[derive(Default)]
struct EventStream {
    allow_tools: bool,
    line: Vec<u8>,
    data: String,
    skip_lf: bool,
    seen_line: bool,
    error_event: bool,
    finish_reason: Option<String>,
    tool_calls: Vec<ToolCallBuilder>,
}

impl EventStream {
    fn with_tools(allow_tools: bool) -> Self {
        Self {
            allow_tools,
            ..Self::default()
        }
    }

    fn record_tool_deltas(
        &mut self,
        deltas: Vec<StreamToolCallDelta>,
        emit_tool_delta: &mut impl FnMut(ToolCallPreview) -> Result<(), String>,
    ) -> Result<(), String> {
        for delta in deltas {
            let slot_index = if let Some(idx) = delta.index {
                if idx >= MAX_RAW_TOOL_CALLS {
                    return Err("助手返回的工具调用数量超过上限。".into());
                }
                while self.tool_calls.len() <= idx {
                    self.tool_calls.push(ToolCallBuilder::default());
                }
                idx
            } else if delta.id.as_deref().is_some_and(|id| !id.is_empty())
                && self.tool_calls.last().is_some_and(|last| {
                    !last.id.is_empty() && Some(last.id.as_str()) != delta.id.as_deref()
                })
            {
                if self.tool_calls.len() >= MAX_RAW_TOOL_CALLS {
                    return Err("助手返回的工具调用数量超过上限。".into());
                }
                self.tool_calls.push(ToolCallBuilder::default());
                self.tool_calls.len() - 1
            } else {
                if self.tool_calls.is_empty() {
                    self.tool_calls.push(ToolCallBuilder::default());
                }
                self.tool_calls.len() - 1
            };

            let slot = &mut self.tool_calls[slot_index];
            if delta
                .kind
                .as_deref()
                .is_some_and(|kind| !kind.is_empty() && kind != "function")
            {
                slot.ignored = true;
                continue;
            }
            if let Some(id) = delta.id {
                let id = id.trim();
                if !id.is_empty() {
                    if id.len() > MAX_TOOL_ID_BYTES {
                        return Err(INVALID_FORMAT.into());
                    }
                    if slot.id.is_empty() {
                        slot.id.push_str(id);
                    }
                }
            }
            if let Some(function) = delta.function {
                if let Some(name) = function.name {
                    if slot.name.len() + name.len() > MAX_TOOL_NAME_BYTES {
                        return Err(INVALID_FORMAT.into());
                    }
                    slot.name.push_str(&name);
                }
                if let Some(arguments) = function.arguments {
                    if slot.arguments.len() + arguments.len() > MAX_TOOL_ARG_BYTES {
                        return Err("助手工具参数超过大小上限。".into());
                    }
                    slot.arguments.push_str(&arguments);
                }
            }
            let trimmed_name = slot.name.trim();
            if !slot.ignored && !trimmed_name.is_empty() && slot.name.len() != slot.announced_name_len {
                slot.announced_name_len = slot.name.len();
                emit_tool_delta(ToolCallPreview {
                    index: slot_index,
                    id: (!slot.id.is_empty()).then(|| slot.id.clone()),
                    name: trimmed_name.to_owned(),
                })?;
            }
        }
        Ok(())
    }

    fn take_tool_calls(&mut self) -> Vec<RawToolCall> {
        std::mem::take(&mut self.tool_calls)
            .into_iter()
            .enumerate()
            .filter_map(|(idx, slot)| {
                if slot.ignored {
                    return None;
                }
                let name = slot.name.trim().to_owned();
                if name.is_empty() {
                    return None;
                }
                let id = if slot.id.trim().is_empty() {
                    format!("call_{}", idx + 1)
                } else {
                    slot.id.trim().to_owned()
                };
                let arguments = if slot.arguments.trim().is_empty() {
                    "{}".to_owned()
                } else {
                    slot.arguments
                };
                Some(RawToolCall {
                    id,
                    name,
                    arguments,
                })
            })
            .collect()
    }

    fn feed(
        &mut self,
        chunk: &[u8],
        emit: &mut impl FnMut(&str) -> Result<(), String>,
        emit_tool_delta: &mut impl FnMut(ToolCallPreview) -> Result<(), String>,
    ) -> Result<bool, String> {
        for &byte in chunk {
            if std::mem::take(&mut self.skip_lf) && byte == b'\n' {
                continue;
            }
            if matches!(byte, b'\r' | b'\n') {
                self.skip_lf = byte == b'\r';
                let done = self.finish_line(emit, emit_tool_delta)?;
                self.line.clear();
                if done {
                    return Ok(true);
                }
            } else {
                if self.line.len() == MAX_EVENT_BYTES {
                    return Err("助手流式消息超过大小上限。".into());
                }
                self.line.push(byte);
            }
        }
        Ok(false)
    }

    fn finish_line(
        &mut self,
        emit: &mut impl FnMut(&str) -> Result<(), String>,
        emit_tool_delta: &mut impl FnMut(ToolCallPreview) -> Result<(), String>,
    ) -> Result<bool, String> {
        let line = std::str::from_utf8(&self.line).map_err(|_| INVALID_FORMAT)?;
        let line = if std::mem::replace(&mut self.seen_line, true) {
            line
        } else {
            line.strip_prefix('\u{feff}').unwrap_or(line)
        };
        if line.is_empty() {
            return self.dispatch(emit, emit_tool_delta);
        }
        let (field, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "data" => {
                if self.data.len() + value.len() + 1 > MAX_EVENT_BYTES {
                    return Err("助手流式消息超过大小上限。".into());
                }
                self.data.push_str(value);
                self.data.push('\n');
            }
            "event" => self.error_event = value == "error",
            _ => (),
        }
        Ok(false)
    }

    fn dispatch(
        &mut self,
        emit: &mut impl FnMut(&str) -> Result<(), String>,
        emit_tool_delta: &mut impl FnMut(ToolCallPreview) -> Result<(), String>,
    ) -> Result<bool, String> {
        let error_event = std::mem::take(&mut self.error_event);
        let Some(data) = self.data.strip_suffix('\n') else {
            return Ok(false);
        };
        if error_event {
            return Err(INVALID_FORMAT.into());
        }
        if data.trim() == "[DONE]" {
            return Ok(true);
        }
        let event: StreamEvent = serde_json::from_str(data).map_err(|_| INVALID_FORMAT)?;
        self.data.clear();
        if event.error.as_ref().is_some_and(|value| !value.is_null()) {
            return Err(INVALID_FORMAT.into());
        }
        if let Some(choice) = event
            .choices
            .unwrap_or_default()
            .into_iter()
            .find(|choice| choice.index == 0)
        {
            if let Some(delta) = choice.delta {
                if let Some(text) = delta.content {
                    emit(&text)?;
                }
                if self.allow_tools {
                    if let Some(tool_calls) = delta.tool_calls {
                        self.record_tool_deltas(tool_calls, emit_tool_delta)?;
                    }
                }
            }
            if let Some(reason) = choice.finish_reason {
                self.finish_reason = Some(reason);
            }
        }
        Ok(false)
    }

    fn finished_at_eof(&self) -> bool {
        self.finish_reason.is_some() && self.line.is_empty() && self.data.is_empty()
    }

    fn truncated(&self) -> bool {
        self.finish_reason.as_deref() == Some("length")
    }
}

pub(super) fn text_control(character: char) -> bool {
    character.is_control() && !matches!(character, '\n' | '\r' | '\t')
}

#[derive(Default)]
struct Answer {
    bytes: usize,
    visible: bool,
}

impl Answer {
    fn push(
        &mut self,
        text: &str,
        emit: &mut impl FnMut(String) -> Result<(), String>,
    ) -> Result<(), String> {
        if text.len() > MAX_ANSWER_BYTES - self.bytes {
            return Err("助手回复超过文本上限。".into());
        }
        self.bytes += text.len();
        let mut text = text
            .chars()
            .filter(|c| !text_control(*c))
            .collect::<String>();
        self.visible |= !text.trim().is_empty();
        while text.len() > CHANNEL_TEXT_BYTES {
            let mut boundary = CHANNEL_TEXT_BYTES;
            while !text.is_char_boundary(boundary) {
                boundary -= 1;
            }
            let tail = text.split_off(boundary);
            emit(std::mem::replace(&mut text, tail))?;
        }
        if !text.is_empty() {
            emit(text)?;
        }
        Ok(())
    }

    fn finish(&self, has_tool_calls: bool) -> Result<(), String> {
        (self.visible || has_tool_calls)
            .then_some(())
            .ok_or_else(|| "助手服务没有返回可显示的文本。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_lists_require_data_objects_and_a_usable_id() {
        for body in [
            r#"{"models":[{"id":"provider/model"}]}"#,
            r#"[[{"id":"provider/model"}]]"#,
            r#"{"data":[["provider/model"],{"id":null},{"id":123},{"id":"two words"}]}"#,
            r#"{"data":[]}"#,
            "<html>unexpected service response</html>",
        ] {
            assert_eq!(
                model_ids(body.as_bytes(), None).unwrap_err(),
                UNSUPPORTED_MODELS
            );
        }
        assert_eq!(
            model_ids(
                br#"{"data":[{"id":"ollama/llama3.2"},{"id":"ollama"}]}"#,
                Some("ollama")
            )
            .unwrap(),
            ["ollama/llama3.2"]
        );
    }

    #[test]
    fn model_lists_cap_only_unique_usable_ids() {
        let mut data: Vec<_> = (0..MAX_MODELS)
            .map(|index| serde_json::json!({ "id": format!("model-{index}") }))
            .collect();
        data.push(data[0].clone());
        let list = serde_json::to_vec(&serde_json::json!({ "data": data })).unwrap();
        assert_eq!(model_ids(&list, None).unwrap().len(), MAX_MODELS);
        data.push(serde_json::json!({ "id": "one-too-many" }));
        let list = serde_json::to_vec(&serde_json::json!({ "data": data })).unwrap();
        assert!(model_ids(&list, None).unwrap_err().contains("数量超过上限"));
    }

    #[test]
    fn event_parser_handles_utf8_multiline_and_mixed_line_endings() {
        let reply = "\u{feff}: comment\r\nid: synthetic\rdata:{\"choices\":[{\"index\":0,\r\ndata: \"delta\":{\"content\":\"中文🙂\"}}]}\n\r\n\
            data:{\"choices\":[{\"index\":1,\"delta\":{\"content\":\"ignore\"}},{\"index\":0,\"delta\":{\"content\":\"末尾\"}}]}\n\n\
            data: [DONE]\r\n\r\n";
        let mut parser = EventStream::default();
        let mut answer = String::new();
        let mut emit = |text: &str| {
            answer.push_str(text);
            Ok(())
        };
        let mut done = false;
        for byte in reply.as_bytes() {
            done |= parser.feed(&[*byte], &mut emit, &mut |_| Ok(())).unwrap();
        }
        assert!(done);
        assert_eq!(answer, "中文🙂末尾");
    }

    #[test]
    fn event_parser_requires_completed_events_and_a_normal_end() {
        let mut emit = |_: &str| Ok(());
        let mut parser = EventStream::default();
        assert!(!parser
            .feed(
                b"data:{\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
                &mut emit,
                &mut |_| Ok(())
            )
            .unwrap());
        assert!(!parser.finished_at_eof());
        assert!(!parser
            .feed(
                b"data:{\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                &mut emit,
                &mut |_| Ok(())
            )
            .unwrap());
        assert!(parser.finished_at_eof());
        assert!(!parser.truncated());
        assert!(!parser.feed(b"data: [DO", &mut emit, &mut |_| Ok(())).unwrap());
        assert!(!parser.finished_at_eof());
    }

    #[test]
    fn event_parser_tracks_length_truncation() {
        let mut emit = |_: &str| Ok(());
        let mut parser = EventStream::default();
        assert!(!parser
            .feed(
                b"data:{\"choices\":[{\"delta\":{\"content\":\"part\"},\"finish_reason\":\"length\"}]}\n\n",
                &mut emit,
                &mut |_| Ok(())
            )
            .unwrap());
        assert!(parser.truncated());
        assert!(parser.feed(b"data: [DONE]\n\n", &mut emit, &mut |_| Ok(())).unwrap());
        assert!(parser.truncated());
    }

    #[test]
    fn event_parser_rejects_invalid_utf8_malformed_json_errors_and_large_events() {
        for invalid in [
            &b"data: \xff\n\n"[..],
            &b"data: {not JSON}\n\n"[..],
            &b"event:error\ndata:[DONE]\n\n"[..],
            &b"data: {\"choices\":[],\"error\":{\"message\":\"private\n\n"[..],
        ] {
            let error = EventStream::default()
                .feed(invalid, &mut |_| Ok(()), &mut |_| Ok(()))
                .unwrap_err();
            assert_eq!(error, INVALID_FORMAT);
        }
        assert!(EventStream::default()
            .feed(&vec![b'a'; MAX_EVENT_BYTES + 1], &mut |_| Ok(()), &mut |_| Ok(()))
            .is_err());
        assert!(EventStream::default()
            .feed(&b"data: {\r\n".repeat(MAX_EVENT_BYTES), &mut |_| Ok(()), &mut |_| Ok(()))
            .is_err());
    }

    #[test]
    fn answer_limit_and_chunk_boundaries_preserve_utf8() {
        let mut answer = Answer::default();
        let text = format!(
            "{}长{}",
            "a".repeat(CHANNEL_TEXT_BYTES - 1),
            "🙂".repeat(500)
        );
        let mut emitted = String::new();
        answer
            .push(&text, &mut |part| {
                assert!(part.len() <= CHANNEL_TEXT_BYTES);
                emitted.push_str(&part);
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted, text);
        assert!(answer.finish(false).is_ok());
        assert!(Answer::default().finish(false).is_err());
        assert!(Answer::default().finish(true).is_ok());
        assert!(answer
            .push(&"a".repeat(MAX_ANSWER_BYTES), &mut |_| Ok(()))
            .is_err());
    }
}
