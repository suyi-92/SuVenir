use super::profile::valid_model;
use reqwest::{header, Client, RequestBuilder, Response, StatusCode, Url};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, future::Future, time::Duration};
use tokio::time::{timeout_at, Instant};

const MAX_JSON_BYTES: usize = 128 * 1024;
const MAX_MODELS_BYTES: usize = 2 * 1024 * 1024;
const MAX_MODELS: usize = 1024;
const MIN_KEY_SUBSTRING_BYTES: usize = 12;
const MAX_STREAM_BYTES: usize = 512 * 1024;
const MAX_EVENT_BYTES: usize = 64 * 1024;
const MAX_ANSWER_BYTES: usize = 32 * 1024;
const CHANNEL_TEXT_BYTES: usize = 1024;
const INVALID_FORMAT: &str = "助手服务返回的格式不兼容。";
const RESPONSE_TOO_LARGE: &str = "助手回复超过大小上限。";
const MODELS_TOO_LARGE: &str = "助手模型列表超过大小上限，请手动填写模型名称。";
const UNSUPPORTED_MODELS: &str = "助手服务未提供可用的模型列表，请手动填写模型名称。";

#[derive(Clone, Copy)]
pub(super) struct Limits {
    pub(super) first: Duration,
    pub(super) idle: Duration,
    pub(super) total: Duration,
}

pub(super) const CHAT_LIMITS: Limits = Limits {
    first: Duration::from_secs(20),
    idle: Duration::from_secs(20),
    total: Duration::from_secs(120),
};

pub(super) const TEST_LIMITS: Limits = Limits {
    first: Duration::from_secs(15),
    idle: Duration::from_secs(15),
    total: Duration::from_secs(30),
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

pub(super) fn client(https_only: bool) -> Result<Client, String> {
    Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .connect_timeout(Duration::from_secs(5))
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|_| "助手连接初始化失败。".into())
}

fn status_error(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            "助手服务拒绝访问，请核对 API 密钥和权限。".into()
        }
        StatusCode::TOO_MANY_REQUESTS => "助手服务限制了本次请求，请稍后再试。".into(),
        status if status.is_redirection() => "助手服务返回重定向，请填写最终 HTTPS 网址。".into(),
        status => format!(
            "助手服务返回 HTTP {}。请核对网址、模型和服务格式。",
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
        let (response, deadlines) = Self::send(request, api_key, limits).await?;
        if response.status() != StatusCode::OK {
            return Err(status_error(response.status()));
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
        Self::bounded(response, deadlines, max_bytes, RESPONSE_TOO_LARGE, is_sse)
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
            .map_err(|_| "未收到助手服务回复，请核对 HTTPS 连接。")?;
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

    pub(super) async fn chat(
        mut self,
        mut emit: impl FnMut(String) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut answer = Answer::default();
        let mut write = |text: &str| answer.push(text, &mut emit);
        if self.is_sse {
            let mut events = EventStream::default();
            while let Some(chunk) = self.next().await? {
                if events.feed(&chunk, &mut write)? {
                    return answer.finish();
                }
            }
            if !events.finished_at_eof() {
                return Err("助手回复在结束前中断。".into());
            }
        } else if let Some(text) = self.read_json().await?.first_choice()?.content {
            write(&text)?;
        }
        answer.finish()
    }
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
    fn first_choice(self) -> Result<Reply, String> {
        self.choices
            .into_iter()
            .next()
            .map(|choice| choice.message)
            .ok_or_else(|| INVALID_FORMAT.into())
    }
}

#[derive(Deserialize)]
struct Choice {
    message: Reply,
}

#[derive(Deserialize)]
struct Reply {
    content: Option<String>,
}

#[derive(Deserialize)]
struct StreamEvent {
    choices: Vec<StreamChoice>,
    error: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct StreamChoice {
    #[serde(default)]
    index: usize,
    delta: Option<Reply>,
    finish_reason: Option<String>,
}

#[derive(Default)]
struct EventStream {
    line: Vec<u8>,
    data: String,
    skip_lf: bool,
    seen_line: bool,
    error_event: bool,
    finish_reason: bool,
}

impl EventStream {
    fn feed(
        &mut self,
        chunk: &[u8],
        emit: &mut impl FnMut(&str) -> Result<(), String>,
    ) -> Result<bool, String> {
        for &byte in chunk {
            if std::mem::take(&mut self.skip_lf) && byte == b'\n' {
                continue;
            }
            if matches!(byte, b'\r' | b'\n') {
                self.skip_lf = byte == b'\r';
                let done = self.finish_line(emit)?;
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
    ) -> Result<bool, String> {
        let line = std::str::from_utf8(&self.line).map_err(|_| INVALID_FORMAT)?;
        let line = if std::mem::replace(&mut self.seen_line, true) {
            line
        } else {
            line.strip_prefix('\u{feff}').unwrap_or(line)
        };
        if line.is_empty() {
            return self.dispatch(emit);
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
        if event.error.is_some() {
            return Err(INVALID_FORMAT.into());
        }
        if let Some(choice) = event.choices.into_iter().find(|choice| choice.index == 0) {
            if let Some(text) = choice.delta.and_then(|delta| delta.content) {
                emit(&text)?;
            }
            self.finish_reason |= choice.finish_reason.is_some();
        }
        Ok(false)
    }

    fn finished_at_eof(&self) -> bool {
        self.finish_reason && self.line.is_empty() && self.data.is_empty()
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

    fn finish(&self) -> Result<(), String> {
        self.visible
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
            done |= parser.feed(&[*byte], &mut emit).unwrap();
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
                &mut emit
            )
            .unwrap());
        assert!(!parser.finished_at_eof());
        assert!(!parser
            .feed(
                b"data:{\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                &mut emit
            )
            .unwrap());
        assert!(parser.finished_at_eof());
        assert!(!parser.feed(b"data: [DO", &mut emit).unwrap());
        assert!(!parser.finished_at_eof());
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
                .feed(invalid, &mut |_| Ok(()))
                .unwrap_err();
            assert_eq!(error, INVALID_FORMAT);
        }
        assert!(EventStream::default()
            .feed(&vec![b'a'; MAX_EVENT_BYTES + 1], &mut |_| Ok(()))
            .is_err());
        assert!(EventStream::default()
            .feed(&b"data: {\r\n".repeat(MAX_EVENT_BYTES), &mut |_| Ok(()))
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
        assert!(answer.finish().is_ok());
        assert!(answer
            .push(&"a".repeat(MAX_ANSWER_BYTES), &mut |_| Ok(()))
            .is_err());
    }
}
