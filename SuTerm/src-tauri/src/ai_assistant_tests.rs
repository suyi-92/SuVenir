use super::*;
use reqwest::Url;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    thread::{self, JoinHandle},
};
use wire::Limits;

fn question() -> Vec<Message> {
    vec![Message {
        role: Role::User,
        content: "How does this work?".into(),
    }]
}

fn loopback(
    respond: impl FnOnce(&mut TcpStream) + Send + 'static,
) -> (Url, JoinHandle<(String, Vec<u8>)>) {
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
        respond(&mut socket);
        (headers, body)
    });
    (url, worker)
}

fn json_response(socket: &mut TcpStream) {
    let body = r#"{"choices":[{"message":{"content":"<script>plain text</script>\u001b\nsecond line","tool_calls":[{"id":"ignored"}]}}]}"#;
    let _ = write!(
        socket,
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

async fn open(
    url: Url,
    stream: bool,
    limits: Limits,
    key: Option<&str>,
) -> Result<Transport, String> {
    Transport::open(
        &client(false)?,
        url,
        key,
        request_body("example-model", &question(), stream)?,
        stream,
        limits,
    )
    .await
}

#[test]
fn request_limits_still_apply_to_streaming_chat() {
    let mut request = question();
    request[0].content = "a".repeat(MAX_MESSAGE_BYTES + 1);
    assert!(request_body("example-model", &request, true).is_err());
    request[0].content = "invalid\x1b[0m".into();
    assert!(request_body("example-model", &request, true).is_err());
    request[0].content = "accepted".into();
    request.push(Message {
        role: Role::Assistant,
        content: "if no user follows".into(),
    });
    assert!(request_body("example-model", &request, true).is_err());
}

#[test]
fn stream_request_accepts_full_json_and_keeps_key_in_authorization() {
    let (url, server) = loopback(json_response);
    let mut answer = String::new();
    tauri::async_runtime::block_on(async {
        open(url, true, CHAT_LIMITS, Some("synthetic-fixture-key"))
            .await
            .unwrap()
            .chat(|text| {
                answer.push_str(&text);
                Ok(())
            })
            .await
            .unwrap();
    });
    assert_eq!(answer, "<script>plain text</script>\nsecond line");
    let (headers, body) = server.join().unwrap();
    assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
    assert!(headers.contains("authorization: Bearer synthetic-fixture-key"));
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        body,
        serde_json::json!({"model":"example-model","stream":true,"max_tokens":1024,
        "messages":[{"role":"user","content":"How does this work?"}]})
    );
}

#[test]
fn check_uses_a_small_fixed_prompt_and_can_run_without_key() {
    let (url, server) = loopback(json_response);
    let ping = [Message {
        role: Role::User,
        content: "ping".into(),
    }];
    tauri::async_runtime::block_on(async {
        Transport::open(
            &client(false).unwrap(),
            url,
            None,
            request_body("example-model", &ping, false).unwrap(),
            false,
            TEST_LIMITS,
        )
        .await
        .unwrap()
        .check()
        .await
        .unwrap();
    });
    let (headers, body) = server.join().unwrap();
    assert!(!headers.contains("authorization:"));
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::json!({"model":"example-model","stream":false,"max_tokens":1,
        "messages":[{"role":"user","content":"ping"}]})
    );
}

