use super::*;
use reqwest::Url;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    thread::{self, JoinHandle},
};
use wire::Limits;

fn question() -> Vec<Message> {
    vec![Message::user("How does this work?")]
}

type CapturedRequest = (String, Vec<u8>);

fn fixture_listener() -> (Url, TcpListener) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = Url::parse(&format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    ))
    .unwrap();
    (url, listener)
}

fn capture_request(
    listener: &TcpListener,
    respond: impl FnOnce(&mut TcpStream),
) -> CapturedRequest {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut socket = loop {
        match listener.accept() {
            Ok((socket, _)) => break socket,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                assert!(Instant::now() < deadline, "missing fixture request");
                thread::sleep(Duration::from_millis(5));
            }
            Err(error) => panic!("fixture accept failed: {error}"),
        }
    };
    socket.set_nonblocking(false).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    socket
        .set_write_timeout(Some(Duration::from_secs(5)))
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
}

fn loopback(
    respond: impl FnOnce(&mut TcpStream) + Send + 'static,
) -> (Url, JoinHandle<CapturedRequest>) {
    let (url, listener) = fixture_listener();
    let worker = thread::spawn(move || capture_request(&listener, respond));
    (url, worker)
}

#[cfg(windows)]
pub(super) fn loopback_json_responses(count: usize) -> (Url, JoinHandle<Vec<CapturedRequest>>) {
    let (url, listener) = fixture_listener();
    let worker = thread::spawn(move || {
        (0..count)
            .map(|_| capture_request(&listener, json_response))
            .collect()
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
        &client(false, ProxyMode::Direct)?,
        url,
        key,
        request_body("example-model", &question(), stream, false)?,
        stream,
        limits,
    )
    .await
}

#[test]
fn request_limits_still_apply_to_streaming_chat() {
    let mut request = question();
    request[0].content = Some("a".repeat(MAX_MESSAGE_BYTES + 1));
    assert!(request_body("example-model", &request, true, false).is_err());
    request[0].content = Some("invalid\x1b[0m".into());
    assert!(request_body("example-model", &request, true, false).is_err());
    request[0].content = Some("accepted".into());
    request.push(Message {
        role: Role::Assistant,
        content: Some("if no user follows".into()),
        images: Vec::new(),
        tool_calls: Vec::new(),
        tool_call_id: None,
    });
    assert!(request_body("example-model", &request, true, false).is_err());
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
        serde_json::json!({"model":"example-model","stream":true,"max_tokens":4096,
        "messages":[{"role":"user","content":"How does this work?"}]})
    );
}

#[test]
fn chat_events_serialize_with_explicit_type_tag_and_report_truncation() {
    assert_eq!(
        serde_json::to_value(ChatEvent::Delta { text: "hi".into() }).unwrap(),
        serde_json::json!({"type": "delta", "text": "hi"})
    );
    assert_eq!(
        serde_json::to_value(ChatEvent::ToolCallDelta {
            index: 0,
            id: Some("call_1".into()),
            name: "run_ssh_diagnostic".into(),
        })
        .unwrap(),
        serde_json::json!({
            "type": "toolCallDelta",
            "index": 0,
            "id": "call_1",
            "name": "run_ssh_diagnostic"
        })
    );
    assert_eq!(
        serde_json::to_value(ChatEvent::Done { truncated: true }).unwrap(),
        serde_json::json!({"type": "done", "truncated": true})
    );
    let (url, server) = loopback(|socket| {
        let body = r#"{"choices":[{"message":{"content":"partial"},"finish_reason":"length"}]}"#;
        let _ = write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    });
    let truncated = tauri::async_runtime::block_on(async {
        open(url, true, CHAT_LIMITS, None)
            .await
            .unwrap()
            .chat(|_| Ok(()))
            .await
            .unwrap()
    });
    assert!(truncated);
    server.join().unwrap();

    let (url, server) = loopback(|socket| {
        let _ = write!(
            socket,
            "{SSE_HEADERS}data: {{\"choices\":[{{\"delta\":{{\"content\":\"cut\"}},\"finish_reason\":\"length\"}}]}}\r\n\r\ndata: [DONE]\r\n\r\n"
        );
    });
    let truncated = tauri::async_runtime::block_on(async {
        open(url, true, CHAT_LIMITS, None)
            .await
            .unwrap()
            .chat(|_| Ok(()))
            .await
            .unwrap()
    });
    assert!(truncated);
    server.join().unwrap();
}

