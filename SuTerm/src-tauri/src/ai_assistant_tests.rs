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