#[test]
fn redirects_and_http_errors_never_return_provider_body() {
    let target = TcpListener::bind("127.0.0.1:0").unwrap();
    target.set_nonblocking(true).unwrap();
    for (response, expected) in [
        (format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{}/unrelated\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", target.local_addr().unwrap()), "重定向"),
        ("HTTP/1.1 200 OK\r\nContent-Length: 524289\r\nConnection: close\r\n\r\n".into(), "大小上限"),
        ("HTTP/1.1 401 Unauthorized\r\nContent-Length: 7\r\nConnection: close\r\n\r\nPRIVATE".into(), "拒绝访问"),
        ("HTTP/1.1 429 Too Many Requests\r\nContent-Length: 7\r\nConnection: close\r\n\r\nPRIVATE".into(), "限制"),
    ] {
        let (url, server) = loopback(move |socket| {
            let _ = socket.write_all(response.as_bytes());
        });
        let error = tauri::async_runtime::block_on(async {
            open(url, true, CHAT_LIMITS, Some("synthetic-fixture-key")).await.err().unwrap()
        });
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("PRIVATE") && !error.contains("synthetic-fixture-key"));
        server.join().unwrap();
    }
    assert_eq!(
        target.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn model_discovery_gets_only_the_sibling_resource_and_filters_ids() {
    let (mut url, server) = loopback(|socket| {
        let body = serde_json::json!({"object": "list", "data": [
            {"id": "provider/model:free", "description": "m".repeat(150 * 1024)},
            {"id": "provider/model:free"},
            {"id": "provider/synthetic-fixture-key"},
            {"id": "invalid model"},
            {"id": "x".repeat(129)},
            {"id": 1},
            {"id": "another-model"}
        ]});
        let body = serde_json::to_string(&body).unwrap();
        write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    url.set_path("/custom/v1/models");
    let ids = tauri::async_runtime::block_on(async {
        Transport::list_models(
            &client(false).unwrap(),
            url,
            Some("synthetic-fixture-key"),
            TEST_LIMITS,
        )
        .await
        .unwrap()
    });
    assert_eq!(ids, ["provider/model:free", "another-model"]);
    let (headers, body) = server.join().unwrap();
    assert!(headers.starts_with("GET /custom/v1/models HTTP/1.1\r\n"));
    assert!(headers.contains("authorization: Bearer synthetic-fixture-key"));
    assert!(body.is_empty());
}

#[test]
fn model_discovery_keeps_http_errors_sanitized_and_refuses_redirects() {
    let target = TcpListener::bind("127.0.0.1:0").unwrap();
    target.set_nonblocking(true).unwrap();
    for (status, headers, api_key, expected) in [
        (
            "307 Temporary Redirect",
            format!(
                "Location: http://{}/unrelated\r\n",
                target.local_addr().unwrap()
            ),
            Some("synthetic-fixture-key"),
            "重定向",
        ),
        (
            "401 Unauthorized",
            String::new(),
            Some("synthetic-fixture-key"),
            "拒绝访问",
        ),
        ("429 Too Many Requests", String::new(), None, "限制"),
        ("404 Not Found", String::new(), None, "手动填写"),
    ] {
        let (mut url, server) = loopback(move |socket| {
            let _ = write!(
                socket,
                "HTTP/1.1 {status}\r\n{headers}Content-Length: 7\r\nConnection: close\r\n\r\nPRIVATE"
            );
        });
        url.set_path("/v1/models");
        let error = tauri::async_runtime::block_on(async {
            Transport::list_models(&client(false).unwrap(), url, api_key, TEST_LIMITS)
                .await
                .unwrap_err()
        });
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("PRIVATE") && !error.contains("synthetic-fixture-key"));
        let (request, body) = server.join().unwrap();
        assert_eq!(request.contains("authorization:"), api_key.is_some());
        assert!(body.is_empty());
    }
    assert_eq!(
        target.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

const SSE_HEADERS: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=UTF-8\r\nConnection: close\r\n\r\n";
const SSE_DELTA: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"第一段\"}}]}\r\n\r\n";

#[test]
fn sse_delta_arrives_before_done_and_transport_is_dropped_on_cancel() {
    let (url, server) = loopback(|socket| {
        write!(socket, "{SSE_HEADERS}{SSE_DELTA}").unwrap();
        let mut one = [0u8; 1];
        // The response remains open and ends only when the client cancels it.
        assert_eq!(socket.read(&mut one).unwrap(), 0);
    });
    let requests = Requests::default();
    let id = Uuid::new_v4();
    let (guard, cancelled) = requests.register(id).unwrap();
    let error = tauri::async_runtime::block_on(cancellable(cancelled, async {
        open(url, true, CHAT_LIMITS, None)
            .await?
            .chat(|text| {
                assert_eq!(text, "第一段");
                requests.cancel(id);
                Ok(())
            })
            .await
    }))
    .unwrap_err();
    assert_eq!(error, CANCELLED);
    drop(guard);
    assert!(lock(&requests.0).active.is_empty());
    server.join().unwrap();
}

#[test]
fn request_ids_isolate_cancel_before_start_and_reject_duplicate_registration() {
    let requests = Requests::default();
    let stopped = Uuid::new_v4();
    let other = Uuid::new_v4();
    requests.cancel(stopped);
    assert_eq!(requests.register(stopped).err().unwrap(), CANCELLED);
    let (first, mut pending) = requests.register(other).unwrap();
    assert!(requests.register(other).is_err());
    requests.cancel(stopped);
    assert!(matches!(
        pending.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    drop(first);
    assert!(requests.register(other).is_err());
    assert!(lock(&requests.0).active.is_empty());
}

#[test]
fn first_body_idle_and_total_deadlines_are_distinct() {
    for (initial, limits, expected) in [
        (
            "",
            Limits {
                first: Duration::from_millis(80),
                idle: Duration::from_secs(5),
                total: Duration::from_secs(5),
            },
            "首包",
        ),
        (
            SSE_DELTA,
            Limits {
                first: Duration::from_secs(5),
                idle: Duration::from_millis(80),
                total: Duration::from_secs(5),
            },
            "后续",
        ),
        (
            SSE_DELTA,
            Limits {
                first: Duration::from_secs(5),
                idle: Duration::from_secs(5),
                total: Duration::from_millis(80),
            },
            "总时限",
        ),
    ] {
        let (url, server) = loopback(move |socket| {
            let _ = write!(socket, "{SSE_HEADERS}{initial}");
            let mut one = [0u8; 1];
            let _ = socket.read(&mut one);
        });
        let error = tauri::async_runtime::block_on(async {
            match open(url, true, limits, None).await {
                Ok(transport) => transport.chat(|_| Ok(())).await.unwrap_err(),
                Err(error) => error,
            }
        });
        assert!(error.contains(expected), "{error}");
        server.join().unwrap();
    }
}