#[test]
fn check_uses_a_small_fixed_prompt_and_can_run_without_key() {
    let (url, server) = loopback(json_response);
    let ping = [Message::user("ping")];
    tauri::async_runtime::block_on(async {
        Transport::open(
            &client(false, ProxyMode::Direct).unwrap(),
            url,
            None,
            request_body("example-model", &ping, false, false).unwrap(),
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
        ("HTTP/1.1 200 OK\r\nContent-Length: 2097153\r\nConnection: close\r\n\r\n".into(), "大小上限"),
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
            &client(false, ProxyMode::Direct).unwrap(),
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
            Transport::list_models(
                &client(false, ProxyMode::Direct).unwrap(),
                url,
                api_key,
                TEST_LIMITS,
            )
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

fn profiles(default: Option<Uuid>, entries: &[(Uuid, Uuid)]) -> Profiles {
    let profiles: Vec<_> = entries
        .iter()
        .map(|(id, revision)| {
            serde_json::json!({
                "id": id,
                "name": "Fixture",
                "endpoint": "https://fixture.invalid/v1/chat/completions",
                "model": "fixture-model",
                "revision": Uuid::new_v4(),
                "connectionRevision": revision,
                "credentialSlot": null,
            })
        })
        .collect();
    serde_json::from_value(
        serde_json::json!({"version": 2, "defaultId": default, "profiles": profiles}),
    )
    .unwrap()
}

#[test]
fn sse_delta_arrives_before_done_and_transport_is_dropped_on_profile_switch() {
    let (url, server) = loopback(|socket| {
        write!(socket, "{SSE_HEADERS}{SSE_DELTA}").unwrap();
        let mut one = [0u8; 1];
        // The response remains open and ends only when the client cancels it.
        assert_eq!(socket.read(&mut one).unwrap(), 0);
    });
    let requests = Requests::default();
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    let profiles = profiles(Some(a), &[(a, Uuid::new_v4()), (b, Uuid::new_v4())]);
    let before_switch = requests.collection(&profiles).active.unwrap();
    let id = Uuid::new_v4();
    let (guard, cancelled) = requests.register(id, before_switch).unwrap();
    let error = tauri::async_runtime::block_on(cancellable(cancelled, async {
        open(url, true, CHAT_LIMITS, None)
            .await?
            .chat(|text| {
                assert_eq!(text, "第一段");
                requests.activate(&profiles, b)?;
                Ok(())
            })
            .await
            .map(|_| ())
    }))
    .unwrap_err();
    assert_eq!(error, CANCELLED);
    drop(guard);
    assert!(lock(&requests.0).active.is_empty());
    server.join().unwrap();
    requests.activate(&profiles, a).unwrap();
    let after_switch = requests.collection(&profiles).active.unwrap();
    assert_ne!(before_switch.epoch, after_switch.epoch);
    assert_eq!(
        requests
            .register(Uuid::new_v4(), before_switch)
            .err()
            .unwrap(),
        ACTIVATION_ERROR
    );
    assert!(requests.register(Uuid::new_v4(), after_switch).is_ok());
    assert_eq!(requests.collection(&profiles).default_id, Some(a));
}

#[test]
fn default_and_unrelated_edits_preserve_the_active_request() {
    let requests = Requests::default();
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    let a_rev = Uuid::new_v4();
    let b_rev = Uuid::new_v4();
    let initial = profiles(Some(a), &[(a, a_rev), (b, b_rev)]);
    let activation = requests.collection(&initial).active.unwrap();
    assert_eq!(activation.profile_id, a);
    let request = Uuid::new_v4();
    let (_guard, mut cancelled) = requests.register(request, activation).unwrap();

    // This collection also assigns different metadata revisions (a rename).
    let updated_default = profiles(Some(b), &[(a, a_rev), (b, Uuid::new_v4())]);
    let current = requests.collection(&updated_default);
    assert!(current.active == Some(activation));
    assert_eq!(current.default_id, Some(b));
    assert!(matches!(
        cancelled.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));

    let updated_active = profiles(Some(b), &[(a, Uuid::new_v4()), (b, b_rev)]);
    assert!(requests.collection(&updated_active).active == Some(activation));
    assert_eq!(cancelled.try_recv(), Ok(()));
    let (_guard, mut cancelled) = requests.register(Uuid::new_v4(), activation).unwrap();
    let deleted = profiles(Some(b), &[(b, b_rev)]);
    assert!(requests.collection(&deleted).active.is_none());
    assert_eq!(cancelled.try_recv(), Ok(()));
    assert!(requests.collection(&deleted).active.is_none());
    assert_eq!(
        Requests::default()
            .collection(&deleted)
            .active
            .unwrap()
            .profile_id,
        b
    );
}

#[test]
fn request_ids_isolate_cancel_before_start_and_reject_duplicate_registration() {
    let requests = Requests::default();
    let a = Uuid::new_v4();
    let profiles = profiles(Some(a), &[(a, Uuid::new_v4())]);
    let activation = requests.collection(&profiles).active.unwrap();
    let stopped = Uuid::new_v4();
    let other = Uuid::new_v4();
    requests.cancel(stopped);
    assert_eq!(
        requests.register(stopped, activation).err().unwrap(),
        CANCELLED
    );
    let (first, mut pending) = requests.register(other, activation).unwrap();
    assert!(requests.register(other, activation).is_err());
    requests.cancel(stopped);
    assert!(matches!(
        pending.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    drop(first);
    assert!(requests.register(other, activation).is_err());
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

#[test]
fn tool_calling_streams_split_arguments_and_encodes_followup_rounds() {
    let sse = concat!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        "data: {\"id\":\"chunk-0\",\"usage\":{\"prompt_tokens\":12}}\r\n\r\n",
        "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_hosts_1\",\"type\":\"function\",\"function\":{\"name\":\"list_ssh_hosts\",\"arguments\":\"{\\\"query\\\":\"}}]}}]}\r\n\r\n",
        "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"\\\"rak isp\\\"}\"}}]},\"finish_reason\":\"tool_calls\"}]}\r\n\r\n",
        "data: [DONE]\r\n\r\n"
    );
    let (url, server) = loopback(move |socket| {
        let _ = socket.write_all(sse.as_bytes());
    });
    let initial = vec![Message::user("连接rak的isp")];
    let body = request_body("gpt-6.2-sol", &initial, true, true).unwrap();
    let mut streamed_previews = Vec::new();
    let outcome = tauri::async_runtime::block_on(async {
        Transport::open(
            &client(false, ProxyMode::Direct).unwrap(),
            url,
            Some("synthetic-fixture-key"),
            body,
            true,
            CHAT_LIMITS,
        )
        .await
        .unwrap()
        .chat_with_tools(
            true,
            |_| Ok(()),
            |preview| {
                streamed_previews.push(preview);
                Ok(())
            },
        )
        .await
        .unwrap()
    });
    let (headers, raw_body) = server.join().unwrap();
    assert!(headers.to_ascii_lowercase().contains("user-agent: suterm/"));
    let sent: serde_json::Value = serde_json::from_slice(&raw_body).unwrap();
    assert_eq!(sent["messages"][0]["role"], "system");
    assert_eq!(sent["messages"][1]["content"], "连接rak的isp");
    assert_eq!(sent["tools"].as_array().unwrap().len(), 9);
    assert_eq!(
        streamed_previews,
        vec![wire::ToolCallPreview {
            index: 0,
            id: Some("call_hosts_1".into()),
            name: "list_ssh_hosts".into(),
        }]
    );
    assert!(!outcome.truncated);
    assert_eq!(outcome.tool_calls.len(), 1);
    assert_eq!(outcome.tool_calls[0].id, "call_hosts_1");
    assert_eq!(outcome.tool_calls[0].name, "list_ssh_hosts");
    assert_eq!(outcome.tool_calls[0].arguments, "{\"query\":\"rak isp\"}");

    let mut followup = initial;
    followup.push(Message {
        role: Role::Assistant,
        content: None,
        images: Vec::new(),
        tool_calls: vec![ToolCall {
            id: "call_hosts_1".into(),
            name: "list_ssh_hosts".into(),
            arguments: "{\"query\":\"rak isp\"}".into(),
        }],
        tool_call_id: None,
    });
    followup.push(Message {
        role: Role::Tool,
        content: Some("{\"hosts\":[{\"hostId\":\"rak-1\",\"name\":\"RakSmart ISP\"}]}".into()),
        images: Vec::new(),
        tool_calls: Vec::new(),
        tool_call_id: Some("call_hosts_1".into()),
    });
    let encoded: serde_json::Value =
        serde_json::from_slice(&request_body("gpt-6.2-sol", &followup, true, true).unwrap())
            .unwrap();
    assert_eq!(encoded["messages"][2]["role"], "assistant");
    assert!(encoded["messages"][2]["content"].is_null());
    assert_eq!(
        encoded["messages"][2]["tool_calls"][0]["function"]["name"],
        "list_ssh_hosts"
    );
    assert_eq!(encoded["messages"][3]["role"], "tool");
    assert_eq!(encoded["messages"][3]["tool_call_id"], "call_hosts_1");

    // Mismatched tool_call_id must be rejected.
    followup[2].tool_call_id = Some("wrong_id".into());
    assert!(request_body("gpt-6.2-sol", &followup, true, true).is_err());
}

#[test]
fn local_socks5h_proxy_forwards_domain_name_without_local_dns_leak() {
    let socks_listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let socks_addr = socks_listener.local_addr().unwrap();
    let proxy_worker = thread::spawn(move || {
        let (mut sock, _) = socks_listener.accept().unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        sock.set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut greeting = [0u8; 2];
        sock.read_exact(&mut greeting).unwrap();
        assert_eq!(greeting[0], 0x05);
        let mut methods = vec![0u8; greeting[1] as usize];
        sock.read_exact(&mut methods).unwrap();
        sock.write_all(&[0x05, 0x00]).unwrap();

        let mut req_head = [0u8; 4];
        sock.read_exact(&mut req_head).unwrap();
        assert_eq!(req_head, [0x05, 0x01, 0x00, 0x03]); // CONNECT with ATYP=DOMAINNAME (socks5h)
        let mut len = [0u8; 1];
        sock.read_exact(&mut len).unwrap();
        let mut domain = vec![0u8; len[0] as usize];
        sock.read_exact(&mut domain).unwrap();
        assert_eq!(std::str::from_utf8(&domain).unwrap(), "supenai.fixture.invalid");
        let mut port = [0u8; 2];
        sock.read_exact(&mut port).unwrap();
        sock.write_all(&[0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x00, 0x50])
            .unwrap();

        let mut reader = BufReader::new(&mut sock);
        let mut headers = String::new();
        let mut content_length = 0usize;
        loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(val) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                content_length = val.trim().parse().unwrap();
            }
            headers.push_str(&line);
        }
        let mut body = vec![0u8; content_length];
        reader.read_exact(&mut body).unwrap();
        json_response(reader.into_inner());
        headers
    });

    let proxy_url = format!("socks5h://{socks_addr}");
    let proxied_client = wire::client_with_proxy(false, ProxyMode::Local, &proxy_url).unwrap();
    let endpoint = Url::parse("http://supenai.fixture.invalid/v1/chat/completions").unwrap();
    let body = request_body("gpt-6.2-sol", &question(), false, false).unwrap();
    tauri::async_runtime::block_on(async {
        Transport::open(&proxied_client, endpoint, Some("synthetic-key"), body, false, TEST_LIMITS)
            .await
            .unwrap()
            .check()
            .await
            .unwrap();
    });
    let headers = proxy_worker.join().unwrap();
    assert!(headers.starts_with("POST /v1/chat/completions HTTP/1.1\r\n"));
}

#[test]
fn mode_switch_and_extra_mcp_tools_toggle_wire_tools_cleanly() {
    let msgs = vec![Message::user("查询集群状态")];
    let mcp_tool = json!({
        "type": "function",
        "function": {
            "name": "mcp__550e8400__prom_query",
            "description": "[MCP · Prometheus] Query instant vector",
            "parameters": { "type": "object", "properties": { "expr": { "type": "string" } } }
        }
    });

    // Agent mode with MCP tools merges 9 built-in + 1 MCP tool and uses MCP-aware system prompt
    let agent_raw =
        request_body_with_extra_tools("gpt-6.2-sol", &msgs, true, true, &[mcp_tool.clone()])
            .unwrap();
    let agent_json: Value = serde_json::from_slice(&agent_raw).unwrap();
    assert_eq!(agent_json["tools"].as_array().unwrap().len(), 10);
    assert_eq!(
        agent_json["tools"][9]["function"]["name"],
        "mcp__550e8400__prom_query"
    );
    assert!(agent_json["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("mcp__"));

    // Ask-only mode (enable_tools == false) sends zero tools and zero system prompt overhead
    let ask_raw =
        request_body_with_extra_tools("gpt-6.2-sol", &msgs, true, false, &[mcp_tool]).unwrap();
    let ask_json: Value = serde_json::from_slice(&ask_raw).unwrap();
    assert!(ask_json.get("tools").is_none());
    assert_eq!(ask_json["messages"].as_array().unwrap().len(), 1);
    assert_eq!(ask_json["messages"][0]["role"], "user");
}

#[test]
fn multi_agent_roles_scope_system_prompts_and_prevent_recursive_subagent_tools() {
    let msgs = [Message::user("并发巡检两台网关节点并核对 502 手册")];
    let mcp_tool = json!({
        "type": "function",
        "function": {
            "name": "mcp__deadbeef__prom_query",
            "description": "Prometheus query",
            "parameters": { "type": "object", "properties": {} }
        }
    });

    let tool_names = |role: AgentRole| -> Vec<String> {
        let raw = request_body_with_role(
            "gpt-6.2-sol",
            &msgs,
            true,
            true,
            std::slice::from_ref(&mcp_tool),
            Some(role),
        )
        .unwrap();
        let parsed: Value = serde_json::from_slice(&raw).unwrap();
        parsed["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["function"]["name"].as_str().unwrap().to_string())
            .collect()
    };

    let sup_raw = request_body_with_role(
        "gpt-6.2-sol",
        &msgs,
        true,
        true,
        std::slice::from_ref(&mcp_tool),
        Some(AgentRole::Supervisor),
    )
    .unwrap();
    let sup_json: Value = serde_json::from_slice(&sup_raw).unwrap();
    assert!(sup_json["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("Supervisor"));
    let sup_tools = tool_names(AgentRole::Supervisor);
    assert!(sup_tools.contains(&"dispatch_subagents".to_string()));
    assert!(sup_tools.contains(&"retry_subagent_task".to_string()));
    assert!(sup_tools.contains(&"list_ssh_hosts".to_string()));
    assert!(!sup_tools.contains(&"run_ssh_diagnostic".to_string()));
    assert!(!sup_tools.contains(&"mcp__deadbeef__prom_query".to_string()));

    let host_tools = tool_names(AgentRole::HostInspector);
    assert!(host_tools.contains(&"run_ssh_diagnostic".to_string()));
    assert!(host_tools.contains(&"read_sftp_file".to_string()));
    assert!(!host_tools.contains(&"dispatch_subagents".to_string()));
    assert!(!host_tools.contains(&"retry_subagent_task".to_string()));
    assert!(!host_tools.contains(&"connect_ssh_host".to_string()));
    assert!(!host_tools.contains(&"mcp__deadbeef__prom_query".to_string()));

    let kb_tools = tool_names(AgentRole::KnowledgeResearcher);
    assert_eq!(
        kb_tools,
        vec![
            "search_saved_commands".to_string(),
            "search_knowledge_base".to_string(),
            "read_knowledge_document".to_string(),
        ]
    );

    let arch_tools = tool_names(AgentRole::CommandArchitect);
    assert!(arch_tools.contains(&"search_saved_commands".to_string()));
    assert!(!arch_tools.contains(&"run_ssh_diagnostic".to_string()));
    assert!(!arch_tools.contains(&"dispatch_subagents".to_string()));

    let mcp_tools = tool_names(AgentRole::McpSpecialist);
    assert!(mcp_tools.contains(&"mcp__deadbeef__prom_query".to_string()));
    assert!(!mcp_tools.contains(&"dispatch_subagents".to_string()));
    assert!(!mcp_tools.contains(&"run_ssh_diagnostic".to_string()));

    // Fallback without tools still preserves role system prompt for subagents
    let fallback_raw = request_body_with_role(
        "gpt-6.2-sol",
        &msgs,
        true,
        false,
        &[],
        Some(AgentRole::CommandArchitect),
    )
    .unwrap();
    let fallback_json: Value = serde_json::from_slice(&fallback_raw).unwrap();
    assert!(fallback_json.get("tools").is_none());
    assert_eq!(fallback_json["messages"][0]["role"], "system");
    assert!(fallback_json["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("方案架构师"));
}

#[test]
fn shared_http_client_hits_cache_across_concurrent_subagents_and_evicts_on_lifecycle_changes() {
    let requests = Arc::new(Requests::default());
    let a = Uuid::new_v4();
    let b = Uuid::new_v4();
    let a_rev_1 = Uuid::new_v4();
    let a_rev_2 = Uuid::new_v4();
    let b_rev = Uuid::new_v4();
    let initial = profiles(Some(a), &[(a, a_rev_1), (b, b_rev)]);
    assert_eq!(requests.collection(&initial).active.unwrap().profile_id, a);
    assert!(lock(&requests.0).cached_client.is_none());

    // First call builds pooled client; subsequent sequential + 4 concurrent calls reuse the exact cached entry
    let _first = requests
        .shared_http_client(a, a_rev_1, ProxyMode::System, true)
        .unwrap();
    assert_eq!(lock(&requests.0).client_build_count, 1);
    assert_eq!(
        lock(&requests.0).cached_client.as_ref().unwrap().generation,
        1
    );

    thread::scope(|scope| {
        let handles: Vec<_> = (0..4)
            .map(|_| {
                let reqs = Arc::clone(&requests);
                scope.spawn(move || {
                    reqs.shared_http_client(a, a_rev_1, ProxyMode::System, true)
                        .unwrap()
                })
            })
            .collect();
        for handle in handles {
            let _client = handle.join().unwrap();
        }
    });
    assert_eq!(lock(&requests.0).client_build_count, 1);

    // Changing ProxyMode replaces cached client immediately
    let _local = requests
        .shared_http_client(a, a_rev_1, ProxyMode::Local, true)
        .unwrap();
    assert_eq!(lock(&requests.0).client_build_count, 2);
    assert_eq!(
        lock(&requests.0).cached_client.as_ref().unwrap().generation,
        2
    );

    // Changing https_only replaces cached client immediately
    let _http_loopback = requests
        .shared_http_client(a, a_rev_1, ProxyMode::Local, false)
        .unwrap();
    assert_eq!(lock(&requests.0).client_build_count, 3);

    // Changing connection_revision replaces cached client immediately
    let _rev2 = requests
        .shared_http_client(a, a_rev_2, ProxyMode::Local, true)
        .unwrap();
    assert_eq!(lock(&requests.0).client_build_count, 4);

    // Registry::reconcile evicts cached_client immediately when active profile's connection_revision changes
    let updated_active = profiles(Some(a), &[(a, a_rev_2), (b, b_rev)]);
    let _ = requests.collection(&updated_active);
    assert!(lock(&requests.0).cached_client.is_none());

    // Re-cache on active profile a, then switch to profile b -> Registry::select evicts cached_client
    let _ = requests
        .shared_http_client(a, a_rev_2, ProxyMode::Direct, true)
        .unwrap();
    assert!(lock(&requests.0).cached_client.is_some());
    requests.activate(&updated_active, b).unwrap();
    assert!(lock(&requests.0).cached_client.is_none());

    // Re-cache on active profile b, then delete profile b -> Registry::reconcile evicts cached_client
    let _ = requests
        .shared_http_client(b, b_rev, ProxyMode::Direct, true)
        .unwrap();
    assert!(lock(&requests.0).cached_client.is_some());
    let deleted_b = profiles(Some(a), &[(a, a_rev_2)]);
    assert!(requests.collection(&deleted_b).active.is_none());
    assert!(lock(&requests.0).cached_client.is_none());

    // Re-cache, then call cancel_all() (page reload / app shutdown) -> evicts cached_client
    requests.activate(&deleted_b, a).unwrap();
    let _ = requests
        .shared_http_client(a, a_rev_2, ProxyMode::Direct, true)
        .unwrap();
    assert!(lock(&requests.0).cached_client.is_some());
    requests.cancel_all();
    assert!(lock(&requests.0).cached_client.is_none());

    // Verify actual TCP keep-alive socket reuse across multiple rounds with pooled client
    let (url, listener) = fixture_listener();
    let server = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        let socket = loop {
            match listener.accept() {
                Ok((socket, _)) => break socket,
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    assert!(Instant::now() < deadline, "missing pooled connection");
                    thread::sleep(Duration::from_millis(5));
                }
                Err(err) => panic!("accept failed: {err}"),
            }
        };
        socket.set_nonblocking(false).unwrap();
        socket.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        socket
            .set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(socket);
        for round in 0..2 {
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(val) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    content_len = val.trim().parse().unwrap();
                }
            }
            let mut body = vec![0u8; content_len];
            reader.read_exact(&mut body).unwrap();
            let reply = format!(
                "{{\"choices\":[{{\"message\":{{\"content\":\"round-{round}\"}}}}]}}"
            );
            write!(
                reader.get_mut(),
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: keep-alive\r\n\r\n{reply}",
                reply.len()
            )
            .unwrap();
            reader.get_mut().flush().unwrap();
        }
        // Confirm no second TCP socket was opened for the two rounds
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    });

    let profile_id = Uuid::new_v4();
    let conn_rev = Uuid::new_v4();
    tauri::async_runtime::block_on(async {
        for expected in ["round-0", "round-1"] {
            let pooled = requests
                .shared_http_client(profile_id, conn_rev, ProxyMode::Direct, false)
                .unwrap();
            let mut got = String::new();
            Transport::open(
                &pooled,
                url.clone(),
                Some("pool-key"),
                request_body("example-model", &question(), true, false).unwrap(),
                true,
                CHAT_LIMITS,
            )
            .await
            .unwrap()
            .chat(|text| {
                got.push_str(&text);
                Ok(())
            })
            .await
            .unwrap();
            assert_eq!(got, expected);
        }
    });
    server.join().unwrap();
}

#[test]
fn loopback_http_bypasses_configured_socks5_proxy_while_https_preserves_proxy_mode() {
    let fake_socks = TcpListener::bind("127.0.0.1:0").unwrap();
    fake_socks.set_nonblocking(true).unwrap();
    let fake_socks_url = format!("socks5h://{}", fake_socks.local_addr().unwrap());

    // 1. Loopback HTTP endpoint configured with ProxyMode::Local MUST force (https_only=false, Direct)
    //    and connect directly to 127.0.0.1 without touching the SOCKS5 listener at all.
    let (loopback_url, server) = loopback(json_response);
    assert!(profile::is_loopback_http(&loopback_url));
    let (https_only, effective_proxy) = effective_transport_policy(&loopback_url, ProxyMode::Local);
    assert!(!https_only);
    assert_eq!(effective_proxy, ProxyMode::Direct);

    let (_, sys_effective_proxy) = effective_transport_policy(&loopback_url, ProxyMode::System);
    assert_eq!(sys_effective_proxy, ProxyMode::Direct);

    let direct_client =
        wire::client_with_proxy_and_pool(https_only, effective_proxy, &fake_socks_url, true)
            .unwrap();
    let mut answer = String::new();
    tauri::async_runtime::block_on(async {
        Transport::open(
            &direct_client,
            loopback_url,
            None,
            request_body("qwen2.5-coder:7b", &question(), true, false).unwrap(),
            true,
            CHAT_LIMITS,
        )
        .await
        .unwrap()
        .chat(|text| {
            answer.push_str(&text);
            Ok(())
        })
        .await
        .unwrap();
    });
    assert!(answer.contains("plain text"));
    server.join().unwrap();
    // Confirm zero proxy connections were made during loopback HTTP communication
    assert_eq!(
        fake_socks.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );

    // 2. Remote HTTPS endpoint configured with ProxyMode::Local MUST preserve (https_only=true, Local)
    //    and route through the configured SOCKS5 proxy while rejecting plain HTTP on that client.
    let https_endpoint = Url::parse("https://supenai.fixture.invalid/v1/chat/completions").unwrap();
    assert!(!profile::is_loopback_http(&https_endpoint));
    let (remote_https_only, remote_proxy) =
        effective_transport_policy(&https_endpoint, ProxyMode::Local);
    assert!(remote_https_only);
    assert_eq!(remote_proxy, ProxyMode::Local);

    let socks_worker = thread::spawn(move || {
        fake_socks.set_nonblocking(false).unwrap();
        let (mut sock, _) = fake_socks.accept().unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        sock.set_write_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut greeting = [0u8; 2];
        sock.read_exact(&mut greeting).unwrap();
        assert_eq!(greeting[0], 0x05);
        let mut methods = vec![0u8; greeting[1] as usize];
        sock.read_exact(&mut methods).unwrap();
        sock.write_all(&[0x05, 0x00]).unwrap();

        let mut req_head = [0u8; 4];
        sock.read_exact(&mut req_head).unwrap();
        assert_eq!(req_head, [0x05, 0x01, 0x00, 0x03]);
        let mut len = [0u8; 1];
        sock.read_exact(&mut len).unwrap();
        let mut domain = vec![0u8; len[0] as usize];
        sock.read_exact(&mut domain).unwrap();
        let mut port = [0u8; 2];
        sock.read_exact(&mut port).unwrap();
        // Reject SOCKS5 connect cleanly so no TLS handshake is needed
        let _ = sock.write_all(&[0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
        (
            String::from_utf8(domain).unwrap(),
            u16::from_be_bytes(port),
        )
    });

    let remote_client =
        wire::client_with_proxy(remote_https_only, remote_proxy, &fake_socks_url).unwrap();
    tauri::async_runtime::block_on(async {
        // Plain HTTP on remote client is blocked locally by https_only=true before hitting proxy
        let plain_remote =
            Url::parse("http://supenai.fixture.invalid/v1/chat/completions").unwrap();
        assert!(Transport::open(
            &remote_client,
            plain_remote,
            None,
            request_body("gpt-6.2-sol", &question(), false, false).unwrap(),
            false,
            TEST_LIMITS,
        )
        .await
        .is_err());

        // HTTPS on remote client routes through the configured SOCKS5 proxy
        let _ = Transport::open(
            &remote_client,
            https_endpoint,
            Some("synthetic-key"),
            request_body("gpt-6.2-sol", &question(), false, false).unwrap(),
            false,
            TEST_LIMITS,
        )
        .await;
    });

    let (proxied_host, proxied_port) = socks_worker.join().unwrap();
    assert_eq!(proxied_host, "supenai.fixture.invalid");
    assert_eq!(proxied_port, 443);
}

#[test]
fn vision_messages_validate_magic_bytes_budgets_and_followup_tool_rounds() {
    let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01".to_vec();
    let jpeg_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01".to_vec();
    let webp_bytes = b"RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00".to_vec();

    let png_b64 = BASE64_STANDARD.encode(&png_bytes);
    let jpeg_b64 = BASE64_STANDARD.encode(&jpeg_bytes);
    let webp_b64 = BASE64_STANDARD.encode(&webp_bytes);

    // 1. Plain text messages still serialize content as plain JSON string
    let plain_msgs = vec![
        Message::user("先前的文本问题"),
        Message {
            role: Role::Assistant,
            content: Some("先前的文本回答".into()),
            images: Vec::new(),
            tool_calls: Vec::new(),
            tool_call_id: None,
        },
        Message::user("本轮纯文本提问"),
    ];
    let plain_encoded: Value =
        serde_json::from_slice(&request_body("gpt-4o", &plain_msgs, true, false).unwrap()).unwrap();
    assert_eq!(plain_encoded["messages"][0]["content"], "先前的文本问题");
    assert_eq!(plain_encoded["messages"][2]["content"], "本轮纯文本提问");

    // 2. Latest User message with PNG + JPEG + WebP (including surrounding whitespace in input base64)
    //    serializes as OpenAI Vision content array, while historical turns remain plain strings,
    //    AND preserves Vision array across multi-step tool follow-up rounds!
    let mut vision_msgs = plain_msgs.clone();
    vision_msgs[2].content = Some("请结合这三张监控截图排查".into());
    vision_msgs[2].images = vec![
        ImageInput {
            mime_type: "image/png".into(),
            data_base64: format!("  {png_b64}\n "),
        },
        ImageInput {
            mime_type: "image/jpeg".into(),
            data_base64: jpeg_b64.clone(),
        },
        ImageInput {
            mime_type: "image/webp".into(),
            data_base64: webp_b64.clone(),
        },
    ];
    let vision_encoded: Value =
        serde_json::from_slice(&request_body("gpt-4o", &vision_msgs, true, true).unwrap()).unwrap();
    assert_eq!(vision_encoded["messages"][0]["role"], "system");
    assert_eq!(vision_encoded["messages"][1]["content"], "先前的文本问题");
    assert_eq!(vision_encoded["messages"][2]["content"], "先前的文本回答");
    assert_eq!(
        vision_encoded["messages"][3],
        json!({
            "role": "user",
            "content": [
                { "type": "text", "text": "请结合这三张监控截图排查" },
                { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{png_b64}"), "detail": "auto" } },
                { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{jpeg_b64}"), "detail": "auto" } },
                { "type": "image_url", "image_url": { "url": format!("data:image/webp;base64,{webp_b64}"), "detail": "auto" } }
            ]
        })
    );

    // Multi-step tool round continuation keeps current_user Vision array intact
    vision_msgs.push(Message {
        role: Role::Assistant,
        content: None,
        images: Vec::new(),
        tool_calls: vec![ToolCall {
            id: "call_wb_v1".into(),
            name: "get_workbench_status".into(),
            arguments: "{}".into(),
        }],
        tool_call_id: None,
    });
    vision_msgs.push(Message {
        role: Role::Tool,
        content: Some("{\"ok\":true}".into()),
        images: Vec::new(),
        tool_calls: Vec::new(),
        tool_call_id: Some("call_wb_v1".into()),
    });
    let followup_encoded: Value =
        serde_json::from_slice(&request_body("gpt-4o", &vision_msgs, true, true).unwrap()).unwrap();
    assert!(followup_encoded["messages"][3]["content"].is_array());
    assert_eq!(
        followup_encoded["messages"][3]["content"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert_eq!(followup_encoded["messages"][5]["role"], "tool");

    // 3. Reject images attached to historical User, plain Assistant, tool-round Assistant, or Tool messages
    let sample_img = ImageInput {
        mime_type: "image/png".into(),
        data_base64: png_b64.clone(),
    };
    let mut bad_hist_user = vision_msgs.clone();
    bad_hist_user[0].images = vec![sample_img.clone()];
    assert!(request_body("gpt-4o", &bad_hist_user, true, true).is_err());

    let mut bad_plain_assistant = vision_msgs.clone();
    bad_plain_assistant[1].images = vec![sample_img.clone()];
    assert!(request_body("gpt-4o", &bad_plain_assistant, true, true).is_err());

    let mut bad_tool_assistant = vision_msgs.clone();
    bad_tool_assistant[3].images = vec![sample_img.clone()];
    assert!(request_body("gpt-4o", &bad_tool_assistant, true, true).is_err());

    let mut bad_tool_reply = vision_msgs.clone();
    bad_tool_reply[4].images = vec![sample_img.clone()];
    assert!(request_body("gpt-4o", &bad_tool_reply, true, true).is_err());

    // 4. Reject > 4 images, > 4 MiB single image, > 8 MiB cumulative images, forged magic bytes, and disallowed MIME
    let mut five_imgs = vec![Message::user("五张图")];
    five_imgs[0].images = vec![sample_img.clone(); 5];
    let five_err = request_body("gpt-4o", &five_imgs, true, false).unwrap_err();
    assert_eq!(five_err, "单次提问最多附加 4 张图片。");

    // Single image > 4 MiB (4 MiB + 1 byte)
    let mut over_single = vec![0u8; MAX_SINGLE_IMAGE_BYTES + 1];
    over_single[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut single_msg = vec![Message::user("单张超限")];
    single_msg[0].images = vec![ImageInput {
        mime_type: "image/png".into(),
        data_base64: BASE64_STANDARD.encode(&over_single),
    }];
    let single_err = request_body("gpt-4o", &single_msg, true, false).unwrap_err();
    assert!(single_err.contains("4 MB") && single_err.contains("8 MB"), "{single_err}");

    // Valid 3 MiB PNG succeeds (proving image bytes are budgeted separately from 256 KiB MAX_HISTORY_BYTES)
    let mut valid_3mb = vec![0u8; 3 * 1024 * 1024];
    valid_3mb[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
    let b64_3mb = BASE64_STANDARD.encode(&valid_3mb);
    let mut ok_6mb = vec![Message::user("两张 3MB 图片共 6MB")];
    ok_6mb[0].images = vec![
        ImageInput {
            mime_type: "image/png".into(),
            data_base64: b64_3mb.clone(),
        },
        ImageInput {
            mime_type: "image/png".into(),
            data_base64: b64_3mb.clone(),
        },
    ];
    assert!(request_body("gpt-4o", &ok_6mb, true, false).is_ok());

    // Cumulative 3 * 3 MiB = 9 MiB > 8 MiB fails
    let mut over_total = ok_6mb;
    over_total[0].images.push(ImageInput {
        mime_type: "image/png".into(),
        data_base64: b64_3mb,
    });
    let total_err = request_body("gpt-4o", &over_total, true, false).unwrap_err();
    assert!(total_err.contains("8 MB"), "{total_err}");

    // Disallowed MIME & mismatched/forged magic bytes
    for (bad_mime, bad_b64) in [
        ("image/gif", BASE64_STANDARD.encode(b"GIF89a\x01\x00\x01\x00")),
        ("image/svg+xml", BASE64_STANDARD.encode(b"<svg xmlns='http://www.w3.org/2000/svg'/>")),
        ("image/png", jpeg_b64.clone()),
        ("image/jpeg", png_b64.clone()),
        ("image/webp", BASE64_STANDARD.encode(b"RIFF\x10\x00\x00\x00WAVEfmt ")),
        ("image/png", BASE64_STANDARD.encode(b"NOT_AN_IMAGE_AT_ALL")),
        ("image/png", "%%%not-valid-base64%%%".into()),
        ("image/png", String::new()),
    ] {
        let mut msg = vec![Message::user("校验非法图片")];
        msg[0].images = vec![ImageInput {
            mime_type: bad_mime.into(),
            data_base64: bad_b64,
        }];
        let err = request_body("gpt-4o", &msg, true, false).unwrap_err();
        assert!(err.contains("PNG、JPEG、WebP"), "unexpected error for {bad_mime}: {err}");
    }

    // 5. HTTP 400 / 415 / 422 from non-vision models returns friendly Chinese hint without leaking upstream body
    for status_line in [
        "400 Bad Request",
        "415 Unsupported Media Type",
        "422 Unprocessable Entity",
    ] {
        let resp = format!("HTTP/1.1 {status_line}\r\nContent-Length: 14\r\nConnection: close\r\n\r\nUPSTREAM_ERROR");
        let (url, server) = loopback(move |socket| {
            let _ = socket.write_all(resp.as_bytes());
        });
        let err = tauri::async_runtime::block_on(async {
            open(url, true, CHAT_LIMITS, None).await.err().unwrap()
        });
        assert!(err.contains("支持图片与工具"), "{err}");
        assert!(!err.contains("UPSTREAM_ERROR"));
        server.join().unwrap();
    }

    // 6. open_chat_transport does NOT retransmit on 415 Unsupported Media Type even when enable_tools=true,
    //    while still lazily building fallback_body on 400 Bad Request for vision models that lack tool support
    let (url_415, listener_415) = fixture_listener();
    let server_415 = thread::spawn(move || {
        let (_, first_body) = capture_request(&listener_415, |socket| {
            let _ = socket.write_all(
                b"HTTP/1.1 415 Unsupported Media Type\r\nContent-Length: 14\r\nConnection: close\r\n\r\nUPSTREAM_ERROR",
            );
        });
        // Give client a brief window to confirm no second fallback request is sent
        thread::sleep(Duration::from_millis(40));
        assert_eq!(
            listener_415.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        first_body
    });
    let mut vision_tool_req = vec![Message::user("分析截图")];
    vision_tool_req[0].images = vec![ImageInput {
        mime_type: "image/png".into(),
        data_base64: png_b64.clone(),
    }];
    let initial_body_415 = request_body("llava:latest", &vision_tool_req, true, true).unwrap();
    let err_415 = tauri::async_runtime::block_on(async {
        open_chat_transport(
            &client(false, ProxyMode::Direct).unwrap(),
            url_415,
            None,
            "llava:latest",
            vision_tool_req.clone(),
            initial_body_415,
            true,
            true,
            None,
        )
        .await
        .err()
        .unwrap()
    });
    assert!(err_415.contains("HTTP 415") && err_415.contains("支持图片与工具"), "{err_415}");
    let sent_415: Value = serde_json::from_slice(&server_415.join().unwrap()).unwrap();
    assert!(sent_415.get("tools").is_some());

    let (url_400, listener_400) = fixture_listener();
    let server_400 = thread::spawn(move || {
        let (_, first) = capture_request(&listener_400, |socket| {
            let _ = socket.write_all(
                b"HTTP/1.1 400 Bad Request\r\nContent-Length: 14\r\nConnection: close\r\n\r\nNO_TOOLS_MODEL",
            );
        });
        let (_, second) = capture_request(&listener_400, json_response);
        (first, second)
    });
    let initial_body_400 = request_body("llava:latest", &vision_tool_req, true, true).unwrap();
    let allow_tools_after_fallback = tauri::async_runtime::block_on(async {
        let (transport, allow_tools) = open_chat_transport(
            &client(false, ProxyMode::Direct).unwrap(),
            url_400,
            None,
            "llava:latest",
            vision_tool_req,
            initial_body_400,
            true,
            true,
            None,
        )
        .await
        .unwrap();
        let mut got = String::new();
        transport
            .chat(|text| {
                got.push_str(&text);
                Ok(())
            })
            .await
            .unwrap();
        assert!(got.contains("plain text"));
        allow_tools
    });
    assert!(!allow_tools_after_fallback);
    let (first_raw, second_raw) = server_400.join().unwrap();
    let first_json: Value = serde_json::from_slice(&first_raw).unwrap();
    let second_json: Value = serde_json::from_slice(&second_raw).unwrap();
    assert!(first_json.get("tools").is_some());
    assert!(second_json.get("tools").is_none());
    assert!(second_json["messages"][0]["content"].is_array());
}

#[test]
fn embeddings_transport_reorders_out_of_order_indices_validates_dims_and_scrubs_secrets() {
    let secret_key = "sk-embed-super-secret-token-9988";

    // 1. Out-of-order `data` indices ([1, 0]) are reordered strictly to [0, 1],
    //    request body contains ONLY standard {"model", "input"}, and loopback HTTP forces Direct policy.
    let (mut ok_url, ok_server) = loopback(|socket| {
        let reply = serde_json::json!({
            "object": "list",
            "data": [
                { "object": "embedding", "index": 1, "embedding": [0.0, 3.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
                { "object": "embedding", "index": 0, "embedding": [6.0, 8.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] }
            ],
            "model": "nomic-embed-text"
        });
        let raw = serde_json::to_string(&reply).unwrap();
        let _ = write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{raw}",
            raw.len()
        );
    });
    ok_url.set_path("/v1/embeddings");
    let (https_only, effective_proxy) = effective_transport_policy(&ok_url, ProxyMode::Local);
    assert!(!https_only);
    assert_eq!(effective_proxy, ProxyMode::Direct);

    let inputs = vec!["第一段文本".to_string(), "第二段文本".to_string()];
    let vectors = tauri::async_runtime::block_on(async {
        Transport::embeddings(
            &client(https_only, effective_proxy).unwrap(),
            ok_url,
            Some(secret_key),
            "nomic-embed-text",
            &inputs,
            EMBED_QUERY_LIMITS,
        )
        .await
        .unwrap()
    });
    let (headers, req_body) = ok_server.join().unwrap();
    assert!(headers.starts_with("POST /v1/embeddings HTTP/1.1\r\n"));
    assert!(headers.contains(&format!("authorization: Bearer {secret_key}")));
    let sent_json: Value = serde_json::from_slice(&req_body).unwrap();
    assert_eq!(
        sent_json,
        json!({
            "model": "nomic-embed-text",
            "input": ["第一段文本", "第二段文本"]
        })
    );
    assert_eq!(vectors.len(), 2);
    assert_eq!(vectors[0], vec![6.0, 8.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
    assert_eq!(vectors[1], vec![0.0, 3.0, 4.0, 0.0, 0.0, 0.0, 0.0, 0.0]);

    // Verify L2 normalization via knowledge store helper
    let (dims, blob) = crate::ai_assistant_knowledge::normalize_and_encode_embedding(&vectors[0]).unwrap();
    assert_eq!(dims, 8);
    assert_eq!(blob.len(), 32);
    assert!((f32::from_le_bytes(blob[0..4].try_into().unwrap()) - 0.6).abs() < 1e-5);
    assert!((f32::from_le_bytes(blob[4..8].try_into().unwrap()) - 0.8).abs() < 1e-5);

    // 2. HTTP 500 error (even when upstream body echoes API key & internal details) never leaks key or body
    let err_500_payload = format!("{{\"error\":\"upstream crash with key {secret_key} INTERNAL_TRACE\"}}");
    let (mut url_500, server_500) = loopback(move |socket| {
        let _ = write!(
            socket,
            "HTTP/1.1 500 Internal Server Error\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{err_500_payload}",
            err_500_payload.len()
        );
    });
    url_500.set_path("/v1/embeddings");
    let err_500 = tauri::async_runtime::block_on(async {
        Transport::embeddings(
            &client(false, ProxyMode::Direct).unwrap(),
            url_500,
            Some(secret_key),
            "nomic-embed-text",
            &inputs[..1],
            EMBED_QUERY_LIMITS,
        )
        .await
        .unwrap_err()
    });
    assert!(err_500.contains("HTTP 500"), "{err_500}");
    assert!(!err_500.contains(secret_key));
    assert!(!err_500.contains("INTERNAL_TRACE"));
    server_500.join().unwrap();

    // 3. Mismatched dimensions within the same batch are rejected safely without leaking key
    let (mut url_mismatch, server_mismatch) = loopback(|socket| {
        let reply = serde_json::json!({
            "data": [
                { "index": 0, "embedding": [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
                { "index": 1, "embedding": [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] }
            ]
        });
        let raw = serde_json::to_string(&reply).unwrap();
        let _ = write!(
            socket,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{raw}",
            raw.len()
        );
    });
    url_mismatch.set_path("/v1/embeddings");
    let err_dim = tauri::async_runtime::block_on(async {
        Transport::embeddings(
            &client(false, ProxyMode::Direct).unwrap(),
            url_mismatch,
            Some(secret_key),
            "nomic-embed-text",
            &inputs,
            EMBED_INDEX_LIMITS,
        )
        .await
        .unwrap_err()
    });
    assert!(err_dim.contains("维度不一致"), "{err_dim}");
    assert!(!err_dim.contains(secret_key));
    server_mismatch.join().unwrap();

    // Verify wire::scrub redacts >= 12-byte keys without corrupting normal prompts on short placeholder keys (e.g. "http" / "ollama")
    let msg_404 = "向量服务返回 HTTP 404（http://127.0.0.1:11434）。请核对服务是否支持 /embeddings 接口。".to_string();
    assert_eq!(wire::scrub(msg_404.clone(), Some("http")), msg_404);
    assert_eq!(wire::scrub(msg_404.clone(), Some("ollama")), msg_404);
    assert_eq!(
        wire::scrub(format!("failed auth: {secret_key}"), Some(secret_key)),
        "failed auth: [REDACTED]"
    );
}
