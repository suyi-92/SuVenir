use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const MAX_MESSAGES: usize = 9;
const MAX_MESSAGE_BYTES: usize = 48 * 1024;
const MAX_HISTORY_BYTES: usize = 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 128 * 1024;
const MAX_ANSWER_BYTES: usize = 32 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatRequest {
    endpoint: String,
    model: String,
    api_key: Option<String>,
    messages: Vec<Message>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Message {
    role: Role,
    content: String,
}

#[derive(Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Serialize)]
struct CompletionBody<'a> {
    model: &'a str,
    messages: &'a [Message],
    stream: bool,
    max_tokens: u32,
}

#[derive(Deserialize)]
struct Completion {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: Reply,
}

#[derive(Deserialize)]
struct Reply {
    content: Option<String>,
}

fn parse_endpoint(raw: &str) -> Result<Url, String> {
    let invalid =
        || "请输入完整的 HTTPS Chat Completions 网址，路径以 /chat/completions 结尾。".to_string();
    if raw.len() > 2048
        || !raw.starts_with("https://")
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(invalid());
    }
    let url = Url::parse(raw).map_err(|_| invalid())?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.path().ends_with("/chat/completions")
    {
        return Err(invalid());
    }
    Ok(url)
}

fn text_control(character: char) -> bool {
    character.is_control() && !matches!(character, '\n' | '\r' | '\t')
}

fn request_body(request: &ChatRequest) -> Result<Vec<u8>, String> {
    if request.model.is_empty()
        || request.model.len() > 128
        || request
            .model
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("请输入有效的模型名称。".into());
    }
    let messages = &request.messages;
    if messages.is_empty()
        || messages.len() > MAX_MESSAGES
        || messages.len() % 2 == 0
        || messages.iter().enumerate().any(|(index, message)| {
            (index % 2 == 0) != (message.role == Role::User)
                || message.content.trim().is_empty()
                || message.content.len() > MAX_MESSAGE_BYTES
                || message.content.chars().any(text_control)
        })
        || messages
            .iter()
            .map(|message| message.content.len())
            .sum::<usize>()
            > MAX_HISTORY_BYTES
    {
        return Err("助手问题或对话历史超过预算，或包含无效内容。".into());
    }
    serde_json::to_vec(&CompletionBody {
        model: &request.model,
        messages,
        stream: false,
        max_tokens: 1024,
    })
    .map_err(|_| "无法编码助手请求。".into())
}

fn client(https_only: bool) -> Result<Client, String> {
    Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(30))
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

async fn complete(client: &Client, url: Url, request: ChatRequest) -> Result<String, String> {
    let body = request_body(&request)?;
    let mut http = client
        .post(url)
        .header(header::ACCEPT, "application/json")
        .header(header::CONTENT_TYPE, "application/json")
        .body(body);
    if let Some(key) = request.api_key {
        if key.is_empty()
            || key.len() > 4096
            || !key.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
        {
            return Err("API 密钥格式无效。".into());
        }
        http = http.bearer_auth(key);
    }
    let mut response = http
        .send()
        .await
        .map_err(|_| "未收到助手服务回复，请核对 HTTPS 连接。")?;
    if response.status() != StatusCode::OK {
        return Err(status_error(response.status()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err("助手回复超过大小上限。".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "助手回复读取未完成。")? {
        if chunk.len() > MAX_RESPONSE_BYTES - body.len() {
            return Err("助手回复超过大小上限。".into());
        }
        body.extend_from_slice(&chunk);
    }
    let completion: Completion =
        serde_json::from_slice(&body).map_err(|_| "助手服务返回的格式不兼容。")?;
    let answer = completion
        .choices
        .into_iter()
        .next()
        .and_then(|choice| choice.message.content)
        .ok_or("助手服务没有返回可显示的文本。")?;
    if answer.len() > MAX_ANSWER_BYTES {
        return Err("助手回复超过文本上限。".into());
    }
    let answer: String = answer.chars().filter(|c| !text_control(*c)).collect();
    if answer.trim().is_empty() {
        return Err("助手服务没有返回可显示的文本。".into());
    }
    Ok(answer)
}

#[tauri::command]
pub async fn assistant_chat_complete(request: ChatRequest) -> Result<String, String> {
    let url = parse_endpoint(&request.endpoint)?;
    complete(&client(true)?, url, request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread::{self, JoinHandle},
    };

    fn question() -> ChatRequest {
        ChatRequest {
            endpoint: "https://api.example.net/v1/chat/completions".into(),
            model: "example-model".into(),
            api_key: Some("synthetic-fixture-key".into()),
            messages: vec![Message {
                role: Role::User,
                content: "How does this work?".into(),
            }],
        }
    }

    fn loopback(reply: String) -> (Url, JoinHandle<(String, Vec<u8>)>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!(
            "http://{}/v1/chat/completions",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let worker = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut socket);
            let mut headers = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                headers.push_str(&line);
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let _ = socket.write_all(reply.as_bytes());
            (headers, body)
        });
        (url, worker)
    }

    #[test]
    fn endpoint_and_history_have_strict_budgets() {
        assert!(parse_endpoint("https://api.example.net/v1/chat/completions").is_ok());
        for bad in [
            "http://127.0.0.1/v1/chat/completions",
            "https://key@api.example.net/v1/chat/completions",
            "https://api.example.net/v1/chat/completions?token=a",
            "https://api.example.net/v1/models",
        ] {
            assert!(parse_endpoint(bad).is_err());
        }
        let mut request = question();
        request.messages[0].content = "a".repeat(MAX_MESSAGE_BYTES + 1);
        assert!(request_body(&request).is_err());
        request.messages[0].content = "invalid\x1b[0m".into();
        assert!(request_body(&request).is_err());
        request.messages[0].content = "accepted".into();
        request.messages.push(Message {
            role: Role::Assistant,
            content: "if no user follows".into(),
        });
        assert!(request_body(&request).is_err());
    }

    #[test]
    fn sends_a_single_chat_request_with_plain_text_reply_and_no_tools() {
        let body = r#"{"choices":[{"message":{"content":"<script>plain text</script>\u001b\nsecond line","tool_calls":[{"id":"ignored"}]}}]}"#;
        let (url, server) = loopback(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()));
        let answer = tauri::async_runtime::block_on(async {
            complete(&client(false).unwrap(), url, question())
                .await
                .unwrap()
        });
        assert_eq!(answer, "<script>plain text</script>\nsecond line");
        let (headers, body) = server.join().unwrap();
        assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
        assert!(headers.contains("authorization: Bearer synthetic-fixture-key"));
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            body,
            serde_json::json!({"model":"example-model","stream":false,"max_tokens":1024,
            "messages":[{"role":"user","content":"How does this work?"}]})
        );
    }

    #[test]
    fn redirects_and_oversize_replies_never_return_provider_body() {
        let target = TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        for (response, expected) in [
            (format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{}/unrelated\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", target.local_addr().unwrap()), "重定向"),
            (format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", MAX_RESPONSE_BYTES + 1), "大小上限"),
            ("HTTP/1.1 401 Unauthorized\r\nContent-Length: 7\r\nConnection: close\r\n\r\nPRIVATE".into(), "拒绝访问"),
        ] {
            let (url, server) = loopback(response);
            let error = tauri::async_runtime::block_on(async { complete(&client(false).unwrap(), url, question()).await.unwrap_err() });
            assert!(error.contains(expected));
            assert!(!error.contains("PRIVATE") && !error.contains("synthetic-fixture-key"));
            server.join().unwrap();
        }
        assert_eq!(
            target.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}
