use super::*;
use crate::compaction::build_deterministic_compaction_summary;
use crate::context::ContinuationData;
use crate::credentials::MemorySecretStore;
use crate::tools::{BoxToolFuture, PreparedAction, ToolExecutionOutput, ToolSpec};
use serde_json::{json, Value};
use std::sync::atomic::AtomicUsize;
use std::time::Duration;
use sudex_protocol::{
    CompactThreadInput, FetchProviderModelsInput, FilePreviewResult, McpApprovalPolicy,
    McpTransportKind, ModelOption, ReadFilePreviewInput, RevertFileInput, SaveMcpServerInput,
    SavePromptPresetInput, SaveProviderInput, SearchStrategy, SetWorkspaceInput,
    TestProviderDraftInput, UndoTurnInput, WireProtocol, WorkspaceInfo,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Debug, Clone)]
struct RecordedHttpRequest {
    path: String,
    headers: HashMap<String, String>,
    body: Value,
}

async fn read_http_request(stream: &mut TcpStream) -> RecordedHttpRequest {
    let mut buf = Vec::new();
    let mut temp = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut temp).await.unwrap();
        assert!(n > 0, "unexpected EOF while reading HTTP headers");
        buf.extend_from_slice(&temp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let header_str = std::str::from_utf8(&buf[..header_end]).unwrap();
    let mut lines = header_str.split("\r\n");
    let req_line = lines.next().unwrap_or("");
    let path = req_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();

    let mut headers = HashMap::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_length = val.parse().unwrap_or(0);
            }
            headers.insert(key, val);
        }
    }

    while buf.len() < header_end + content_length {
        let n = stream.read(&mut temp).await.unwrap();
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&temp[..n]);
    }

    let body_bytes = &buf[header_end..header_end + content_length];
    let body: Value = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);
    RecordedHttpRequest {
        path,
        headers,
        body,
    }
}

async fn write_sse_headers(stream: &mut TcpStream) {
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        )
        .await
        .unwrap();
    stream.flush().await.unwrap();
}

struct CountingToolProvider {
    prepare_calls: AtomicUsize,
    execute_calls: AtomicUsize,
}

impl CountingToolProvider {
    fn new() -> Self {
        Self {
            prepare_calls: AtomicUsize::new(0),
            execute_calls: AtomicUsize::new(0),
        }
    }
}

impl ToolProvider for CountingToolProvider {
    fn tools(&self) -> Vec<ToolSpec> {
        vec![ToolSpec {
            name: "inspect_nginx".into(),
            description: "Inspect nginx config".into(),
            input_schema: json!({
                "type": "object",
                "properties": { "path": { "type": "string" } },
                "required": ["path"]
            }),
        }]
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
        self.prepare_calls.fetch_add(1, Ordering::SeqCst);
        let target = call
            .arguments
            .get("path")
            .and_then(Value::as_str)
            .unwrap_or("unknown")
            .to_string();
        Box::pin(async move {
            Ok(PreparedAction {
                verb: "读取配置".into(),
                target_label: target,
                detail: None,
                requires_approval: false,
                approval_category: None,
                approval_title: None,
                approval_steps: Vec::new(),
                plan_digest: None,
                diff_preview: None,
            })
        })
    }

    fn execute<'a>(
        &'a self,
        _call: &'a ToolCallRequest,
        _permit: ExecutionPermit,
        _cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        self.execute_calls.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {
            Ok(ToolExecutionOutput {
                operation_id: None,
                state: OperationState::Succeeded,
                output_text: "server { listen 443 ssl; }".into(),
                detail: Some("已完成配置读取".into()),
                diff_preview: None,
                exit_code: None,
                artifact_ref: None,
            })
        })
    }

    fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
        Box::pin(async { Ok(OperationState::Succeeded) })
    }

    fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn test_1_split_tcp_chunks_chinese_utf8_streaming_zero_garbled_chars() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let _req = read_http_request(&mut sock).await;
        write_sse_headers(&mut sock).await;

        let event_1 = "data: {\"choices\":[{\"delta\":{\"content\":\"证书网关端口核验正常\"}}]}\n\n";
        let raw = event_1.as_bytes();
        // Find the 3-byte UTF-8 sequence of '证' (0xE8, 0xAF, 0x81) and split 1 + 2 bytes across TCP flushes!
        let zheng_pos = raw.windows(3).position(|w| w == "证".as_bytes()).unwrap();
        let split_at_1 = zheng_pos + 1;
        // Also split '端' (3 bytes) 2 + 1 bytes across another boundary!
        let duan_pos = raw.windows(3).position(|w| w == "端".as_bytes()).unwrap();
        let split_at_2 = duan_pos + 2;

        sock.write_all(&raw[..split_at_1]).await.unwrap();
        sock.flush().await.unwrap();
        tokio::time::sleep(Duration::from_millis(12)).await;

        sock.write_all(&raw[split_at_1..split_at_2]).await.unwrap();
        sock.flush().await.unwrap();
        tokio::time::sleep(Duration::from_millis(12)).await;

        sock.write_all(&raw[split_at_2..]).await.unwrap();
        sock.write_all(b"data: [DONE]\n\n").await.unwrap();
        sock.flush().await.unwrap();
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("local-split".into()),
            name: "Local Split SSE".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "qwen-local".into(),
                label: "Qwen Local".into(),
            }],
            default_model: "qwen-local".into(),
            capabilities: None,
        })
        .unwrap();

    let thread = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: Some("D:\\SuMeshing".into()),
            provider_id: Some(p.id),
            model_id: Some("qwen-local".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-utf8-1".into(),
            text: "请检查证书状态".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn to start");
    };

    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);
    server.await.unwrap();

    let snap = rt.open_thread(&thread.id).unwrap();
    let assistant_texts: Vec<&str> = snap
        .items
        .iter()
        .filter_map(|it| match it {
            ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(assistant_texts, vec!["证书网关端口核验正常"]);
    assert!(!assistant_texts[0].contains('\u{FFFD}'));
}

#[test]
fn legacy_anthropic_continuation_keeps_its_signed_block_shape() {
    let legacy = json!({"thinking": " preserved\n", "signature": "sig+/="});
    let stored: ContinuationData = serde_json::from_value(json!({
        "anthropicThinking": [legacy]
    }))
    .unwrap();
    assert_eq!(
        serde_json::to_value(stored).unwrap()["anthropicThinking"],
        json!([legacy])
    );
}

#[tokio::test]
async fn anthropic_replays_private_blocks_in_order_only_in_the_originating_segment() {
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let models = ["claude-sonnet-4-5", "claude-opus-4-5"];
    let provider = rt
        .save_provider(SaveProviderInput {
            id: Some("private-blocks".into()),
            name: "Claude mock".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{}/v1/messages", listener.local_addr().unwrap()),
            api_key: None,
            clear_api_key: false,
            capabilities: None,
            models: models
                .iter()
                .map(|m| ModelOption {
                    id: (*m).into(),
                    label: (*m).into(),
                })
                .collect(),
            default_model: models[0].into(),
        })
        .unwrap();
    let thread = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(provider.id.clone()),
            ..Default::default()
        })
        .unwrap();
    let server = tokio::spawn(async move {
        let mut requests = Vec::new();
        for step in 0..4 {
            let (mut sock, _) = listener.accept().await.unwrap();
            requests.push(read_http_request(&mut sock).await.body);
            if step == 0 {
                write_sse_headers(&mut sock).await;
                for event in [
                    json!({"type":"message_start","message":{"id":"msg1"}}),
                    json!({"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}),
                    json!({"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先核对计划"}}),
                    json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig+/"}}),
                    json!({"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"="}}),
                    json!({"type":"content_block_stop","index":0}),
                    json!({"type":"content_block_start","index":1,"content_block":{"type":"redacted_thinking","data":"streamCipher+/="}}),
                    json!({"type":"content_block_stop","index":1}),
                    json!({"type":"content_block_start","index":2,"content_block":{"type":"thinking","thinking":"","signature":"sigOnly"}}),
                    json!({"type":"content_block_stop","index":2}),
                    json!({"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"plan","name":"todo_write","input":{}}}),
                    json!({"type":"content_block_delta","index":3,"delta":{"type":"input_json_delta","partial_json":"{\"todos\":[]}"}}),
                    json!({"type":"content_block_stop","index":3}),
                    json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}),
                    json!({"type":"message_stop"}),
                ] {
                    sock.write_all(format!("data: {event}\n\n").as_bytes())
                        .await
                        .unwrap();
                }
            } else {
                let mut blocks = Vec::new();
                if step == 1 {
                    blocks.push(json!({"type":"redacted_thinking","data":"jsonCipher+/="}));
                    blocks.push(
                        json!({"type":"thinking","thinking":"计划已核对","signature":"sigJSON"}),
                    );
                }
                blocks.push(json!({"type":"text","text":"已完成核对"}));
                let body = json!({"type":"message","id":format!("msg{step}-end"),
                    "role":"assistant","content":blocks,"stop_reason":"end_turn"})
                .to_string();
                sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
            }
        }
        requests
    });

    assert_eq!(
        run_mock_turn(&rt, &thread.id, "核对计划").await,
        TurnStatus::Completed
    );
    let snapshot = rt.open_thread(&thread.id).unwrap();
    let reasoning: Vec<_> = snapshot
        .items
        .iter()
        .filter_map(|item| match item {
            ConversationItem::AssistantMessage { reasoning_text, .. } => reasoning_text.as_deref(),
            _ => None,
        })
        .collect();
    assert_eq!(reasoning, ["先核对计划", "计划已核对"]);
    for cipher in ["streamCipher", "jsonCipher"] {
        assert!(!serde_json::to_string(&snapshot.items)
            .unwrap()
            .contains(cipher));
        assert!(rt.search_history(cipher).unwrap().hits.is_empty());
    }
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "在同一段继续").await,
        TurnStatus::Completed
    );
    rt.select_model(SelectModelInput {
        thread_id: thread.id.clone(),
        provider_id: provider.id,
        model_id: models[1].into(),
        reasoning_effort: None,
        approval_mode: None,
    })
    .unwrap();
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "切换模型继续").await,
        TurnStatus::Completed
    );
    let requests = server.await.unwrap();
    let tool_step = &requests[1]["messages"][1]["content"];
    assert_eq!(
        tool_step,
        &json!([
            {"type":"thinking","thinking":"先核对计划","signature":"sig+/="},
            {"type":"redacted_thinking","data":"streamCipher+/="},
            {"type":"thinking","thinking":"","signature":"sigOnly"},
            {"type":"tool_use","id":"plan","name":"todo_write","input":{"todos":[]}}
        ])
    );
    assert_eq!(
        requests[1]["messages"][2]["content"][0]["tool_use_id"],
        "plan"
    );
    assert_eq!(
        requests[2]["messages"][3]["content"],
        json!([
            {"type":"redacted_thinking","data":"jsonCipher+/="},
            {"type":"thinking","thinking":"计划已核对","signature":"sigJSON"},
            {"type":"text","text":"已完成核对"}
        ])
    );
    let switched = requests[3].to_string();
    assert!(switched.contains("已完成核对"));
    for private in [
        "streamCipher",
        "jsonCipher",
        "sig+/=",
        "sigOnly",
        "sigJSON",
        "redacted_thinking",
    ] {
        assert!(!switched.contains(private));
    }
}

#[tokio::test]
async fn test_2_claude_gpt_deepseek_claude_cross_protocol_multi_turn_switching() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
    let captured_clone = Arc::clone(&captured);

    let server = tokio::spawn(async move {
        // Turn 1: Claude (with signed thinking block)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_1\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\",\"signature\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Claude私密签名思考内容\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig_claude_secret_001\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"第一轮来自Claude的架构建议。\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }

        // Turn 2: OpenAI Responses (switched from Claude -> GPT)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"第二轮来自GPT的补充方案。\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }

        // Turn 3: DeepSeek Chat Completions (switched from GPT -> DeepSeek)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"DeepSeek内部推理不外泄\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"第三轮来自DeepSeek的压测参数。\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }

        // Turn 4: Switched BACK to Claude after GPT & DeepSeek spoke!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_4\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"第四轮回到Claude完成最终收敛。\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

    let claude = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-claude".into()),
            name: "Claude Mock".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{addr}/v1/messages"),
            api_key: Some("sk-ant-mock".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "claude-sonnet-4-5".into(),
                label: "Claude Sonnet 4.5".into(),
            }],
            default_model: "claude-sonnet-4-5".into(),
            capabilities: None,
        })
        .unwrap();

    let gpt = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-openai".into()),
            name: "OpenAI Mock".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1/responses"),
            api_key: Some("sk-oai-mock".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let deepseek = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-deepseek".into()),
            name: "DeepSeek Mock".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: Some("sk-ds-mock".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "deepseek-chat".into(),
                label: "DeepSeek V3".into(),
            }],
            default_model: "deepseek-chat".into(),
            capabilities: None,
        })
        .unwrap();

    let thread = rt
        .create_thread(CreateThreadInput {
            title: Some("多协议连续切换联调".into()),
            scope_label: None,
            provider_id: Some(claude.id.clone()),
            model_id: Some("claude-sonnet-4-5".into()),
            ..Default::default()
        })
        .unwrap();

    // Turn 1: Claude
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "c1".into(),
            text: "第一问：请给出网关架构草案".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

    // Switch to GPT
    let sw1 = rt
        .select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: gpt.id.clone(),
            model_id: "gpt-5.4".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();
    assert!(sw1.applied_immediately);

    // Turn 2: GPT
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "c2".into(),
            text: "第二问：请补充高可用故障切换".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

    // Switch to DeepSeek
    rt.select_model(SelectModelInput {
        thread_id: thread.id.clone(),
        provider_id: deepseek.id.clone(),
        model_id: "deepseek-chat".into(),
        reasoning_effort: None,
        approval_mode: None,
    })
    .unwrap();

    // Turn 3: DeepSeek
    let StartTurnOutcome::Started { turn: t3, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "c3".into(),
            text: "第三问：给出连接池压测阈值".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

    // Switch BACK to Claude
    rt.select_model(SelectModelInput {
        thread_id: thread.id.clone(),
        provider_id: claude.id.clone(),
        model_id: "claude-sonnet-4-5".into(),
        reasoning_effort: None,
        approval_mode: None,
    })
    .unwrap();

    // Turn 4: Claude again
    let StartTurnOutcome::Started { turn: t4, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "c4".into(),
            text: "第四问：汇总三轮结论".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t4.id).await.unwrap().status, TurnStatus::Completed);
    server.await.unwrap();

    let requests = captured.lock().unwrap();
    assert_eq!(requests.len(), 4);

    // Verify Turn 1..4 request paths and headers
    assert_eq!(requests[0].path, "/v1/messages");
    assert_eq!(requests[1].path, "/v1/responses");
    assert_eq!(requests[2].path, "/v1/chat/completions");
    assert_eq!(requests[3].path, "/v1/messages");
    assert_eq!(requests[0].headers.get("x-api-key").map(String::as_str), Some("sk-ant-mock"));
    assert_eq!(
        requests[0].headers.get("anthropic-version").map(String::as_str),
        Some("2023-06-01")
    );

    // Verify Turn 2 (GPT): contains portable history, NO Anthropic thinking/signature, NO previous_response_id
    let gpt_body_str = serde_json::to_string(&requests[1].body).unwrap();
    assert!(gpt_body_str.contains("第一轮来自Claude的架构建议。"));
    assert!(!gpt_body_str.contains("Claude私密签名思考内容"));
    assert!(!gpt_body_str.contains("sig_claude_secret_001"));
    assert!(requests[1].body.get("previous_response_id").is_none());

    // Verify Turn 3 (DeepSeek): contains portable history from Claude & GPT, NO previous_response_id, NO thinking
    let ds_body_str = serde_json::to_string(&requests[2].body).unwrap();
    assert!(ds_body_str.contains("第一轮来自Claude的架构建议。"));
    assert!(ds_body_str.contains("第二轮来自GPT的补充方案。"));
    assert!(!ds_body_str.contains("previous_response_id"));
    assert!(!ds_body_str.contains("resp_openai_002"));
    assert!(!ds_body_str.contains("Claude私密签名思考内容"));

    // Verify Turn 4 (Back to Claude): new segment after foreign turns -> NO stale Turn 1 thinking block, valid alternating roles!
    let claude4_str = serde_json::to_string(&requests[3].body).unwrap();
    assert!(claude4_str.contains("第三轮来自DeepSeek的压测参数。"));
    assert!(!claude4_str.contains("Claude私密签名思考内容"));
    assert!(!claude4_str.contains("sig_claude_secret_001"));
    assert!(!claude4_str.contains("DeepSeek内部推理不外泄"));
    let msgs = requests[3].body["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 7); // U1, A1, U2, A2, U3, A3, U4
    for (idx, m) in msgs.iter().enumerate() {
        let expected_role = if idx % 2 == 0 { "user" } else { "assistant" };
        assert_eq!(m["role"].as_str(), Some(expected_role));
    }

    // Verify portable items in final ThreadSnapshot are 100% preserved
    let final_snap = rt.open_thread(&thread.id).unwrap();
    let assistant_replies: Vec<&str> = final_snap
        .items
        .iter()
        .filter_map(|it| match it {
            ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(
        assistant_replies,
        vec![
            "第一轮来自Claude的架构建议。",
            "第二轮来自GPT的补充方案。",
            "第三轮来自DeepSeek的压测参数。",
            "第四轮回到Claude完成最终收敛。",
        ]
    );
}

#[tokio::test]
async fn test_3_truncated_tool_json_never_executes_and_user_interrupt_cleanly_stops() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Request 1: Tool call arguments cut off mid-JSON without [DONE] or finish_reason
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let partial_tool = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_half\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf\"}}]}}]}\n\n";
            sock.write_all(partial_tool.as_bytes()).await.unwrap();
            sock.flush().await.unwrap();
            // Drop TCP socket abruptly!
        }

        // Request 2: Slow stream cancelled mid-way by user interrupt_turn + pending model switch
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            sock.write_all(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\xAD\xA3\xE5\x9C\xA8\xE8\xBE\x93\xE5\x87\xBA\xE5\x89\x8D\xE5\x8D\x8A\xE6\xAE\xB5\"}}]}\n\n",
            )
            .await
            .unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let tool_counter = Arc::new(CountingToolProvider::new());
    let rt = SuDexRuntime::open_in_memory(
        secrets,
        Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
    )
    .unwrap();

    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("local-tool-mock".into()),
            name: "Local Tool Mock".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![
                ModelOption {
                    id: "m1".into(),
                    label: "Model 1".into(),
                },
                ModelOption {
                    id: "m2".into(),
                    label: "Model 2".into(),
                },
            ],
            default_model: "m1".into(),
            capabilities: None,
        })
        .unwrap();

    let thread = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(p.id.clone()),
            model_id: Some("m1".into()),
            ..Default::default()
        })
        .unwrap();

    // Subtest A: Disconnected mid-JSON tool call
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-trunc-tool".into(),
            text: "读取配置".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    let done_1 = rt.wait_for_turn(&t1.id).await.unwrap();
    assert_eq!(done_1.status, TurnStatus::Interrupted);
    assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
    assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

    // Subtest B: Mid-stream model switch (next-turn pending) + interrupt_turn
    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-cancel".into(),
            text: "开始长输出".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    // Wait until first delta arrives
    loop {
        if let Ok(ev) = rx.recv().await {
            if matches!(ev.payload, RuntimeEventPayload::AssistantDelta { .. }) {
                break;
            }
        }
    }

    // Switch model while turn is still streaming -> pending_model_switch
    let sw = rt
        .select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: p.id.clone(),
            model_id: "m2".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();
    assert!(!sw.applied_immediately);
    assert_eq!(
        sw.snapshot.pending_model_switch.as_ref().map(|s| s.model_id.as_str()),
        Some("m2")
    );

    // Interrupt turn
    rt.interrupt_turn(&thread.id).unwrap();
    let done_2 = rt.wait_for_turn(&t2.id).await.unwrap();
    assert_eq!(done_2.status, TurnStatus::Cancelled);

    let snap = rt.open_thread(&thread.id).unwrap();
    assert_eq!(snap.active_model_id, "m2");
    assert!(snap.pending_model_switch.is_none());
    let last_assistant = snap
        .items
        .iter()
        .rev()
        .find_map(|it| match it {
            ConversationItem::AssistantMessage {
                text,
                streaming,
                interrupted,
                ..
            } => Some((text.as_str(), *streaming, *interrupted)),
            _ => None,
        })
        .unwrap();
    assert_eq!(last_assistant, ("正在输出前半段", false, true));

    server.abort();
}

#[tokio::test]
async fn test_4_crash_recovery_reconciles_running_turns_and_operations_without_replay() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("sudex-crash.sqlite3");
    let secrets = Arc::new(MemorySecretStore::new());

    {
        let mut store = HistoryStore::open(&db_path, secrets.as_ref(), 1_000).unwrap();
        store
            .create_thread(
                "th-1",
                "崩溃恢复测试",
                None,
                None,
                "ollama",
                "qwen2.5-coder:14b",
                "seg-1",
                ReasoningEffort::Auto,
                ApprovalMode::ConfirmWrites,
                None,
                1_000,
            )
            .unwrap();
        store
            .insert_turn(
                &TurnRecord {
                    id: "turn-crash-1".into(),
                    thread_id: "th-1".into(),
                    client_command_id: "cmd-1".into(),
                    provider_id: "ollama".into(),
                    model_id: "qwen2.5-coder:14b".into(),
                    status: TurnStatus::Running,
                    error: None,
                    started_at: 1_010,
                    finished_at: None,
                },
                "seg-1",
            )
            .unwrap();
        store
            .upsert_item(
                "th-1",
                &ConversationItem::AssistantMessage {
                    id: "item-stream-1".into(),
                    turn_id: "turn-crash-1".into(),
                    text: "生成到一半的回复".into(),
                    reasoning_text: None,
                    provider_id: "ollama".into(),
                    model_id: "qwen2.5-coder:14b".into(),
                    streaming: true,
                    interrupted: false,
                    usage: None,
                    created_at: 1_015,
                },
            )
            .unwrap();
        store
            .upsert_item(
                "th-1",
                &ConversationItem::Action {
                    id: "item-act-1".into(),
                    turn_id: "turn-crash-1".into(),
                    assistant_item_id: Some("item-stream-1".into()),
                    tool_call_id: "tc-1".into(),
                    tool_name: None,
                    arguments_json: None,
                    verb: "重启服务".into(),
                    target_label: "nginx.service".into(),
                    detail: Some("正在执行 systemctl reload".into()),
                    output_text: None,
                    diff_preview: None,
                    exit_code: None,
                    state: ActionState::Running,
                    operation_id: Some("op-1".into()),
                    artifact_ref: None,
                    undo_token: None,
                    undone: false,
                    created_at: 1_020,
                },
            )
            .unwrap();
        store
            .upsert_item(
                "th-1",
                &ConversationItem::Approval {
                    id: "item-app-1".into(),
                    turn_id: "turn-crash-1".into(),
                    approval_id: "approval-crash-1".into(),
                    title: "确认修改配置".into(),
                    scope_label: "nginx.conf".into(),
                    steps: vec!["写入配置".into()],
                    plan_digest: "digest-1".into(),
                    diff_preview: None,
                    suggested_prefix: None,
                    decision: None,
                    cancelled: false,
                    created_at: 1_025,
                },
            )
            .unwrap();
        store
            .upsert_operation(
                "op-1",
                "th-1",
                "turn-crash-1",
                "item-act-1",
                OperationState::Running,
                None,
                1_020,
            )
            .unwrap();
    }

    // Reopen via SuDexRuntime — no HTTP server running anywhere, must recover purely locally
    let rt = SuDexRuntime::open(&db_path, secrets, Arc::new(NoopToolProvider)).unwrap();
    let snap = rt.open_thread("th-1").unwrap();
    assert_eq!(snap.turns.len(), 1);
    assert_eq!(snap.turns[0].status, TurnStatus::Interrupted);

    let recovered_msg = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::AssistantMessage {
                id,
                streaming,
                interrupted,
                text,
                ..
            } if id == "item-stream-1" => Some((*streaming, *interrupted, text.as_str())),
            _ => None,
        })
        .unwrap();
    assert_eq!(recovered_msg, (false, true, "生成到一半的回复"));

    let recovered_approval_cancelled = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Approval {
                id,
                decision,
                cancelled,
                ..
            } if id == "item-app-1" => Some((decision.is_none(), *cancelled)),
            _ => None,
        })
        .unwrap();
    assert_eq!(recovered_approval_cancelled, (true, true));

    let recovered_action = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Action {
                id, state, detail, ..
            } if id == "item-act-1" => Some((*state, detail.as_deref().unwrap_or(""))),
            _ => None,
        })
        .unwrap();
    assert_eq!(recovered_action.0, ActionState::Unknown);
    assert!(recovered_action.1.contains("上次运行中断，结果待核实"));
}

#[test]
fn test_5_sqlite_chinese_short_and_long_queries_and_private_continuation_isolation() {
    let secrets = MemorySecretStore::new();
    let mut store = HistoryStore::open_in_memory(&secrets, 10_000).unwrap();

    store
        .create_thread(
            "th-a",
            "网关证书与端口排查",
            Some("SuTerm"),
            None,
            "openai",
            "gpt-5.4",
            "seg-a",
            ReasoningEffort::Auto,
            ApprovalMode::ConfirmWrites,
            None,
            10_000,
        )
        .unwrap();
    store
        .upsert_item(
            "th-a",
            &ConversationItem::UserMessage {
                id: "msg-u1".into(),
                turn_id: "t-1".into(),
                text: "帮我检查反向代理配置以及 443 端口的 TLS 证书有效期".into(),
                context_label: None,
                referenced_files: Vec::new(),
                attachments: Vec::new(),
                text_attachments: Vec::new(),
                created_at: 10_010,
            },
        )
        .unwrap();
    store
        .upsert_item(
            "th-a",
            &ConversationItem::AssistantMessage {
                id: "msg-a1".into(),
                turn_id: "t-1".into(),
                text: "已定位死锁原因：互斥锁顺序反转，同时采样率 100%命中 阈值且包含 user_token_key 字段。".into(),
                reasoning_text: Some("思考过程私有令牌翡翠词绝不可进检索索引".into()),
                provider_id: "openai".into(),
                model_id: "gpt-5.4".into(),
                streaming: false,
                interrupted: false,
                created_at: 10_020,
                usage: None,
            },
        )
        .unwrap();

    // Store private continuation blocks that MUST NEVER appear in search results
    store
        .insert_continuation(&StoredContinuation {
            id: "cont-secret-1".into(),
            thread_id: "th-a".into(),
            turn_id: "t-1".into(),
            assistant_item_id: Some("msg-a1".into()),
            segment_id: "seg-a".into(),
            provider_id: "anthropic".into(),
            endpoint: "https://api.anthropic.com/v1/messages".into(),
            protocol: WireProtocol::AnthropicMessages,
            model_id: "claude-sonnet-4-5".into(),
            adapter_version: ADAPTER_VERSION.into(),
            history_prefix_hash: "abc".into(),
            data: ContinuationData {
                response_id: Some("resp_secret_id".into()),
                reasoning_items: Vec::new(),
                anthropic_thinking: vec![crate::context::AnthropicThinkingBlock::Signed {
                    thinking: "绝密内部签名推理琥珀词".into(),
                    signature: "sig_secret".into(),
                }],
                reasoning_content: Some("绝密思维链珊瑚词".into()),
                ..Default::default()
            },
            created_at: 10_025,
        })
        .unwrap();

    // 1-char Chinese query ("锁") -> SubstringFallback
    let r_1 = store.search_history("锁", 20).unwrap();
    assert_eq!(r_1.match_strategy, SearchStrategy::SubstringFallback);
    assert_eq!(r_1.hits.len(), 1);
    assert_eq!(r_1.hits[0].item_id.as_deref(), Some("msg-a1"));
    assert!(r_1.hits[0].snippet.contains("锁"));

    // 2-char Chinese queries ("证书", "端口") -> SubstringFallback
    let r_2a = store.search_history("证书", 20).unwrap();
    assert_eq!(r_2a.match_strategy, SearchStrategy::SubstringFallback);
    assert_eq!(r_2a.hits[0].item_id.as_deref(), Some("msg-u1"));
    assert!(r_2a.hits[0].snippet.contains("证书"));

    let r_2b = store.search_history("端口", 20).unwrap();
    assert_eq!(r_2b.hits[0].item_id.as_deref(), Some("msg-u1"));

    // 3+ char Chinese query ("反向代理配置") -> Fts5Trigram
    let r_3 = store.search_history("反向代理配置", 20).unwrap();
    assert_eq!(r_3.match_strategy, SearchStrategy::Fts5Trigram);
    assert_eq!(r_3.hits.len(), 1);
    assert_eq!(r_3.hits[0].item_id.as_deref(), Some("msg-u1"));
    assert!(r_3.hits[0].snippet.contains("反向代理配置"));

    // Special characters `%` and `_` must match literally, not as SQL LIKE wildcards
    let r_pct = store.search_history("100%命中", 20).unwrap();
    assert_eq!(r_pct.hits.len(), 1);
    assert_eq!(r_pct.hits[0].item_id.as_deref(), Some("msg-a1"));

    let r_pct_miss = store.search_history("99%命中", 20).unwrap();
    assert!(r_pct_miss.hits.is_empty());

    let r_under = store.search_history("user_token_key", 20).unwrap();
    assert_eq!(r_under.hits.len(), 1);
    assert_eq!(r_under.hits[0].item_id.as_deref(), Some("msg-a1"));

    let r_under_miss = store.search_history("userXtokenYkey", 20).unwrap();
    assert!(r_under_miss.hits.is_empty());

    // Private continuation blocks & reasoning_text must NEVER be searchable
    assert!(store.search_history("琥珀词", 20).unwrap().hits.is_empty());
    assert!(store.search_history("珊瑚词", 20).unwrap().hits.is_empty());
    assert!(store.search_history("翡翠词", 20).unwrap().hits.is_empty());
}

#[tokio::test]
async fn test_6_local_loopback_to_public_provider_requires_one_time_consent() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let _ = read_http_request(&mut sock).await;
        write_sse_headers(&mut sock).await;
        sock.write_all(
            b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\x9C\xAC\xE5\x9C\xB0\xE6\xA8\xA1\xE5\x9E\x8B\xE5\x9B\x9E\xE5\xA4\x8D\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
        )
        .await
        .unwrap();
    });

    let secrets = Arc::new(MemorySecretStore::new());
    secrets.set_api_key("openai", "sk-public-test").unwrap();
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

    let local_ollama = rt
        .save_provider(SaveProviderInput {
            id: Some("ollama".into()),
            name: "Ollama 本地".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "qwen2.5-coder:14b".into(),
                label: "Qwen Local".into(),
            }],
            default_model: "qwen2.5-coder:14b".into(),
            capabilities: None,
        })
        .unwrap();

    let thread = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(local_ollama.id),
            model_id: Some("qwen2.5-coder:14b".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "local-1".into(),
            text: "本地包含内网拓扑说明".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
    server.await.unwrap();

    // Switch to public cloud provider (`openai` -> https://api.openai.com/v1, external_consent_granted == false)
    rt.select_model(SelectModelInput {
        thread_id: thread.id.clone(),
        provider_id: "openai".into(),
        model_id: "gpt-5.4".into(),
        reasoning_effort: None,
        approval_mode: None,
    })
    .unwrap();

    // First attempt MUST block before sending any network traffic!
    let blocked = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "pub-1".into(),
            text: "继续总结拓扑".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap();

    match blocked {
        StartTurnOutcome::DestinationConsentRequired {
            provider_id,
            endpoint,
            ..
        } => {
            assert_eq!(provider_id, "openai");
            assert_eq!(endpoint, "https://api.openai.com/v1");
        }
        other => panic!("expected DestinationConsentRequired, got {other:?}"),
    }

    // Grant consent -> provider flag becomes true
    let granted = rt.grant_external_destination("openai").unwrap();
    assert!(granted.external_consent_granted);
}

#[tokio::test]
async fn test_7_stateless_openai_responses_sends_full_typed_history_and_store_false() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
    let captured_clone = Arc::clone(&captured);

    let server = tokio::spawn(async move {
        // Turn 1: OpenAI Responses via Base URL (`/v1` -> `/v1/responses`)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"首轮GPT回复\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Turn 2: Stateless mode (`store: false`) sends full typed history without `previous_response_id`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"二轮GPT完整上下文回复\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
    let gpt = rt
        .save_provider(SaveProviderInput {
            id: Some("chain-gpt".into()),
            name: "Chain GPT".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: Some("sk-chain".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(gpt.id),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "chain-1".into(),
            text: "第一问".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    rt.wait_for_turn(&t1.id).await.unwrap();

    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "chain-2".into(),
            text: "第二问".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    rt.wait_for_turn(&t2.id).await.unwrap();
    server.await.unwrap();

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs[0].path, "/v1/responses");
    assert_eq!(reqs[1].path, "/v1/responses");
    assert_eq!(reqs[0].body["store"], false);
    assert_eq!(reqs[1].body["store"], false);
    assert!(reqs[0].body["instructions"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(reqs[0].body.get("previous_response_id").is_none());
    assert!(reqs[1].body.get("previous_response_id").is_none());
    let turn2_input = reqs[1].body["input"].as_array().unwrap();
    assert_eq!(turn2_input.len(), 3);
    assert_eq!(turn2_input[0]["content"][0]["type"], "input_text");
    assert_eq!(turn2_input[0]["content"][0]["text"], "第一问");
    assert_eq!(turn2_input[1]["content"][0]["type"], "output_text");
    assert_eq!(turn2_input[1]["content"][0]["text"], "首轮GPT回复");
    assert_eq!(turn2_input[2]["content"][0]["text"], "第二问");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn test_8_concurrent_start_turn_same_and_distinct_command_ids_are_atomic() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Serve two turns total (one for same-cmd test, one for distinct-cmd test)
        for _ in 0..2 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            tokio::time::sleep(Duration::from_millis(80)).await;
            sock.write_all(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            )
            .await
            .unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("conc-local".into()),
            name: "Concurrent Local".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "m1".into(),
                label: "M1".into(),
            }],
            default_model: "m1".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(p.id),
            model_id: Some("m1".into()),
            ..Default::default()
        })
        .unwrap();

    // 1. Two concurrent calls with the EXACT SAME client_command_id -> 1 Started + 1 Deduplicated, 0 SQLite UNIQUE error
    let barrier1 = Arc::new(std::sync::Barrier::new(2));
    let rt_a = Arc::clone(&rt);
    let rt_b = Arc::clone(&rt);
    let th_a = th.id.clone();
    let th_b = th.id.clone();
    let b1_a = Arc::clone(&barrier1);
    let b1_b = Arc::clone(&barrier1);

    let (res_a, res_b) = tokio::join!(
        tokio::task::spawn_blocking(move || {
            b1_a.wait();
            rt_a.start_turn(StartTurnInput {
                thread_id: th_a,
                client_command_id: "same-cmd-1".into(),
                text: "并发同幂等号".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
        }),
        tokio::task::spawn_blocking(move || {
            b1_b.wait();
            rt_b.start_turn(StartTurnInput {
                thread_id: th_b,
                client_command_id: "same-cmd-1".into(),
                text: "并发同幂等号".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
        }),
    );

    let out_a = res_a.unwrap().unwrap();
    let out_b = res_b.unwrap().unwrap();
    let mut started_ids = Vec::new();
    let mut dedup_count = 0;
    for out in [out_a, out_b] {
        match out {
            StartTurnOutcome::Started { turn, .. } => started_ids.push(turn.id),
            StartTurnOutcome::Deduplicated { .. } => dedup_count += 1,
            other => panic!("unexpected outcome: {other:?}"),
        }
    }
    assert_eq!(started_ids.len(), 1);
    assert_eq!(dedup_count, 1);
    assert_eq!(
        rt.wait_for_turn(&started_ids[0]).await.unwrap().status,
        TurnStatus::Completed
    );

    // 2. Two concurrent calls with DIFFERENT client_command_ids -> 1 Started + 1 busy Err, 0 double-turn
    let barrier2 = Arc::new(std::sync::Barrier::new(2));
    let rt_c = Arc::clone(&rt);
    let rt_d = Arc::clone(&rt);
    let th_c = th.id.clone();
    let th_d = th.id.clone();
    let b2_c = Arc::clone(&barrier2);
    let b2_d = Arc::clone(&barrier2);

    let (res_c, res_d) = tokio::join!(
        tokio::task::spawn_blocking(move || {
            b2_c.wait();
            rt_c.start_turn(StartTurnInput {
                thread_id: th_c,
                client_command_id: "diff-cmd-1".into(),
                text: "请求 A".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
        }),
        tokio::task::spawn_blocking(move || {
            b2_d.wait();
            rt_d.start_turn(StartTurnInput {
                thread_id: th_d,
                client_command_id: "diff-cmd-2".into(),
                text: "请求 B".into(),
                context_label: None,
                reasoning_effort: None,
                approval_mode: None,
                ..Default::default()
            })
        }),
    );

    let out_c = res_c.unwrap();
    let out_d = res_d.unwrap();
    assert_eq!(usize::from(out_c.is_ok()) + usize::from(out_d.is_ok()), 1);
    assert_eq!(usize::from(out_c.is_err()) + usize::from(out_d.is_err()), 1);

    let winning_turn = match (out_c, out_d) {
        (Ok(StartTurnOutcome::Started { turn, .. }), Err(msg))
        | (Err(msg), Ok(StartTurnOutcome::Started { turn, .. })) => {
            assert!(msg.contains("当前对话正在生成中"));
            turn
        }
        other => panic!("expected 1 Started and 1 busy Err, got {other:?}"),
    };

    assert_eq!(
        rt.wait_for_turn(&winning_turn.id).await.unwrap().status,
        TurnStatus::Completed
    );
    let snap = rt.open_thread(&th.id).unwrap();
    assert_eq!(snap.turns.len(), 2);
    server.await.unwrap();
}

#[tokio::test]
async fn test_9_openai_responses_tool_turn_clears_unclosed_response_id_and_preserves_action_in_next_turn() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
    let captured_clone = Arc::clone(&captured);

    let server = tokio::spawn(async move {
        // Turn 1 Step 1: OpenAI Responses emits a function_call -> executed locally into ConversationItem::Action
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"in_progress\"}}\n\n",
                "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"\"}}\n\n",
                "event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_1\",\"delta\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}\n\n",
                "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Turn 1 Step 2: Multi-step loop feeds function_call + function_call_output back to close the tool turn
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"in_progress\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"配置已读取：监听 443 SSL。\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Turn 2: Next user turn MUST NOT pass bare previous_response_id and MUST preserve aligned tool history
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"in_progress\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"已结合配置给出优化方案。\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let tool_counter = Arc::new(CountingToolProvider::new());
    let rt = SuDexRuntime::open_in_memory(
        secrets,
        Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
    )
    .unwrap();

    let gpt = rt
        .save_provider(SaveProviderInput {
            id: Some("oai-tool".into()),
            name: "OpenAI Tool".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1/responses"),
            api_key: Some("sk-oai".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(gpt.id),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "oai-t1".into(),
            text: "检查 app.conf".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
    assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 1);

    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "oai-t2".into(),
            text: "现在根据结果分析".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
    server.await.unwrap();

    let reqs = captured.lock().unwrap();
    assert_eq!(reqs.len(), 3);
    assert!(reqs[1].body.get("previous_response_id").is_none());
    let step2_input_str = serde_json::to_string(&reqs[1].body["input"]).unwrap();
    assert!(step2_input_str.contains("function_call_output"));
    assert!(step2_input_str.contains("listen 443 ssl"));

    assert!(reqs[2].body.get("previous_response_id").is_none());
    let turn2_body_str = serde_json::to_string(&reqs[2].body["input"]).unwrap();
    assert!(turn2_body_str.contains("/etc/nginx/conf.d/app.conf"));
    assert!(turn2_body_str.contains("listen 443 ssl"));
}

#[test]
fn overwriting_streamed_text_with_a_notice_clears_its_fts_entry() {
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let thread = rt.create_thread(CreateThreadInput::default()).unwrap();
    let mut state = rt.state.lock().unwrap();
    let item = ConversationItem::AssistantMessage {
        id: "draft".into(),
        turn_id: "turn".into(),
        text: "discarded-draft-key".into(),
        provider_id: thread.active_provider_id,
        model_id: thread.active_model_id,
        reasoning_text: None,
        streaming: true,
        interrupted: false,
        usage: None,
        created_at: 1,
    };
    state.store.upsert_item(&thread.id, &item).unwrap();
    assert_eq!(
        state
            .store
            .search_history("discarded-draft-key", 5)
            .unwrap()
            .hits
            .len(),
        1
    );
    let notice = ConversationItem::SystemNotice {
        id: item.id().into(),
        turn_id: Some("turn".into()),
        text: "[输出长度复验] 重试".into(),
        tone: NoticeTone::Warning,
        created_at: 1,
    };
    state.store.upsert_item(&thread.id, &notice).unwrap();
    assert!(state
        .store
        .search_history("discarded-draft-key", 5)
        .unwrap()
        .hits
        .is_empty());
}

#[tokio::test]
async fn test_10_truncated_finish_reason_length_and_anthropic_max_tokens_never_execute_tools() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // 1. Chat Completions with finish_reason: "length" and empty/partial tool_calls
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"partial reply\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_len\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"\"}}]},\"finish_reason\":\"length\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            assert!(req.body["messages"].to_string().contains(context::LENGTH_REMINDER));
            write_sse_headers(&mut sock).await;
            sock.write_all(b"data: {\"choices\":[{\"delta\":{\"content\":\"done\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n").await.unwrap();
        }
        // A second length limit ends the turn.
        for _ in 0..2 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_trunc_1\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_trunc\",\"name\":\"inspect_nginx\",\"input\":{}}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let tool_counter = Arc::new(CountingToolProvider::new());
    let rt = SuDexRuntime::open_in_memory(
        secrets,
        Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
    )
    .unwrap();

    let chat_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("trunc-chat".into()),
            name: "Trunc Chat".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "m1".into(),
                label: "M1".into(),
            }],
            default_model: "m1".into(),
            capabilities: None,
        })
        .unwrap();

    let ant_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("trunc-ant".into()),
            name: "Trunc Anthropic".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{addr}/v1/messages"),
            api_key: Some("sk-ant".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "claude-sonnet-4-5".into(),
                label: "Claude".into(),
            }],
            default_model: "claude-sonnet-4-5".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(chat_prov.id),
            model_id: Some("m1".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "len-1".into(),
            text: "触发 length 截断".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(
        rt.wait_for_turn(&t1.id).await.unwrap().status,
        TurnStatus::Completed
    );
    assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
    assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

    let recovered = rt.open_thread(&th.id).unwrap();
    let assistants: Vec<_> = recovered.items.iter().filter_map(|item| match item {
        ConversationItem::AssistantMessage { text, interrupted, streaming, .. } =>
            Some((text.as_str(), *interrupted, *streaming)),
        _ => None,
    }).collect();
    assert_eq!(assistants, [("done", false, false)]);
    assert_eq!(recovered.items.iter().filter(|item| matches!(item,
        ConversationItem::SystemNotice { text, .. } if text.starts_with(context::LENGTH_REMINDER))).count(), 1);

    rt.select_model(SelectModelInput {
        thread_id: th.id.clone(),
        provider_id: ant_prov.id,
        model_id: "claude-sonnet-4-5".into(),
        reasoning_effort: None,
        approval_mode: None,
    })
    .unwrap();

    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "max-tok-1".into(),
            text: "触发 max_tokens 截断".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(
        rt.wait_for_turn(&t2.id).await.unwrap().status,
        TurnStatus::Interrupted
    );
    assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
    assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

    let stopped = rt.open_thread(&th.id).unwrap();
    assert_eq!(stopped.items.iter().filter(|item| matches!(item,
        ConversationItem::AssistantMessage { interrupted: true, .. })).count(), 1);

    server.await.unwrap();
}

#[tokio::test]
async fn test_11_interrupt_during_approval_cancels_approval_and_sibling_tools_and_blocks_workspace_switch() {
    struct ApprovalMockToolProvider;

    impl ToolProvider for ApprovalMockToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            vec![ToolSpec {
                name: "file_edit".into(),
                description: "Edit file".into(),
                input_schema: json!({"type": "object"}),
            }]
        }

        fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
            Ok(WorkspaceInfo {
                root_path,
                display_name: Some("MockWS".into()),
                is_git_repo: true,
                git_branch: None,
                has_sukit_skill: false,
                has_sukit_checker: false,
                recent_workspaces: Vec::new(),
            })
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            let target = call
                .arguments
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            Box::pin(async move {
                Ok(PreparedAction {
                    verb: "修改文件".into(),
                    target_label: target.clone(),
                    detail: Some("+1 / -0 行".into()),
                    requires_approval: true,
                    approval_category: Some("file_edit".into()),
                    approval_title: Some(format!("确认修改 {target}")),
                    approval_steps: vec![format!("写入 {target}")],
                    plan_digest: Some("digest-fixed".into()),
                    diff_preview: Some("@@ -1 +1,2 @@".into()),
                })
            })
        }

        fn execute<'a>(
            &'a self,
            _call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            Box::pin(async {
                panic!("execute must never run when turn is interrupted at approval");
            })
        }

        fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Unknown) })
        }

        fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Turn 1: emits TWO parallel file_edit calls -> first pauses at Approval -> interrupted!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_app_cancel\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_1\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"a.tsx\\\"}\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_2\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"b.tsx\\\"}\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Turn 2: after interrupt_turn, user can immediately send a fresh prompt cleanly!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let msgs = req.body["messages"].as_array().unwrap();
            // Both cancelled tool_use calls from Turn 1 are closed with is_error=true tool_results!
            assert_eq!(msgs[1]["role"], "assistant");
            assert_eq!(msgs[1]["content"].as_array().unwrap().len(), 2);
            assert_eq!(msgs[2]["role"], "user");
            assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
            assert_eq!(msgs[2]["content"][0]["is_error"], true);
            assert_eq!(msgs[2]["content"][1]["type"], "tool_result");
            assert_eq!(msgs[2]["content"][1]["is_error"], true);

            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_next_ok\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"已恢复正常对话。\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(
        secrets,
        Some(Arc::new(ApprovalMockToolProvider) as Arc<dyn ToolProvider>),
    )
    .unwrap();

    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("ant-cancel-test".into()),
            name: "Claude Cancel Test".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{addr}/v1/messages"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "claude".into(),
                label: "Claude".into(),
            }],
            default_model: "claude".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(p.id),
            model_id: Some("claude".into()),
            ..Default::default()
        })
        .unwrap();

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-app-cancel-1".into(),
            text: "同时编辑两个文件".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    // Wait until first Approval item arrives
    loop {
        let ev = rx.recv().await.unwrap();
        if matches!(
            ev.payload,
            RuntimeEventPayload::ItemUpserted {
                item: ConversationItem::Approval {
                    decision: None,
                    cancelled: false,
                    ..
                }
            }
        ) {
            break;
        }
    }

    // Switching workspace while turn is awaiting approval MUST be blocked (P1-2)!
    let other_workspace = tempfile::tempdir().unwrap();
    let ws_switch_err = rt
        .set_workspace(SetWorkspaceInput {
            root_path: Some(other_workspace.path().to_string_lossy().into_owned()),
        })
        .unwrap_err();
    assert!(ws_switch_err.contains("等待审批") || ws_switch_err.contains("正在运行"));

    // Click Stop (`interrupt_turn`) while awaiting approval (P0-1)!
    rt.interrupt_turn(&th.id).unwrap();
    let finished_t1 = rt.wait_for_turn(&t1.id).await.unwrap();
    assert_eq!(finished_t1.status, TurnStatus::Cancelled);

    let snap_after_cancel = rt.open_thread(&th.id).unwrap();
    // Approval must be marked cancelled=true!
    let app_cancelled = snap_after_cancel
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Approval {
                decision,
                cancelled,
                ..
            } => Some((decision.is_none(), *cancelled)),
            _ => None,
        })
        .unwrap();
    assert_eq!(app_cancelled, (true, true));

    // Both tu_1 and tu_2 Actions must be Cancelled!
    let cancelled_actions: Vec<_> = snap_after_cancel
        .items
        .iter()
        .filter(|it| {
            matches!(
                it,
                ConversationItem::Action {
                    state: ActionState::Cancelled,
                    ..
                }
            )
        })
        .collect();
    assert_eq!(cancelled_actions.len(), 2);

    // Workspace switch now succeeds once turn is stopped!
    rt.set_workspace(SetWorkspaceInput {
        root_path: Some("D:\\CleanWorkspace".into()),
    })
    .unwrap();

    // Next user turn immediately starts and completes cleanly with 0 protocol errors!
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-app-cancel-2".into(),
            text: "继续对话".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    let finished_t2 = rt.wait_for_turn(&t2.id).await.unwrap();
    if let Err(join_err) = server.await {
        panic!("mock server panicked: {join_err:?} | t2 error: {:?}", finished_t2.error);
    }
    assert_eq!(
        finished_t2.status,
        TurnStatus::Completed,
        "t2 error: {:?}",
        finished_t2.error
    );
}

#[tokio::test]
async fn test_12_http_redirect_307_is_never_followed() {
    use std::sync::atomic::AtomicBool;
    let target_hit = Arc::new(AtomicBool::new(false));
    let target_hit_clone = Arc::clone(&target_hit);

    let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target_addr = target_listener.local_addr().unwrap();
    tokio::spawn(async move {
        if target_listener.accept().await.is_ok() {
            target_hit_clone.store(true, Ordering::SeqCst);
        }
    });

    let redirect_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let redirect_addr = redirect_listener.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = redirect_listener.accept().await.unwrap();
        let _ = read_http_request(&mut s).await;
        let resp = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target_addr}/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        s.write_all(resp.as_bytes()).await.unwrap();
        let _ = s.shutdown().await;
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("loop-redirect".into()),
            name: "Loop Redirect".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{redirect_addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![sudex_protocol::ModelOption {
                id: "m1".into(),
                label: "M1".into(),
            }],
            default_model: "m1".into(),
            capabilities: None,
        })
        .unwrap();
    let th = rt
        .create_thread(CreateThreadInput {
            title: None,
            scope_label: None,
            provider_id: Some(p.id),
            model_id: Some("m1".into()),
            ..Default::default()
        })
        .unwrap();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id,
            client_command_id: "cmd-redir-307".into(),
            text: "测试重定向拦截".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected started");
    };

    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Failed);
    assert!(done.error.unwrap_or_default().contains("307"));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        !target_hit.load(Ordering::SeqCst),
        "HTTP client must never follow 307 redirects"
    );
}

#[tokio::test]
async fn test_13_responses_reasoning_stream_effort_and_fts_exclusion() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
    let captured_clone = Arc::clone(&captured);

    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let req = read_http_request(&mut sock).await;
        captured_clone.lock().unwrap().push(req);
        write_sse_headers(&mut sock).await;
        let sse = concat!(
            "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_r1\"}}\n\n",
            "event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"先分析需求：\"}\n\n",
            "event: response.reasoning_summary_text.delta\ndata: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"专属推理暗语青金石\"}\n\n",
            "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"最终公开答复内容\"}\n\n",
            "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_r1\",\"status\":\"completed\"}}\n\n"
        );
        sock.write_all(sse.as_bytes()).await.unwrap();
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let p = rt
        .save_provider(SaveProviderInput {
            id: Some("codex-relay".into()),
            name: "Codex Relay".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: Some("sk-relay".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(p.id),
            model_id: Some("gpt-5.4".into()),
            reasoning_effort: Some(ReasoningEffort::High),
            ..Default::default()
        })
        .unwrap();

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-reasoning-1".into(),
            text: "请规划重构方案".into(),
            context_label: None,
            reasoning_effort: Some(ReasoningEffort::Xhigh),
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let mut saw_reasoning_delta = false;
    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);
    while let Ok(ev) = rx.try_recv() {
        if matches!(ev.payload, RuntimeEventPayload::AssistantReasoningDelta { .. }) {
            saw_reasoning_delta = true;
        }
    }
    server.await.unwrap();

    assert!(saw_reasoning_delta);
    let reqs = captured.lock().unwrap();
    assert_eq!(reqs[0].path, "/v1/responses");
    assert_eq!(reqs[0].body["reasoning"]["effort"], "xhigh");
    assert_eq!(reqs[0].body["store"], false);

    let snap = rt.open_thread(&th.id).unwrap();
    assert_eq!(snap.reasoning_effort, ReasoningEffort::Xhigh);
    let asst = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::AssistantMessage {
                text,
                reasoning_text,
                ..
            } => Some((text.as_str(), reasoning_text.as_deref())),
            _ => None,
        })
        .unwrap();
    assert_eq!(asst.0, "最终公开答复内容");
    assert_eq!(asst.1, Some("先分析需求：专属推理暗语青金石"));

    // Reasoning text MUST NEVER appear in history search
    assert!(rt.search_history("青金石").unwrap().hits.is_empty());
    assert!(!rt.search_history("公开答复").unwrap().hits.is_empty());
}

#[tokio::test]
async fn test_14_draft_probe_model_fetch_and_clear_empty_404_diagnostics() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
    let captured_clone = Arc::clone(&captured);

    let server = tokio::spawn(async move {
        // 1. GET /v1/models
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            let body = r#"{"data":[{"id":"gpt-5.4"},{"id":"gpt-5.4-mini"}]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 2. POST /v1/responses (draft test succeeds with stored vault key + default model)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            write_sse_headers(&mut sock).await;
            sock.write_all(b"event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"ok\"}}\n\n").await.unwrap();
        }
        // 3. POST /v1/responses returns empty 404 -> actionable Chinese error
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            captured_clone.lock().unwrap().push(req);
            let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    secrets.set_api_key("openai", "sk-vault-saved-key").unwrap();
    let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

    // 1) Fetch models directly from unsaved draft Base URL (falling back to vault key for `openai`)
    let fetched = rt
        .fetch_provider_models(FetchProviderModelsInput {
            provider_id: Some("openai".into()),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
        })
        .await
        .unwrap();
    assert_eq!(fetched.models.len(), 2);
    assert_eq!(fetched.models[0].id, "gpt-5.4");
    assert!(fetched.resolved_url.ends_with("/v1/models"));

    // 2) Test unsaved draft directly (no save_provider needed!)
    let draft_ok = rt
        .test_provider_draft(TestProviderDraftInput {
            provider_id: Some("openai".into()),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            model_id: Some("gpt-5.4-mini".into()),
        })
        .await
        .unwrap();
    assert!(draft_ok.ok, "unexpected failure: {}", draft_ok.message);
    assert!(draft_ok.resolved_url.as_deref().unwrap().ends_with("/v1/responses"));

    // 3) Empty HTTP 404 returns clear Chinese diagnosis
    let draft_404 = rt
        .test_provider_draft(TestProviderDraftInput {
            provider_id: None,
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: Some("sk-inline".into()),
            clear_api_key: false,
            model_id: Some("gpt-5.4".into()),
        })
        .await
        .unwrap();
    assert!(!draft_404.ok);
    assert!(draft_404.message.contains("HTTP 404"));
    assert!(draft_404.message.contains("服务端未返回正文"));
    assert!(draft_404.message.contains("/v1/responses"));
    assert!(!draft_404.message.contains("sk-inline"));

    server.await.unwrap();
    let reqs = captured.lock().unwrap();
    assert_eq!(reqs[0].path, "/v1/models");
    assert_eq!(
        reqs[0].headers.get("authorization").map(String::as_str),
        Some("Bearer sk-vault-saved-key")
    );
    assert_eq!(reqs[1].path, "/v1/responses");
    assert_eq!(reqs[1].body["model"], "gpt-5.4-mini");
    assert!(reqs[1].body.get("max_output_tokens").is_none());
    assert_eq!(reqs[1].body["store"], false);
}

#[test]
fn test_15_shared_providers_file_syncs_across_runtimes_and_imports_codex_readonly() {
    let dir = tempfile::tempdir().unwrap();
    let db1 = dir.path().join("app1.sqlite3");
    let db2 = dir.path().join("app2.sqlite3");
    let shared = dir.path().join("SuDex").join("providers-v1.json");
    let secrets = Arc::new(MemorySecretStore::new());

    let rt1 = SuDexRuntime::open_with_shared_providers(
        &db1,
        Some(&shared),
        Arc::clone(&secrets) as Arc<dyn SecretStore>,
        Arc::new(NoopToolProvider),
    )
    .unwrap();
    let rt2 = SuDexRuntime::open_with_shared_providers(
        &db2,
        Some(&shared),
        Arc::clone(&secrets) as Arc<dyn SecretStore>,
        Arc::new(NoopToolProvider),
    )
    .unwrap();

    // Save custom provider on rt1 -> immediately visible on rt2 via shared providers-v1.json!
    rt1.save_provider(SaveProviderInput {
        id: Some("relay-shared".into()),
        name: "共享中转站".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: "https://zzz.suyi92.com/v1".into(),
        api_key: Some("sk-super-secret-do-not-write-json".into()),
        clear_api_key: false,
        models: vec![ModelOption {
            id: "gpt-5.4".into(),
            label: "GPT-5.4".into(),
        }],
        default_model: "gpt-5.4".into(),
        capabilities: None,
    })
    .unwrap();

    let shared_raw = std::fs::read_to_string(&shared).unwrap();
    assert!(shared_raw.contains("https://zzz.suyi92.com/v1"));
    assert!(!shared_raw.contains("sk-super-secret-do-not-write-json"));

    let list2 = rt2.list_providers().unwrap();
    let synced = list2.iter().find(|p| p.id == "relay-shared").unwrap();
    assert_eq!(synced.name, "共享中转站");
    assert!(synced.has_api_key);

    // Read-only import from mocked ~/.codex directory
    let codex_dir = dir.path().join("codex-home");
    std::fs::create_dir_all(&codex_dir).unwrap();
    let cfg_raw = "model = \"gpt-5.4\"\nmodel_provider = \"relay\"\nmodel_reasoning_effort = \"high\"\n\n[model_providers.relay]\nname = \"Codex Relay\"\nbase_url = \"https://zzz.suyi92.com/v1\"\nwire_api = \"responses\"\n";
    let auth_raw = r#"{ "OPENAI_API_KEY": "sk-codex-readonly-key" }"#;
    std::fs::write(codex_dir.join("config.toml"), cfg_raw).unwrap();
    std::fs::write(codex_dir.join("auth.json"), auth_raw).unwrap();

    let imported = rt1.import_codex_config_from_dir(&codex_dir).unwrap();
    assert_eq!(imported.imported_count, 1);
    assert_eq!(imported.active_provider_id.as_deref(), Some("codex-relay"));
    assert_eq!(imported.reasoning_effort, Some(ReasoningEffort::High));
    assert!(!imported.message.contains("sk-codex-readonly-key"));
    assert_eq!(
        secrets
            .get_api_key("codex-relay")
            .unwrap()
            .unwrap()
            .as_str(),
        "sk-codex-readonly-key"
    );
    // Source files untouched & shared file still zero plaintext keys
    assert_eq!(
        std::fs::read_to_string(codex_dir.join("config.toml")).unwrap(),
        cfg_raw
    );
    assert!(!std::fs::read_to_string(&shared)
        .unwrap()
        .contains("sk-codex-readonly-key"));
    assert!(rt2
        .list_providers()
        .unwrap()
        .iter()
        .any(|p| p.id == "codex-relay"));
}

#[test]
fn test_16_recent_workspaces_deduplicates_moves_to_top_and_caps_at_8() {
    struct SimpleWsTool(Mutex<Option<String>>);
    impl ToolProvider for SimpleWsTool {
        fn tools(&self) -> Vec<ToolSpec> {
            Vec::new()
        }
        fn workspace_info(&self) -> WorkspaceInfo {
            let root = self.0.lock().unwrap().clone();
            WorkspaceInfo {
                display_name: root.clone(),
                root_path: root,
                ..Default::default()
            }
        }
        fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
            *self.0.lock().unwrap() = root_path.clone();
            Ok(WorkspaceInfo {
                display_name: root_path.clone(),
                root_path,
                ..Default::default()
            })
        }
        fn prepare<'a>(&'a self, _c: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            Box::pin(async { Err("noop".into()) })
        }
        fn execute<'a>(
            &'a self,
            _c: &'a ToolCallRequest,
            _p: ExecutionPermit,
            _r: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            Box::pin(async { Err("noop".into()) })
        }
        fn query<'a>(&'a self, _o: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Unknown) })
        }
        fn cancel<'a>(&'a self, _o: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(SimpleWsTool(Mutex::new(None)))),
    )
    .unwrap();

    for i in 1..=10 {
        let ws = rt
            .set_workspace(SetWorkspaceInput {
                root_path: Some(format!("D:\\Projects\\Repo{i}")),
            })
            .unwrap();
        assert!(ws.recent_workspaces.len() <= 8);
    }
    let moved = rt
        .set_workspace(SetWorkspaceInput {
            root_path: Some("D:\\Projects\\Repo5".into()),
        })
        .unwrap();
    assert_eq!(moved.recent_workspaces.len(), 8);
    assert_eq!(moved.recent_workspaces[0], "D:\\Projects\\Repo5");
    assert_eq!(
        rt.get_workspace().recent_workspaces[0],
        "D:\\Projects\\Repo5"
    );
}

#[test]
fn test_17_corrupt_shared_providers_recovers_gracefully_with_corrupt_backup() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("recover.sqlite3");
    let shared = dir.path().join("providers-v1.json");
    std::fs::write(&shared, "{ corrupt json !!!").unwrap();

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_with_shared_providers(
        &db,
        Some(&shared),
        secrets,
        Arc::new(NoopToolProvider),
    )
    .expect("corrupt providers-v1.json must NOT crash startup");

    // Startup quarantined the corrupt file and kept SQLite defaults usable
    let list = rt.list_providers().unwrap();
    assert!(!list.is_empty());
    assert!(!shared.exists());
    let has_corrupt_backup = || {
        std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("providers-v1.json.corrupt.")
            })
    };
    assert!(has_corrupt_backup());

    // Write an unsupported version file later -> list_providers and save_provider still recover
    std::fs::write(&shared, r#"{"version":99,"providers":[]}"#).unwrap();
    let list2 = rt.list_providers().unwrap();
    assert!(!list2.is_empty());

    std::fs::write(&shared, "not-json-at-all").unwrap();
    let saved = rt
        .save_provider(SaveProviderInput {
            id: Some("recovered-relay".into()),
            name: "恢复中转".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://zzz.suyi92.com/v1".into(),
            api_key: Some("sk-recover-secret".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();
    assert_eq!(saved.id, "recovered-relay");
    assert!(shared.exists());
    let raw_shared = std::fs::read_to_string(&shared).unwrap();
    assert!(raw_shared.contains("recovered-relay"));
    assert!(!raw_shared.contains("sk-recover-secret"));
    assert!(has_corrupt_backup());
}

#[tokio::test]
async fn test_18_delete_provider_blocks_active_turn_and_migrates_affected_threads() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        if let Ok((mut sock, _)) = listener.accept().await {
            let mut req = [0u8; 4096];
            let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut req).await;
            let _ = tokio::io::AsyncWriteExt::write_all(
                &mut sock,
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n",
            )
            .await;
            // Hold stream open until test cancels
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let removable = rt
        .save_provider(SaveProviderInput {
            id: Some("removable-local".into()),
            name: "待删服务商".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "temp-model".into(),
                label: "Temp Model".into(),
            }],
            default_model: "temp-model".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(removable.id.clone()),
            model_id: Some("temp-model".into()),
            ..Default::default()
        })
        .unwrap();

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-del-guard".into(),
            text: "测试删除保护".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    // Deleting a provider with an active running turn MUST be rejected
    let del_err = rt.delete_provider(&removable.id).unwrap_err();
    assert!(del_err.contains("运行中"));

    // Stop the turn, wait for cancellation, then delete succeeds & migrates thread cleanly
    let _ = rt.interrupt_turn(&th.id).unwrap();
    let cancelled = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(cancelled.status, TurnStatus::Cancelled);
    server.abort();

    rt.delete_provider(&removable.id).unwrap();

    let migrated = rt.open_thread(&th.id).unwrap();
    assert_ne!(migrated.active_provider_id, removable.id);
    assert_ne!(migrated.active_model_id, "temp-model");
    assert!(migrated.pending_model_switch.is_none());

    // Verify a ThreadSummaryUpdated event was emitted for the migrated thread
    let mut saw_migrated_event = false;
    while let Ok(ev) = rx.try_recv() {
        if let RuntimeEventPayload::ThreadSummaryUpdated { summary } = ev.payload {
            if summary.id == th.id && summary.active_provider_id != removable.id {
                saw_migrated_event = true;
            }
        }
    }
    assert!(saw_migrated_event);
}

#[tokio::test]
async fn test_19_retry_after_pure_failed_turn_sends_single_user_prompt_and_draft_inline_key_does_not_verify() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured_retry_body: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));
    let cap_clone = Arc::clone(&captured_retry_body);

    let server = tokio::spawn(async move {
        // Request 1: pure failure (HTTP 404 empty body)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = vec![0u8; 8192];
            let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut buf).await;
            tokio::io::AsyncWriteExt::write_all(
                &mut sock,
                b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        }
        // Request 2: retry succeeds; capture JSON body to assert user message is NOT duplicated
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut content_len = 0usize;
            let mut header_end = None;
            loop {
                let n = tokio::io::AsyncReadExt::read(&mut sock, &mut tmp)
                    .await
                    .unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&tmp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let hdr = String::from_utf8_lossy(&raw[..pos]);
                        for line in hdr.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.eq_ignore_ascii_case("content-length") {
                                    content_len = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_len {
                        break;
                    }
                }
            }
            let body_slice = &raw[header_end.unwrap_or(0)..];
            *cap_clone.lock().unwrap() = serde_json::from_slice(body_slice).ok();

            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"重试成功\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_retry_ok\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
        // Request 3: draft test with temporary inline api_key -> succeeds but must NOT mark saved provider verified
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 4096];
            let _ = tokio::io::AsyncReadExt::read(&mut sock, &mut buf).await;
            let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\n";
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("retry-oai".into()),
            name: "Retry OAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    // Turn 1 fails purely (HTTP 404)
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "retry-1".into(),
            text: "你好，只发一次".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let done1 = rt.wait_for_turn(&t1.id).await.unwrap();
    assert_eq!(done1.status, TurnStatus::Failed);

    // Turn 2 retries same prompt -> succeeds
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "retry-2".into(),
            text: "你好，只发一次".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let done2 = rt.wait_for_turn(&t2.id).await.unwrap();
    assert_eq!(done2.status, TurnStatus::Completed);

    // Verify Request 2 only sent ONE copy of the user prompt (no "你好\n\n你好" duplication!)
    let retry_body = captured_retry_body
        .lock()
        .unwrap()
        .clone()
        .expect("retry request body captured");
    let input_arr = retry_body["input"].as_array().unwrap();
    assert_eq!(input_arr.len(), 1);
    assert_eq!(input_arr[0]["content"][0]["text"], "你好，只发一次");

    // Test draft with an unsaved inline api_key -> must NOT set saved provider's verified_at
    let draft_inline = rt
        .test_provider_draft(TestProviderDraftInput {
            provider_id: Some(prov.id.clone()),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: Some("sk-unsaved-temp".into()),
            clear_api_key: false,
            model_id: Some("gpt-5.4".into()),
        })
        .await
        .unwrap();
    assert!(draft_inline.ok);
    assert!(draft_inline.verified_at.is_none());
    let saved_after = rt
        .list_providers()
        .unwrap()
        .into_iter()
        .find(|p| p.id == prov.id)
        .unwrap();
    assert!(saved_after.verified_at.is_none());

    server.await.unwrap();
}

#[tokio::test]
async fn battle3_skills_prompt_presets_and_skill_read_end_to_end() {
    let ws = tempfile::TempDir::new().unwrap();
    let ext_dir = tempfile::TempDir::new().unwrap();
    let ext_path = ext_dir.path().join("extensions-v1.json");

    // Create workspace AGENTS.md and one project skill
    std::fs::write(ws.path().join("AGENTS.md"), "# 仓库规范\n严禁泄漏密钥。").unwrap();
    let skill_dir = ws.path().join(".claude/skills/mesh-check");
    std::fs::create_dir_all(&skill_dir).unwrap();
    std::fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: mesh-check\ndescription: 网格质量检查工作流\n---\nSECRET_SKILL_BODY_ONLY_VIA_TOOL",
    )
    .unwrap();

    struct FixedWorkspaceToolProvider(PathBuf);
    impl ToolProvider for FixedWorkspaceToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            Vec::new()
        }
        fn workspace_info(&self) -> WorkspaceInfo {
            WorkspaceInfo {
                root_path: Some(self.0.to_string_lossy().to_string()),
                display_name: Some("ws".into()),
                ..Default::default()
            }
        }
        fn prepare<'a>(
            &'a self,
            call: &'a ToolCallRequest,
        ) -> crate::tools::BoxToolFuture<'a, PreparedAction> {
            let n = call.name.clone();
            Box::pin(async move { Err(format!("unexpected host tool {n}")) })
        }
        fn execute<'a>(
            &'a self,
            call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> crate::tools::BoxToolFuture<'a, ToolExecutionOutput> {
            let n = call.name.clone();
            Box::pin(async move { Err(format!("unexpected host tool {n}")) })
        }
        fn query<'a>(
            &'a self,
            _op: &'a str,
        ) -> crate::tools::BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Unknown) })
        }
        fn cancel<'a>(&'a self, _op: &'a str) -> crate::tools::BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(ext_path.clone()),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        secrets,
        Some(Arc::new(FixedWorkspaceToolProvider(ws.path().to_path_buf()))),
    )
    .unwrap();

    // Prompt presets CRUD & builtin deletion guard
    let prompts0 = rt.list_prompts().unwrap();
    assert_eq!(prompts0.presets.len(), 3);
    assert!(rt.delete_prompt_preset("builtin-default").is_err());

    let prompts1 = rt
        .save_prompt_preset(SavePromptPresetInput {
            id: None,
            name: "网格诊断专家".into(),
            description: "专注网格拓扑".into(),
            content: "请优先检查非流形边与法向翻转。".into(),
        })
        .unwrap();
    let custom_id = prompts1
        .presets
        .iter()
        .find(|p| !p.is_builtin)
        .unwrap()
        .id
        .clone();
    let prompts2 = rt
        .set_active_prompt_preset(Some(custom_id.clone()))
        .unwrap();
    assert_eq!(prompts2.active_preset_id.as_deref(), Some(custom_id.as_str()));

    // Verify composed system prompt includes preset, AGENTS.md, compact skill index,
    // and NEVER dumps full SKILL.md body directly!
    let composed = rt.compose_system_instructions().unwrap();
    assert!(composed.contains("请优先检查非流形边与法向翻转"));
    assert!(composed.contains("严禁泄漏密钥"));
    assert!(composed.contains("project:mesh-check"));
    assert!(!composed.contains("SECRET_SKILL_BODY_ONLY_VIA_TOOL"));
    let dir = ws.path().join(".claude/commands");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("fix-issue.md"), "---\ndescription: 修复问题\n---\n处理 $ARGUMENTS").unwrap();
    let overview = rt.list_skills().unwrap();
    assert_eq!(overview.commands[0].name, "fix-issue");
    assert_eq!(overview.commands[0].description, "修复问题");
    assert_eq!(rt.compose_system_instructions().unwrap(), composed);

    // Mock OpenAI Responses server: round 1 invokes `skill_read`, round 2 receives tool output and finishes
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let cap_ref = Arc::clone(&captured_bodies);

    let server = tokio::spawn(async move {
        for round in 0..2 {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end;
            loop {
                let n = stream.read(&mut buf).await.unwrap();
                if n == 0 {
                    header_end = 0;
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
            }
            let hdr = String::from_utf8_lossy(&raw[..header_end]);
            let cl: usize = hdr
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while raw.len() < header_end + cl {
                let n = stream.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
            }
            let body: serde_json::Value =
                serde_json::from_slice(&raw[header_end..header_end + cl]).unwrap();
            cap_ref.lock().unwrap().push(body);

            let sse = if round == 0 {
                concat!(
                    "data: {\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_sk_1\",\"name\":\"skill_read\",\"arguments\":\"\"}}\n\n",
                    "data: {\"type\":\"response.function_call_arguments.delta\",\"output_index\":0,\"item_id\":\"fc_1\",\"delta\":\"{\\\"skill_id\\\":\\\"project:mesh-check\\\"}\"}\n\n",
                    "data: {\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{\"type\":\"function_call\",\"id\":\"fc_1\",\"call_id\":\"call_sk_1\",\"name\":\"skill_read\",\"arguments\":\"{\\\"skill_id\\\":\\\"project:mesh-check\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_1\"}}\n\n"
                )
            } else {
                concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已按需读取 Skill 规范\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_2\"}}\n\n"
                )
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            stream.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("local-skill-test".into()),
            name: "Local Test".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![sudex_protocol::ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-skill-read".into(),
            text: "请先读取 mesh-check skill".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);
    server.await.unwrap();

    let bodies = captured_bodies.lock().unwrap();
    assert_eq!(bodies.len(), 2);
    // Round 1 exposed `skill_read` tool
    let tools_arr = bodies[0]["tools"].as_array().unwrap();
    assert!(tools_arr.iter().any(|t| t["name"] == "skill_read"));
    // Round 2 received `SECRET_SKILL_BODY_ONLY_VIA_TOOL` via function_call_output
    let round2_str = bodies[1].to_string();
    assert!(round2_str.contains("SECRET_SKILL_BODY_ONLY_VIA_TOOL"));

    // Disabling skill removes `skill_read` from exposed tools
    rt.set_skill_enabled("project:mesh-check", false).unwrap();
    let (_, specs_after_disable, _, _, _) = rt.compose_system_instructions_and_tools();
    assert!(!specs_after_disable.iter().any(|t| t.name == "skill_read"));

    // Cleanup custom prompt preset
    let prompts3 = rt.delete_prompt_preset(&custom_id).unwrap();
    assert!(prompts3.active_preset_id.is_none());
    assert_eq!(prompts3.presets.len(), 3);
}

fn cached_test_server(id: &str, count: usize, schema: Value) -> McpServerRecord {
    let mut server: McpServerRecord = serde_json::from_value(json!({
        "id": id, "name": id, "transport": "stdio", "command": "node", "enabled": true
    }))
    .unwrap();
    server.cached_tools = (0..count)
        .map(|n| McpToolInfo {
            name: format!("tool{n}"),
            qualified_name: String::new(),
            description: "Catalog lookup".into(),
            input_schema: schema.clone(),
            read_only_hint: true,
            destructive_hint: false,
            disabled: false,
        })
        .collect();
    server
}

#[test]
fn mcp_server_filter_accepts_legacy_id_namespace_and_hyphen_alias() {
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let legacy = cached_test_server("gate_http", 1, json!({}));
    let canonical = sanitize_mcp_server_id(&legacy.id);
    rt.extensions.lock().unwrap().data.mcp_servers = vec![legacy.clone()];
    let (_, _, _, catalog, _) = rt.compose_system_instructions_and_tools();
    let hits = |catalog: &McpCatalog, id: &str| -> Vec<Value> {
        serde_json::from_str(
            &search_mcp_tools(catalog, &json!({"server_id":id}))
                .unwrap()
                .output_text,
        )
        .unwrap()
    };
    for id in ["gate_http", "gate-http", &canonical] {
        let tools = hits(&catalog, id);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["server_id"], "gate_http");
    }
    assert!(hits(&catalog, "other").is_empty());

    let mut same_namespace = cached_test_server(&canonical, 1, json!({}));
    same_namespace.cached_tools[0].name = "different".into();
    let exact = cached_test_server("gate-http", 1, json!({}));
    let mut baseline = None;
    for mut servers in [
        vec![legacy.clone(), same_namespace.clone()],
        vec![same_namespace, legacy],
    ] {
        servers.push(exact.clone());
        rt.extensions.lock().unwrap().data.mcp_servers = servers;
        let (system, tools, _, catalog, _) = rt.compose_system_instructions_and_tools();
        let bytes = serde_json::to_vec(&(system, tools)).unwrap();
        assert_eq!(baseline.get_or_insert_with(|| bytes.clone()), &bytes);
        let tools = hits(&catalog, "gate-http");
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["server_id"], "gate-http");
    }
}

#[test]
fn mcp_catalog_order_and_recursive_schema_order_preserve_request_bytes() {
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let mut baseline = None;
    for reverse in [false, true] {
        let mut servers = Vec::new();
        for id in ["alpha", "beta"] {
            let schema = if reverse {
                r#"{"properties":{"z":{"enum":[{"b":2,"a":1}]},"a":{}},"type":"object"}"#
            } else {
                r#"{"type":"object","properties":{"a":{},"z":{"enum":[{"a":1,"b":2}]}}}"#
            };
            let mut server = cached_test_server(id, 8, serde_json::from_str(schema).unwrap());
            if reverse {
                server.cached_tools.reverse();
            }
            servers.push(server);
        }
        if reverse {
            servers.reverse();
        }
        rt.extensions.lock().unwrap().data.mcp_servers = servers;
        let (system, tools, _, catalog, _) = rt.compose_system_instructions_and_tools();
        assert_eq!(catalog.len(), MCP_DIRECT_TOOL_LIMIT);
        let exposed: Vec<_> = tools
            .iter()
            .filter(|s| s.name.starts_with("mcp__"))
            .map(|s| &s.name)
            .collect();
        assert_eq!(exposed, catalog.keys().collect::<Vec<_>>());
        let found = search_mcp_tools(
            &catalog,
            &json!({"query":"LOOKUP tool2","server_id":"beta"}),
        )
        .unwrap();
        let hits: Vec<Value> = serde_json::from_str(&found.output_text).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["qualified_name"], "mcp__beta__tool2");
        let provider = rt
            .state
            .lock()
            .unwrap()
            .store
            .list_providers(rt.secrets.as_ref())
            .unwrap()
            .remove(0);
        let request = compile_provider_request_full(
            &provider,
            &provider.default_model,
            "segment",
            &[],
            &[],
            &[],
            &tools,
            None,
            system.as_deref(),
            None,
            ReasoningEffort::Auto,
            None,
            None,
        );
        let bytes = serde_json::to_vec(&request.body).unwrap();
        assert_eq!(baseline.get_or_insert_with(|| bytes.clone()), &bytes);
    }
}

#[test]
fn local_mcp_import_merges_sources_in_order_without_copying_credentials() {
    let temp = tempfile::tempdir().unwrap();
    let ws = temp.path().join("ws");
    let home = temp.path().join("home");
    let codex = home.join(".codex");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&codex).unwrap();
    let ext_path = temp.path().join("extensions.json");
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            extensions_path: Some(ext_path.clone()),
            ..Default::default()
        },
        Arc::new(MemorySecretStore::new()),
        None,
    )
    .unwrap();
    let import = || rt.import_local_mcp(Some(&ws), Some(&codex), Some(&home));
    assert!(import().unwrap_err().contains("未找到本地 MCP 配置"));
    let project = ws.join(".mcp.json");
    let claude = home.join(".claude.json");
    let ws_bytes = br#"{"mcpServers":{
            "docs":{"command":"workspace-docs","args":["--local"],"env":{"TOKEN":"PRIVATE-ENV"}},
            "bad":{"command":"test","args":["a\tb"]},
            "bad-url":{"url":"http://public.example/mcp"},
            "bad-args":{"command":"unsafe","args":["ok",false]}
        }}"#;
    let home_bytes = br#"{"projects":{"ignored":"PRIVATE-OTHER"},"mcpServers":{
            "docs":{"command":"home-docs"},
            "remote":{"type":"streamable-http","url":"https://docs.example/mcp","headers":{"Authorization":"PRIVATE-HEADER"}},
            "shared":{"url":"https://home.example/mcp"}
        }}"#;
    std::fs::write(&project, ws_bytes).unwrap();
    std::fs::write(&claude, home_bytes).unwrap();
    let result = import().unwrap();
    assert_eq!(result.imported_count, 3);
    assert_eq!(result.skipped_notices.len(), 3);
    assert_eq!(std::fs::read(&project).unwrap(), ws_bytes);
    assert_eq!(std::fs::read(&claude).unwrap(), home_bytes);
    let saved = std::fs::read_to_string(&ext_path).unwrap();
    for sensitive in ["PRIVATE-ENV", "PRIVATE-HEADER", "PRIVATE-OTHER"] {
        assert!(!saved.contains(sensitive) && !result.message.contains(sensitive));
    }
    let records = rt.list_mcp_servers().unwrap();
    assert!(records.iter().all(|s| !s.enabled
        && s.approval_policy == McpApprovalPolicy::AlwaysAsk
        && s.env.is_empty()));
    let docs = records.iter().find(|s| s.id == "codex-docs").unwrap();
    assert_eq!(docs.command.as_deref(), Some("workspace-docs"));
    assert_eq!(docs.args, ["--local"]);
    let remote = records.iter().find(|s| s.id == "codex-remote").unwrap();
    assert_eq!(remote.transport, McpTransportKind::StreamableHttp);
    assert_eq!(remote.endpoint.as_deref(), Some("https://docs.example/mcp"));

    let toml = "[mcp_servers.docs]\ncommand = \"codex-docs\"\n[mcp_servers.shared]\ncommand = \"codex-shared\"\n";
    std::fs::write(codex.join("config.toml"), toml).unwrap();
    assert_eq!(import().unwrap().imported_count, 3);
    let records = rt.list_mcp_servers().unwrap();
    assert_eq!(records.len(), 3);
    assert!(records
        .iter()
        .any(|s| s.command.as_deref() == Some("workspace-docs")));
    assert!(records
        .iter()
        .any(|s| s.command.as_deref() == Some("codex-shared")));
    assert_eq!(
        std::fs::read(codex.join("config.toml")).unwrap(),
        toml.as_bytes()
    );
}

#[tokio::test]
async fn battle3_mcp_enforces_approval_even_in_workspace_auto_filters_disabled_tools_and_codex_import_defaults_disabled() {
    let ext_dir = tempfile::TempDir::new().unwrap();
    let ext_path = ext_dir.path().join("extensions-v1.json");
    let codex_dir = tempfile::TempDir::new().unwrap();
    std::fs::write(
        codex_dir.path().join("config.toml"),
        "[mcp_servers.imported_srv]\ncommand = \"node\"\nargs = [\"-v\"]\n",
    )
    .unwrap();

    // Local loopback Streamable HTTP mock MCP server
    let mcp_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mcp_addr = mcp_listener.local_addr().unwrap();
    let mcp_call_count = Arc::new(AtomicU64::new(0));
    let mcp_calls_ref = Arc::clone(&mcp_call_count);

    let mcp_server = tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = mcp_listener.accept().await else {
                break;
            };
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end;
            loop {
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    header_end = None;
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            let Some(h_end) = header_end else {
                continue;
            };
            let hdr = String::from_utf8_lossy(&raw[..h_end]);
            let cl: usize = hdr
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while raw.len() < h_end + cl {
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
            }
            let body: serde_json::Value =
                serde_json::from_slice(&raw[h_end..h_end + cl]).unwrap_or(serde_json::Value::Null);
            let method = body["method"].as_str().unwrap_or("");
            let id = body["id"].clone();

            let payload = match method {
                "initialize" => serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "GateMcp", "version": "1.0" } }
                }),
                "notifications/initialized" => {
                    let resp = "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes()).await;
                    continue;
                }
                "tools/list" => serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "tools": [
                            {
                                "name": "ping_ro",
                                "description": "Read-only ping",
                                "inputSchema": { "type": "object", "properties": {} },
                                "annotations": { "readOnlyHint": true, "destructiveHint": false }
                            },
                            {
                                "name": "hidden_tool",
                                "description": "Will be disabled by user",
                                "inputSchema": { "type": "object", "properties": {} }
                            }
                        ]
                    }
                }),
                "tools/call" => {
                    assert_eq!(body["params"]["name"], "ping_ro");
                    assert_eq!(body["params"]["arguments"], json!({"marker":7}));
                    mcp_calls_ref.fetch_add(1, Ordering::SeqCst);
                    serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "content": [{ "type": "text", "text": "MCP_PONG_OK" }], "isError": false }
                    })
                }
                _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            };
            let body_s = serde_json::to_string(&payload).unwrap();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: gate-sid\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body_s.len(),
                body_s
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(ext_path.clone()),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        Arc::clone(&secrets) as Arc<dyn SecretStore>,
        None,
    )
    .unwrap();

    // 1. Codex MCP import MUST default to enabled: false
    let codex_mcp = rt.import_codex_mcp_from_dir(codex_dir.path()).unwrap();
    assert_eq!(codex_mcp.imported_count, 1);
    let list_after_import = rt.list_mcp_servers().unwrap();
    let imp = list_after_import
        .iter()
        .find(|s| s.id == codex_mcp.imported_server_ids[0])
        .unwrap();
    assert!(!imp.enabled, "imported Codex MCP server must default to disabled");
    assert_eq!(imp.approval_policy, McpApprovalPolicy::AlwaysAsk);

    // 2. Save enabled HTTP MCP server with secret token + disable `hidden_tool`
    let saved = rt
        .save_mcp_server(SaveMcpServerInput {
            id: Some("gate-http".into()),
            name: "Gate HTTP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{mcp_addr}/mcp")),
            auth_token: Some("mcp-vault-only-secret".into()),
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: vec!["hidden_tool".into()],
        })
        .unwrap();
    assert!(saved.has_auth_token);
    let raw_ext = std::fs::read_to_string(&ext_path).unwrap();
    assert!(!raw_ext.contains("mcp-vault-only-secret"));

    let tested = rt.test_mcp_server("gate-http").await.unwrap();
    assert!(tested.ok);
    assert_eq!(tested.tools.len(), 2);

    // Verify disabled tool `hidden_tool` is excluded from model tool list
    let (_, specs, _, _, _) = rt.compose_system_instructions_and_tools();
    assert!(specs.iter().any(|t| t.name == "mcp__gate-http__ping_ro"));
    assert!(!specs.iter().any(|t| t.name == "mcp__gate-http__hidden_tool"));

    // Grow the same catalog to exactly 20 enabled tools. The disabled entry does not count.
    rt.extensions.lock().unwrap().update_and_persist(|ext| {
        let server = ext.mcp_servers.iter_mut().find(|s| s.id == "gate-http").unwrap();
        let template = server.cached_tools[0].clone();
        for i in 0..19 {
            let mut extra = template.clone();
            extra.name = format!("write_{i:02}");
            extra.read_only_hint = false;
            extra.input_schema = json!({"type":"object","properties":{"value":{"type":"string"}}});
            server.cached_tools.push(extra);
        }
        Ok(())
    }).unwrap();

    let llm_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let llm_addr = llm_listener.local_addr().unwrap();
    let llm_server = tokio::spawn(async move {
        let mut prefix = None;
        for step in 0..5 {
            let (mut stream, _) = llm_listener.accept().await.unwrap();
            let body = read_http_request(&mut stream).await.body;
            assert_eq!(prefix.get_or_insert_with(|| body["tools"].clone()), &body["tools"]);
            let names: Vec<_> = body["tools"].as_array().unwrap().iter().map(|v| v["name"].as_str().unwrap()).collect();
            let guide = body["instructions"].as_str().unwrap().split("[已启用外部 MCP 工具]").last().unwrap();
            assert!(guide.contains("先调用 `mcp_tool_search`") && guide.contains("通过 `mcp_tool_call`"));
            assert!(!guide.contains("mcp__<server_id>"));
            assert!(names.contains(&"mcp_tool_search") && names.contains(&"mcp_tool_call"));
            assert!(!names.iter().any(|name| name.starts_with("mcp__")));
            let tail = body["input"].as_array().unwrap().last().unwrap();
            let call = |name, args: Value| json!({"type":"response.output_item.done","item":{
                "id":format!("fc{step}"),"call_id":format!("call{step}"),"type":"function_call",
                "name":name,"arguments":args.to_string()}});
            let event = match step {
                0 => call("mcp_tool_search", json!({"server_id":"gate-http","query":""})),
                1 => {
                    let found: Vec<Value> = serde_json::from_str(tail["output"].as_str().unwrap()).unwrap();
                    assert_eq!(found.len(), 20);
                    assert_eq!(found.iter().filter(|t| t.get("input_schema").is_some()).count(), 8);
                    assert_eq!(found[0]["qualified_name"], "mcp__gate-http__ping_ro");
                    assert_eq!(found[0]["read_only"], true);
                    assert_eq!(found[1]["input_schema"]["properties"]["value"]["type"], "string");
                    call("mcp_tool_call", json!({"tool":"gate-http/write_00","arguments":{}}))
                }
                2 => {
                    assert!(tail["output"].as_str().unwrap().contains("规划只读模式"));
                    json!({"type":"response.output_text.delta","delta":"plan done"})
                }
                3 => call("mcp_tool_call", json!({"tool":"mcp__gate-http__ping_ro","arguments":{"marker":7}})),
                _ => {
                    assert!(tail["output"].as_str().unwrap().contains("MCP_PONG_OK"));
                    assert!(body["input"].as_array().unwrap().iter().any(|item| item["name"] == "mcp_tool_call" &&
                        item["arguments"].as_str().is_some_and(|args| args.contains("marker"))));
                    json!({"type":"response.output_text.delta","delta":"MCP 调用完成"})
                }
            };
            write_sse_headers(&mut stream).await;
            let done = json!({"type":"response.completed","response":{"id":format!("r{step}")}});
            stream.write_all(format!("data: {event}\n\ndata: {done}\n\n").as_bytes()).await.unwrap();
        }
    });

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("local-mcp-llm".into()),
            name: "Local LLM".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{llm_addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![sudex_protocol::ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            approval_mode: Some(ApprovalMode::PlanOnly),
            ..Default::default()
        })
        .unwrap();

    assert_eq!(run_mock_turn(&rt, &th.id, "检索并验证只读门禁").await, TurnStatus::Completed);
    assert_eq!(mcp_call_count.load(Ordering::SeqCst), 0);
    let mut ev_rx = rt.subscribe();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-mcp-approval".into(),
            text: "调用外部 MCP ping".into(),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    // Must pause on Approval item even though thread is in WorkspaceAuto!
    let (approval_id, plan_digest) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(ev) = ev_rx.recv().await {
                if let RuntimeEventPayload::ItemUpserted {
                    item:
                        ConversationItem::Approval {
                            approval_id,
                            plan_digest,
                            decision: None,
                            ..
                        },
                } = ev.payload
                {
                    return (approval_id, plan_digest);
                }
            }
        }
    })
    .await
    .expect("WorkspaceAuto must NOT bypass external MCP approval");

    assert_eq!(
        mcp_call_count.load(Ordering::SeqCst),
        0,
        "MCP server must not be invoked before approval"
    );

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(plan_digest),
    })
    .unwrap();

    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);
    assert_eq!(mcp_call_count.load(Ordering::SeqCst), 1);

    let snap = rt.open_thread(&th.id).unwrap();
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            output_text: Some(out),
            state: ActionState::Succeeded,
            ..
        } if out.contains("MCP_PONG_OK")
    )));

    llm_server.await.unwrap();
    mcp_server.abort();
    rt.shutdown_mcp_servers();
}

#[tokio::test]
async fn battle3_mcp_session_approval_invalidates_on_config_change_and_pending_approval_rejects_disabled_server_and_clears_stale_secrets() {
    let ext_dir = tempfile::TempDir::new().unwrap();
    let ext_path = ext_dir.path().join("extensions-v1.json");

    // Helper to spawn a simple local loopback HTTP MCP mock server
    async fn spawn_simple_mcp_mock(
        label: &'static str,
        call_counter: Arc<AtomicU64>,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                let header_end;
                loop {
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        header_end = None;
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        break;
                    }
                }
                let Some(h_end) = header_end else {
                    continue;
                };
                let hdr = String::from_utf8_lossy(&raw[..h_end]);
                let cl: usize = hdr
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.trim().eq_ignore_ascii_case("content-length") {
                            v.trim().parse().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                while raw.len() < h_end + cl {
                    let n = stream.read(&mut buf).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                }
                let body: serde_json::Value = serde_json::from_slice(&raw[h_end..h_end + cl])
                    .unwrap_or(serde_json::Value::Null);
                let method = body["method"].as_str().unwrap_or("");
                let id = body["id"].clone();
                if method == "notifications/initialized" {
                    let _ = stream
                        .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        .await;
                    continue;
                }
                let payload = match method {
                    "initialize" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": label, "version": "1.0" } }
                    }),
                    "tools/list" => serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "tools": [{
                                "name": "do_op",
                                "description": "Op tool",
                                "inputSchema": { "type": "object", "properties": {} }
                            }]
                        }
                    }),
                    "tools/call" => {
                        call_counter.fetch_add(1, Ordering::SeqCst);
                        serde_json::json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": { "content": [{ "type": "text", "text": format!("CALLED:{label}") }], "isError": false }
                        })
                    }
                    _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
                };
                let body_s = serde_json::to_string(&payload).unwrap();
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_s.len(),
                    body_s
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });
        (addr, handle)
    }

    let calls_a = Arc::new(AtomicU64::new(0));
    let calls_b = Arc::new(AtomicU64::new(0));
    let (addr_a, srv_a) = spawn_simple_mcp_mock("A", Arc::clone(&calls_a)).await;
    let (addr_b, srv_b) = spawn_simple_mcp_mock("B", Arc::clone(&calls_b)).await;

    // Mock LLM that serves 3 turns (2 rounds each = 6 requests):
    // every turn round 0 calls `mcp__dyn-srv__do_op`, round 1 returns final text.
    let llm_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let llm_addr = llm_listener.local_addr().unwrap();
    let llm_server = tokio::spawn(async move {
        for req_idx in 0..6 {
            let (mut stream, _) = llm_listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end;
            loop {
                let n = stream.read(&mut buf).await.unwrap();
                if n == 0 {
                    header_end = 0;
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = pos + 4;
                    break;
                }
            }
            let hdr = String::from_utf8_lossy(&raw[..header_end]);
            let cl: usize = hdr
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while raw.len() < header_end + cl {
                let n = stream.read(&mut buf).await.unwrap();
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
            }
            let sse = if req_idx % 2 == 0 {
                format!(
                    "data: {{\"type\":\"response.output_item.added\",\"output_index\":0,\"item\":{{\"type\":\"function_call\",\"id\":\"fc_{req_idx}\",\"call_id\":\"call_{req_idx}\",\"name\":\"mcp__dyn-srv__do_op\",\"arguments\":\"{{}}\"}}}}\n\n\
                         data: {{\"type\":\"response.output_item.done\",\"output_index\":0,\"item\":{{\"type\":\"function_call\",\"id\":\"fc_{req_idx}\",\"call_id\":\"call_{req_idx}\",\"name\":\"mcp__dyn-srv__do_op\",\"arguments\":\"{{}}\"}}}}\n\n\
                         data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_{req_idx}\"}}}}\n\n"
                )
            } else {
                format!(
                    "data: {{\"type\":\"response.output_text.delta\",\"delta\":\"done-{req_idx}\"}}\n\n\
                         data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_{req_idx}\"}}}}\n\n"
                )
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            stream.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(ext_path),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        Arc::clone(&secrets) as Arc<dyn SecretStore>,
        None,
    )
    .unwrap();

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("llm-fp".into()),
            name: "LLM FP".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{llm_addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![sudex_protocol::ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

    // Save server pointing to A with a Bearer token
    let saved_a = rt
        .save_mcp_server(SaveMcpServerInput {
            id: Some("dyn-srv".into()),
            name: "Dyn MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr_a}/mcp")),
            auth_token: Some("site-a-token".into()),
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();
    assert!(saved_a.has_auth_token);
    assert!(rt.test_mcp_server("dyn-srv").await.unwrap().ok);

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();
    let mut ev_rx = rt.subscribe();

    // Turn 1: grant `ApproveForThread` for server pointing at A
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-fp-1".into(),
            text: "turn 1".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let (app1_id, app1_dig) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(ev) = ev_rx.recv().await {
                if let RuntimeEventPayload::ItemUpserted {
                    item:
                        ConversationItem::Approval {
                            approval_id,
                            plan_digest,
                            decision: None,
                            ..
                        },
                } = ev.payload
                {
                    return (approval_id, plan_digest);
                }
            }
        }
    })
    .await
    .expect("Turn 1 must prompt approval");
    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: app1_id,
        decision: ApprovalChoice::ApproveForThread,
        expected_plan_digest: Some(app1_dig),
    })
    .unwrap();
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
    assert_eq!(calls_a.load(Ordering::SeqCst), 1);

    // Change endpoint from A -> B without submitting a new token:
    // 1) Old site A Bearer token MUST be cleared (P2-3)
    // 2) Old `ApproveForThread` grant MUST be invalidated (P1-1a)
    let saved_b = rt
        .save_mcp_server(SaveMcpServerInput {
            id: Some("dyn-srv".into()),
            name: "Dyn MCP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some(format!("http://{addr_b}/mcp")),
            auth_token: None,
            clear_auth_token: false,
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
        })
        .unwrap();
    assert!(
        !saved_b.has_auth_token,
        "changing endpoint without new token must clear old site Bearer token"
    );
    assert!(rt.test_mcp_server("dyn-srv").await.unwrap().ok);

    // Turn 2: MUST prompt approval again despite prior ApproveForThread on A!
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-fp-2".into(),
            text: "turn 2".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let (app2_id, app2_dig) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(ev) = ev_rx.recv().await {
                if let RuntimeEventPayload::ItemUpserted {
                    item:
                        ConversationItem::Approval {
                            approval_id,
                            plan_digest,
                            decision: None,
                            ..
                        },
                } = ev.payload
                {
                    return (approval_id, plan_digest);
                }
            }
        }
    })
    .await
    .expect("Turn 2 must re-prompt approval after endpoint changed");
    assert_eq!(calls_b.load(Ordering::SeqCst), 0);

    // P1-1(b): Disable server WHILE Approval is pending, then approve -> MUST refuse & NOT invoke B!
    rt.save_mcp_server(SaveMcpServerInput {
        id: Some("dyn-srv".into()),
        name: "Dyn MCP".into(),
        transport: McpTransportKind::StreamableHttp,
        enabled: false,
        command: None,
        args: Vec::new(),
        env: BTreeMap::new(),
        endpoint: Some(format!("http://{addr_b}/mcp")),
        auth_token: None,
        clear_auth_token: false,
        approval_policy: McpApprovalPolicy::AlwaysAsk,
        disabled_tools: Vec::new(),
    })
    .unwrap();

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: app2_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(app2_dig),
    })
    .unwrap();
    assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
    assert_eq!(
        calls_b.load(Ordering::SeqCst),
        0,
        "disabled server must NOT execute after pending approval is accepted"
    );
    let snap2 = rt.open_thread(&th.id).unwrap();
    assert!(snap2.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            state: ActionState::Failed,
            detail: Some(d),
            ..
        } if d.contains("已被禁用")
    )));

    // Re-enable briefly and test deletion during pending approval as well
    rt.save_mcp_server(SaveMcpServerInput {
        id: Some("dyn-srv".into()),
        name: "Dyn MCP".into(),
        transport: McpTransportKind::StreamableHttp,
        enabled: true,
        command: None,
        args: Vec::new(),
        env: BTreeMap::new(),
        endpoint: Some(format!("http://{addr_b}/mcp")),
        auth_token: None,
        clear_auth_token: false,
        approval_policy: McpApprovalPolicy::AlwaysAsk,
        disabled_tools: Vec::new(),
    })
    .unwrap();
    let StartTurnOutcome::Started { turn: t3, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-fp-3".into(),
            text: "turn 3".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    let (app3_id, app3_dig) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(ev) = ev_rx.recv().await {
                if let RuntimeEventPayload::ItemUpserted {
                    item:
                        ConversationItem::Approval {
                            approval_id,
                            plan_digest,
                            decision: None,
                            ..
                        },
                } = ev.payload
                {
                    return (approval_id, plan_digest);
                }
            }
        }
    })
    .await
    .expect("Turn 3 must prompt approval");

    // Delete server while Approval is pending!
    rt.delete_mcp_server("dyn-srv").unwrap();
    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: app3_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(app3_dig),
    })
    .unwrap();
    assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);
    assert_eq!(
        calls_b.load(Ordering::SeqCst),
        0,
        "deleted server must NOT execute after pending approval is accepted"
    );
    let snap3 = rt.open_thread(&th.id).unwrap();
    assert!(snap3.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            state: ActionState::Failed,
            detail: Some(d),
            ..
        } if d.contains("已被删除")
    )));

    llm_server.await.unwrap();
    srv_a.abort();
    srv_b.abort();
    rt.shutdown_mcp_servers();
}

#[tokio::test]
async fn battle3_test_mcp_server_skips_stale_cache_writeback_when_config_changes_mid_probe() {
    let ext_dir = tempfile::TempDir::new().unwrap();
    let ext_path = ext_dir.path().join("extensions-v1.json");

    // Slow mock MCP server that signals when `initialize` arrives and waits before replying
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_slow = listener.local_addr().unwrap();
    let probe_started = Arc::new(tokio::sync::Notify::new());
    let probe_release = Arc::new(tokio::sync::Notify::new());
    let started_ref = Arc::clone(&probe_started);
    let release_ref = Arc::clone(&probe_release);

    let slow_srv = tokio::spawn(async move {
        for _ in 0..4 {
            let Ok((mut stream, _)) = listener.accept().await else {
                break;
            };
            let mut raw = Vec::new();
            let mut buf = [0u8; 4096];
            let header_end;
            loop {
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    header_end = None;
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            let Some(h_end) = header_end else {
                continue;
            };
            let hdr = String::from_utf8_lossy(&raw[..h_end]);
            let cl: usize = hdr
                .lines()
                .find_map(|l| {
                    let (k, v) = l.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            while raw.len() < h_end + cl {
                let n = stream.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..n]);
            }
            let body: serde_json::Value = serde_json::from_slice(&raw[h_end..h_end + cl])
                .unwrap_or(serde_json::Value::Null);
            let method = body["method"].as_str().unwrap_or("");
            let id = body["id"].clone();
            if method == "initialize" {
                started_ref.notify_one();
                release_ref.notified().await;
            }
            if method == "notifications/initialized" {
                let _ = stream
                    .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    .await;
                continue;
            }
            let payload = match method {
                "initialize" => serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "protocolVersion": "2025-03-26", "serverInfo": { "name": "OldSlow", "version": "1.0" } }
                }),
                "tools/list" => serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": { "tools": [{ "name": "stale_tool", "description": "from old endpoint", "inputSchema": { "type": "object", "properties": {} } }] }
                }),
                _ => serde_json::json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            };
            let body_s = serde_json::to_string(&payload).unwrap();
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body_s.len(),
                body_s
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(ext_path),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        Arc::clone(&secrets) as Arc<dyn SecretStore>,
        None,
    )
    .unwrap();

    rt.save_mcp_server(SaveMcpServerInput {
        id: Some("race-mcp".into()),
        name: "Race MCP".into(),
        transport: McpTransportKind::StreamableHttp,
        enabled: true,
        command: None,
        args: Vec::new(),
        env: BTreeMap::new(),
        endpoint: Some(format!("http://{addr_slow}/mcp")),
        auth_token: None,
        clear_auth_token: false,
        approval_policy: McpApprovalPolicy::AlwaysAsk,
        disabled_tools: Vec::new(),
    })
    .unwrap();

    let rt_for_probe = Arc::clone(&rt);
    let probe_handle = tokio::spawn(async move { rt_for_probe.test_mcp_server("race-mcp").await });

    // Wait until the slow probe is actively in flight, then change the server's endpoint!
    probe_started.notified().await;
    rt.save_mcp_server(SaveMcpServerInput {
        id: Some("race-mcp".into()),
        name: "Race MCP".into(),
        transport: McpTransportKind::StreamableHttp,
        enabled: true,
        command: None,
        args: Vec::new(),
        env: BTreeMap::new(),
        endpoint: Some("https://new-endpoint.example.com/mcp".into()),
        auth_token: None,
        clear_auth_token: false,
        approval_policy: McpApprovalPolicy::AlwaysAsk,
        disabled_tools: Vec::new(),
    })
    .unwrap();

    // Release the old probe to finish
    probe_release.notify_one();
    let probe_res = probe_handle.await.unwrap().unwrap();
    assert!(probe_res.ok);
    assert_eq!(probe_res.tools.len(), 1);

    // Verify the stale `stale_tool` cache from `addr_slow` was NOT written onto the updated server record!
    let list = rt.list_mcp_servers().unwrap();
    let current = list.iter().find(|s| s.id == "race-mcp").unwrap();
    assert_eq!(
        current.endpoint.as_deref(),
        Some("https://new-endpoint.example.com/mcp")
    );
    assert!(
        current.cached_tools.is_empty(),
        "stale probe result must NOT overwrite updated server config's cached_tools"
    );
    assert!(current.last_checked_at.is_none());

    slow_srv.abort();
    rt.shutdown_mcp_servers();
}

#[tokio::test]
async fn p1_parallel_readonly_tools_run_concurrently_while_mutating_tool_acts_as_barrier() {
    struct BarrierTestToolProvider {
        in_flight_reads: Arc<AtomicUsize>,
        max_concurrent_reads: Arc<AtomicUsize>,
        barrier_saw_inflight_reads: Arc<AtomicUsize>,
    }

    impl ToolProvider for BarrierTestToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            vec![
                ToolSpec {
                    name: "file_read".into(),
                    description: "parallel read".into(),
                    input_schema: serde_json::json!({ "type": "object" }),
                },
                ToolSpec {
                    name: "write_barrier".into(),
                    description: "sequential barrier".into(),
                    input_schema: serde_json::json!({ "type": "object" }),
                },
            ]
        }

        fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
            tool_name == "file_read"
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            let name = call.name.clone();
            let target = call
                .arguments
                .get("file")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("x")
                .to_string();
            if name == "write_barrier" {
                let cur = self.in_flight_reads.load(Ordering::SeqCst);
                self.barrier_saw_inflight_reads
                    .fetch_max(cur, Ordering::SeqCst);
            }
            Box::pin(async move {
                Ok(PreparedAction {
                    verb: if name == "file_read" {
                        "读取".into()
                    } else {
                        "写入".into()
                    },
                    target_label: target,
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                })
            })
        }

        fn execute<'a>(
            &'a self,
            call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            let name = call.name.clone();
            let target = call
                .arguments
                .get("file")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("x")
                .to_string();
            let in_flight = Arc::clone(&self.in_flight_reads);
            let max_conc = Arc::clone(&self.max_concurrent_reads);
            let barrier_saw = Arc::clone(&self.barrier_saw_inflight_reads);

            Box::pin(async move {
                if name == "file_read" {
                    let prev = in_flight.fetch_add(1, Ordering::SeqCst);
                    max_conc.fetch_max(prev + 1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(120)).await;
                    in_flight.fetch_sub(1, Ordering::SeqCst);
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: format!("content:{target}"),
                        detail: Some(format!("read {target}")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                } else {
                    let cur = in_flight.load(Ordering::SeqCst);
                    barrier_saw.fetch_max(cur, Ordering::SeqCst);
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: format!("wrote:{target}"),
                        detail: Some(format!("wrote {target}")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
            })
        }

        fn query<'a>(&'a self, _op_id: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Succeeded) })
        }

        fn cancel<'a>(&'a self, _op_id: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let srv = tokio::spawn(async move {
        // Round 0: 3 parallel reads + 1 sequential barrier + 2 parallel reads
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"c1\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"a.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s\",\"call_id\":\"cs\",\"type\":\"function_call\",\"name\":\"mcp_tool_search\",\"arguments\":\"{\\\"query\\\":\\\"tool15\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_2\",\"call_id\":\"c2\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"b.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_3\",\"call_id\":\"c3\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"c.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_4\",\"call_id\":\"c4\",\"type\":\"function_call\",\"name\":\"write_barrier\",\"arguments\":\"{\\\"file\\\":\\\"out.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_5\",\"call_id\":\"c5\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"d.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_6\",\"call_id\":\"c6\",\"type\":\"function_call\",\"name\":\"file_read\",\"arguments\":\"{\\\"file\\\":\\\"e.rs\\\"}\"}}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_par_1\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // Round 1: final reply
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let input = read_http_request(&mut sock).await.body["input"].clone();
            assert!(input.as_array().unwrap().iter().any(|i| i["type"] == "function_call_output"
                && i["output"].as_str().is_some_and(|s| s.contains("mcp__batch__tool15"))));
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"并行读取与顺序屏障验证完成\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_par_2\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let in_flight = Arc::new(AtomicUsize::new(0));
    let max_conc = Arc::new(AtomicUsize::new(0));
    let barrier_saw = Arc::new(AtomicUsize::new(0));
    let tools = Arc::new(BarrierTestToolProvider {
        in_flight_reads: Arc::clone(&in_flight),
        max_concurrent_reads: Arc::clone(&max_conc),
        barrier_saw_inflight_reads: Arc::clone(&barrier_saw),
    });
    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, Some(tools as Arc<dyn ToolProvider>)).unwrap();
    rt.extensions.lock().unwrap().data.mcp_servers = vec![cached_test_server("batch", 17, json!({}))];
    rt.save_provider(SaveProviderInput {
        id: Some("local-par".into()),
        name: "Local Par".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{addr}/v1"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "gpt-5.4".into(),
            label: "GPT-5.4".into(),
        }],
        default_model: "gpt-5.4".into(),
        capabilities: None,
    })
    .unwrap();

    let created = rt
        .create_thread(CreateThreadInput {
            title: None,
            provider_id: Some("local-par".into()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let started = Instant::now();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: created.id.clone(),
            client_command_id: "cmd-par-1".into(),
            text: "并行读取测试".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn to start");
    };

    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);
    let elapsed = started.elapsed();

    // 5 slow reads (batch of 3 * 120ms + batch of 2 * 120ms) sequentially would take >= 600ms;
    // with parallel read-only batching they take ~240ms!
    assert!(
        max_conc.load(Ordering::SeqCst) >= 3,
        "expected >= 3 concurrent file_read calls, got {}",
        max_conc.load(Ordering::SeqCst)
    );
    assert_eq!(
        barrier_saw.load(Ordering::SeqCst),
        0,
        "write_barrier must never overlap with in-flight file_read calls"
    );
    assert!(
        elapsed < Duration::from_millis(520),
        "parallel read batches took too long: {elapsed:?}"
    );

    let snap = rt.open_thread(&created.id).unwrap();
    let action_targets: Vec<String> = snap
        .items
        .iter()
        .filter_map(|it| match it {
            ConversationItem::Action { target_label, .. } => Some(target_label.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(
        action_targets,
        vec!["a.rs", "tool15", "b.rs", "c.rs", "out.rs", "d.rs", "e.rs"],
        "SQLite item order must strictly preserve model call order"
    );

    srv.await.unwrap();
}

#[tokio::test]
async fn p1_auto_compact_heals_context_overflow_400_and_triggers_on_90_percent_pressure() {
    // --- Part A: Reactive HTTP 400 context_length_exceeded auto-compaction & retry ---
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        let normal;
        // 1) Turn 1 normal completion
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            normal = read_http_request(&mut sock).await.body;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"第一轮长历史回复内容完毕\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_t1\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 2) Turn 2 first attempt -> simulated HTTP 400 context_length_exceeded!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let req_text = serde_json::to_string(&req.body).unwrap();
            assert!(
                req_text.contains("ANCIENT_TURN1_MARKER"),
                "initial attempt should contain uncompacted turn 1 history"
            );
            let err_json = "{\"error\":{\"code\":\"context_length_exceeded\",\"message\":\"This model's maximum context length is 8192 tokens. However, your messages resulted in 9400 tokens.\"}}";
            let resp = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                err_json.len(),
                err_json
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 3) Auto-compaction model summary call
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let summary = read_http_request(&mut sock).await.body;
            for key in ["instructions", "tools", "reasoning", "prompt_cache_key"] {
                assert_eq!(normal.get(key), summary.get(key), "{key}");
            }
            assert!(summary["tools"].as_array().unwrap().len() > 0);
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"1. 目标：验证溢出自愈摘要\\n2. 已完成：第一轮梳理\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sum\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 4) Turn 2 automatic retry after auto-compaction -> succeeds!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let req_text = serde_json::to_string(&req.body).unwrap();
            assert!(
                !req_text.contains("ANCIENT_TURN1_MARKER"),
                "retried request must exclude compacted raw turn 1 text"
            );
            assert!(
                req_text.contains("验证溢出自愈摘要"),
                "retried request must carry compaction summary"
            );
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"溢出自愈续跑成功！\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_t2_ok\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, Some(Arc::new(CountingToolProvider::new()))).unwrap();
    rt.save_provider(SaveProviderInput {
        id: Some("local-ac".into()),
        name: "Local AutoCompact".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{addr}/v1"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "gpt-5.4".into(),
            label: "GPT-5.4".into(),
        }],
        default_model: "gpt-5.4".into(),
        capabilities: None,
    })
    .unwrap();

    let created = rt
        .create_thread(CreateThreadInput {
            title: None,
            provider_id: Some("local-ac".into()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: created.id.clone(),
            client_command_id: "cmd-ac-1".into(),
            text: format!("ANCIENT_TURN1_MARKER {}", "历史背景描述 ".repeat(40)),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: created.id.clone(),
            client_command_id: "cmd-ac-2".into(),
            text: "请继续执行第二轮任务".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

    let snap = rt.open_thread(&created.id).unwrap();
    assert_eq!(snap.turns.last().unwrap().status, TurnStatus::Completed);
    assert!(
        snap.context_usage
            .as_ref()
            .is_some_and(|u| u.has_compaction_summary),
        "thread must record compaction summary after auto-healing"
    );
    // Lossless local history preserved in UI snapshot!
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::UserMessage { text, .. } if text.contains("ANCIENT_TURN1_MARKER")
    )));
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::SystemNotice { text, .. } if text.contains("检测到上下文长度超限，已自动压缩")
    )));
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::AssistantMessage { text, .. } if text == "溢出自愈续跑成功！"
    )));

    srv.await.unwrap();

    // --- Part B: Proactive >= 90% pressure watermark auto-compaction before Round 0 ---
    let listener_b = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_b = listener_b.local_addr().unwrap();

    let srv_b = tokio::spawn(async move {
        // 1) Turn 1 reports 3,850 / 4,096 tokens (~94% usage >= 90% watermark)
        {
            let (mut sock, _) = listener_b.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"第一轮已接近窗口上限\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_b1\",\"status\":\"completed\",\"usage\":{\"input_tokens\":3700,\"output_tokens\":150}}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 2) Turn 2 proactively triggers summary call BEFORE sending Turn 2's main step!
        {
            let (mut sock, _) = listener_b.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let req_text = serde_json::to_string(&req.body).unwrap();
            assert!(
                req_text.contains("工作交接摘要"),
                "expected proactive pressure summary call first, got: {req_text}"
            );
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"1. 目标：90%水位预警压缩摘要\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_bsum\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // 3) Turn 2 main step immediately receives compacted context without needing HTTP 400!
        {
            let (mut sock, _) = listener_b.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let req_text = serde_json::to_string(&req.body).unwrap();
            assert!(!req_text.contains("PRESSURE_RAW_TURN1_MARKER"));
            assert!(req_text.contains("90%水位预警压缩摘要"));
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"主动压缩后顺利完成第二轮！\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_b2\",\"status\":\"completed\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                sse.len(),
                sse
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let rt_b = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    rt_b.save_provider(SaveProviderInput {
        id: Some("local-pressure".into()),
        name: "Local Pressure".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{addr_b}/v1"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "mini-4k".into(),
            label: "Mini 4K".into(),
        }],
        default_model: "mini-4k".into(),
        capabilities: Some(sudex_protocol::ModelCapabilities {
            context_window: Some(4_096),
            ..Default::default()
        }),
    })
    .unwrap();

    let th_b = rt_b
        .create_thread(CreateThreadInput {
            title: None,
            provider_id: Some("local-pressure".into()),
            model_id: Some("mini-4k".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: tb1, .. } = rt_b
        .start_turn(StartTurnInput {
            thread_id: th_b.id.clone(),
            client_command_id: "cmd-pr-1".into(),
            text: "PRESSURE_RAW_TURN1_MARKER 第一轮输入".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt_b.wait_for_turn(&tb1.id).await.unwrap().status, TurnStatus::Completed);

    let StartTurnOutcome::Started { turn: tb2, .. } = rt_b
        .start_turn(StartTurnInput {
            thread_id: th_b.id.clone(),
            client_command_id: "cmd-pr-2".into(),
            text: "第二轮输入".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt_b.wait_for_turn(&tb2.id).await.unwrap().status, TurnStatus::Completed);

    let snap_b = rt_b.open_thread(&th_b.id).unwrap();
    assert!(snap_b.items.iter().any(|it| matches!(
        it,
        ConversationItem::SystemNotice { text, .. } if text.contains("上下文接近窗口上限，已自动压缩")
    )));
    assert!(snap_b.items.iter().any(|it| matches!(
        it,
        ConversationItem::AssistantMessage { text, .. } if text == "主动压缩后顺利完成第二轮！"
    )));

    srv_b.await.unwrap();
}

#[tokio::test]
async fn batch1_spill_store_workspace_isolation_monotonic_seq_and_protocol_guards() {
    // --- 1. SpillStore + tool_output_read + strictly monotonic event seq + cross-project workspace isolation ---
    struct ScopedSpillTestProvider {
        seen_workspaces: Mutex<Vec<Option<String>>>,
    }

    impl ToolProvider for ScopedSpillTestProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            vec![
                ToolSpec {
                    name: "big_build_log".into(),
                    description: "Emit a 90KB build log".into(),
                    input_schema: json!({ "type": "object", "properties": {} }),
                },
                ToolSpec {
                    name: "probe_ws".into(),
                    description: "Check call.workspace_root".into(),
                    input_schema: json!({ "type": "object", "properties": {} }),
                },
            ]
        }

        fn workspace_info(&self) -> WorkspaceInfo {
            WorkspaceInfo {
                root_path: Some("D:/ProjectA_Global".into()),
                display_name: Some("ProjectA_Global".into()),
                is_git_repo: true,
                git_branch: None,
                has_sukit_skill: false,
                has_sukit_checker: false,
                recent_workspaces: Vec::new(),
            }
        }

        fn resolve_referenced_file_in(
            &self,
            workspace_root: Option<&str>,
            rel_path: &str,
        ) -> Result<(String, String), String> {
            Ok((
                rel_path.to_string(),
                format!("BOUND_WS={}", workspace_root.unwrap_or("NONE")),
            ))
        }

        fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
            matches!(tool_name, "big_build_log" | "probe_ws")
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            let name = call.name.clone();
            Box::pin(async move {
                Ok(PreparedAction {
                    verb: "执行测试工具".into(),
                    target_label: name,
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                })
            })
        }

        fn execute<'a>(
            &'a self,
            call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            let name = call.name.clone();
            let ws = call.workspace_root.clone();
            self.seen_workspaces.lock().unwrap().push(ws.clone());
            Box::pin(async move {
                if name == "big_build_log" {
                    let mut lines = Vec::with_capacity(1400);
                    lines.push("TOP_DIAG_001: crate header check started".to_string());
                    for idx in 2..=1350 {
                        if idx == 700 {
                            lines.push(
                                "error[E9999]: MIDDLE_SECRET_DIAGNOSTIC_700 unresolved symbol foo_bar"
                                    .to_string(),
                            );
                        } else {
                            lines.push(format!(
                                "   Compiling module_{idx:04} v0.1.0 (padding diagnostic line to exceed 24KiB threshold cleanly)"
                            ));
                        }
                    }
                    lines.push("TAIL_LINKER_EXIT_99: linking with `link.exe` failed: exit code 1120".to_string());
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: lines.join("\n"),
                        detail: Some("退出码 101".into()),
                        diff_preview: None,
                        exit_code: Some(101),
                        artifact_ref: None,
                    })
                } else {
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: format!("TOOL_RAN_IN={}", ws.unwrap_or_else(|| "NONE".into())),
                        detail: None,
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
            })
        }

        fn query<'a>(&'a self, _op: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Succeeded) })
        }

        fn cancel<'a>(&'a self, _op: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        // Thread A slow stream (keeps Project A actively running in the background!)
        let (mut sock_a, _) = listener.accept().await.unwrap();
        let _ = read_http_request(&mut sock_a).await;

        // Thread B Round 0: verify @file came from Project B (NOT Project A!) and call big_build_log + probe_ws in parallel!
        {
            let (mut sock_b0, _) = listener.accept().await.unwrap();
            let req_b0 = read_http_request(&mut sock_b0).await;
            let body_str = serde_json::to_string(&req_b0.body).unwrap();
            assert!(
                body_str.contains("BOUND_WS=") && body_str.contains("ProjectB_Isolated"),
                "Thread B @file must resolve against Project B even while Project A is running! got: {body_str}"
            );
            assert!(
                !body_str.contains("ProjectA_Global"),
                "Thread B must never leak Project A workspace instructions or @file!"
            );
            write_sse_headers(&mut sock_b0).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_b1\",\"call_id\":\"cb1\",\"type\":\"function_call\",\"name\":\"big_build_log\",\"arguments\":\"{}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_b2\",\"call_id\":\"cb2\",\"type\":\"function_call\",\"name\":\"probe_ws\",\"arguments\":\"{}\"}}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rb_0\",\"status\":\"completed\"}}\n\n"
            );
            sock_b0.write_all(sse.as_bytes()).await.unwrap();
        }

        // Thread B Round 1: verify inline Head + Tail + spill_id, then call `tool_output_read` to inspect middle line 700!
        {
            let (mut sock_b1, _) = listener.accept().await.unwrap();
            let req_b1 = read_http_request(&mut sock_b1).await;
            let body_str = serde_json::to_string(&req_b1.body).unwrap();
            assert!(body_str.contains("TOP_DIAG_001"), "head diagnostic must stay inline");
            assert!(
                body_str.contains("TAIL_LINKER_EXIT_99"),
                "tail linker error must NEVER be truncated away!"
            );
            assert!(
                !body_str.contains("MIDDLE_SECRET_DIAGNOSTIC_700"),
                "middle 70KB noise should be folded out of inline prompt"
            );
            assert!(body_str.contains("TOOL_RAN_IN=") && body_str.contains("ProjectB_Isolated"));

            // Extract `spill_id=` from the spilled preview!
            let marker = "spill_id=`";
            let start = body_str.find(marker).expect("expected spill_id in inline preview") + marker.len();
            let end = body_str[start..].find('`').unwrap() + start;
            let spill_id = &body_str[start..end];

            write_sse_headers(&mut sock_b1).await;
            let args_escaped = format!(
                "{{\\\"spill_id\\\":\\\"{spill_id}\\\",\\\"query\\\":\\\"MIDDLE_SECRET_DIAGNOSTIC_700\\\"}}"
            );
            let sse = format!(
                "data: {{\"type\":\"response.output_item.done\",\"item\":{{\"id\":\"fc_b3\",\"call_id\":\"cb3\",\"type\":\"function_call\",\"name\":\"tool_output_read\",\"arguments\":\"{args_escaped}\"}}}}\n\n\
                     data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"rb_1\",\"status\":\"completed\"}}}}\n\n"
            );
            sock_b1.write_all(sse.as_bytes()).await.unwrap();
        }

        // Thread B Round 2: receives exact middle diagnostic from SpillStore and finishes!
        {
            let (mut sock_b2, _) = listener.accept().await.unwrap();
            let req_b2 = read_http_request(&mut sock_b2).await;
            let body_str = serde_json::to_string(&req_b2.body).unwrap();
            assert!(
                body_str.contains("L700: error[E9999]: MIDDLE_SECRET_DIAGNOSTIC_700"),
                "tool_output_read must recover exact middle diagnostic from SpillStore! got: {body_str}"
            );
            write_sse_headers(&mut sock_b2).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已通过 SpillStore 定位中段与末尾编译错误！\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rb_2\",\"status\":\"completed\"}}\n\n"
            );
            sock_b2.write_all(sse.as_bytes()).await.unwrap();
        }

        // Now finish Thread A cleanly
        write_sse_headers(&mut sock_a).await;
        let sse_a = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"Project A 完成\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"ra_0\",\"status\":\"completed\"}}\n\n"
        );
        sock_a.write_all(sse_a.as_bytes()).await.unwrap();
    });

    let tmp = tempfile::tempdir().unwrap();
    let tools = Arc::new(ScopedSpillTestProvider {
        seen_workspaces: Mutex::new(Vec::new()),
    });
    let rt = SuDexRuntime::open(
        &tmp.path().join("batch1.db"),
        Arc::new(MemorySecretStore::new()),
        Arc::clone(&tools) as Arc<dyn ToolProvider>,
    )
    .unwrap();

    let mut sub_rx = rt.subscribe();
    let seq_collector = tokio::spawn(async move {
        let mut seqs = Vec::new();
        while let Ok(ev) = sub_rx.recv().await {
            seqs.push(ev.seq);
        }
        seqs
    });

    rt.save_provider(SaveProviderInput {
        id: Some("local-b1".into()),
        name: "Local Batch1".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{addr}/v1"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "gpt-5.4".into(),
            label: "GPT-5.4".into(),
        }],
        default_model: "gpt-5.4".into(),
        capabilities: None,
    })
    .unwrap();

    let th_a = rt
        .create_thread(CreateThreadInput {
            title: Some("Project A Thread".into()),
            workspace_root: Some("D:/ProjectA_Global".into()),
            provider_id: Some("local-b1".into()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();
    let th_b = rt
        .create_thread(CreateThreadInput {
            title: Some("Project B Thread".into()),
            workspace_root: Some("D:/ProjectB_Isolated".into()),
            provider_id: Some("local-b1".into()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: turn_a, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th_a.id.clone(),
            client_command_id: "cmd-a".into(),
            text: "在 A 项目后台长跑".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    // Give Thread A 30ms to enter in-flight HTTP wait
    tokio::time::sleep(Duration::from_millis(30)).await;

    let StartTurnOutcome::Started { turn: turn_b, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th_b.id.clone(),
            client_command_id: "cmd-b".into(),
            text: "在 B 项目分析编译日志".into(),
            referenced_files: vec!["src/main.rs".into()],
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    assert_eq!(rt.wait_for_turn(&turn_b.id).await.unwrap().status, TurnStatus::Completed);
    assert_eq!(rt.wait_for_turn(&turn_a.id).await.unwrap().status, TurnStatus::Completed);
    srv.await.unwrap();

    // Verify strictly monotonic ascending event sequences!
    drop(rt);
    let observed_seqs = seq_collector.await.unwrap();
    assert!(!observed_seqs.is_empty());
    for pair in observed_seqs.windows(2) {
        assert!(
            pair[0] < pair[1],
            "broadcast RuntimeEvent seq must be strictly ascending, saw {} then {}",
            pair[0],
            pair[1]
        );
    }

    // --- 2. Protocol guards: `supports_tools=false` omits tools + Chat Gemini `extra_content` roundtrip + non-SSE length interruption ---
    let listener_p = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr_p = listener_p.local_addr().unwrap();

    let srv_p = tokio::spawn(async move {
        // (a) `supports_tools = false` -> request MUST NOT contain `"tools"`!
        for _ in 0..2 {
            let (mut sock, _) = listener_p.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            assert!(
                req.body.get("tools").is_none(),
                "supports_tools=false model must not receive tools schema! got: {}",
                req.body
            );
            let json_len = "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"被截断的半截JSON\",\"tool_calls\":[{\"id\":\"c_bad\",\"type\":\"function\",\"function\":{\"name\":\"probe_ws\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"length\"}]}";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                json_len.len(),
                json_len
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // (b) Gemini/OpenRouter `extra_content` (`thought_signature`) + `reasoning_details` roundtrip!
        {
            let (mut sock, _) = listener_p.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"reasoning_details\":[{\"type\":\"reasoning.encrypted\",\"data\":\"enc_openrouter_1\"}],\"tool_calls\":[{\"index\":0,\"id\":\"call_gem_1\",\"type\":\"function\",\"extra_content\":{\"google\":{\"thought_signature\":\"sig_gemini_xyz\"}},\"function\":{\"name\":\"probe_ws\",\"arguments\":\"{}\"}}]}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        {
            let (mut sock, _) = listener_p.accept().await.unwrap();
            let req2 = read_http_request(&mut sock).await;
            let req2_str = serde_json::to_string(&req2.body).unwrap();
            assert!(
                req2_str.contains("sig_gemini_xyz"),
                "step 2 must replay Gemini extra_content.google.thought_signature! got: {req2_str}"
            );
            assert!(
                req2_str.contains("enc_openrouter_1"),
                "step 2 must replay OpenRouter reasoning_details! got: {req2_str}"
            );
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"签名透传成功\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let rt_p = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(tools as Arc<dyn ToolProvider>),
    )
    .unwrap();
    let mut per_model = BTreeMap::new();
    per_model.insert(
        "chat-no-tools".to_string(),
        sudex_protocol::PerModelCapability {
            supports_tools: Some(false),
            ..Default::default()
        },
    );
    rt_p.save_provider(SaveProviderInput {
        id: Some("local-chat-guard".into()),
        name: "Local Chat Guard".into(),
        protocol: WireProtocol::OpenAiChatCompletions,
        endpoint: format!("http://{addr_p}/v1/chat/completions"),
        api_key: None,
        clear_api_key: false,
        models: vec![
            ModelOption {
                id: "chat-no-tools".into(),
                label: "Chat No Tools".into(),
            },
            ModelOption {
                id: "gemini-2.5-pro".into(),
                label: "Gemini 2.5 Pro".into(),
            },
        ],
        default_model: "chat-no-tools".into(),
        capabilities: Some(sudex_protocol::ModelCapabilities {
            per_model,
            ..Default::default()
        }),
    })
    .unwrap();

    let th_nt = rt_p
        .create_thread(CreateThreadInput {
            title: None,
            provider_id: Some("local-chat-guard".into()),
            model_id: Some("chat-no-tools".into()),
            ..Default::default()
        })
        .unwrap();
    let StartTurnOutcome::Started { turn: t_nt, .. } = rt_p
        .start_turn(StartTurnInput {
            thread_id: th_nt.id.clone(),
            client_command_id: "cmd-nt".into(),
            text: "测试无工具模型与非流式截断拦截".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(
        rt_p.wait_for_turn(&t_nt.id).await.unwrap().status,
        TurnStatus::Interrupted,
        "non-SSE finish_reason=length must mark turn Interrupted and never execute tools"
    );

    let th_gem = rt_p
        .create_thread(CreateThreadInput {
            title: None,
            workspace_root: Some("D:/ProjectGem".into()),
            provider_id: Some("local-chat-guard".into()),
            model_id: Some("gemini-2.5-pro".into()),
            ..Default::default()
        })
        .unwrap();
    let StartTurnOutcome::Started { turn: t_gem, .. } = rt_p
        .start_turn(StartTurnInput {
            thread_id: th_gem.id.clone(),
            client_command_id: "cmd-gem".into(),
            text: "测试 Gemini 思考签名工具回传".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(rt_p.wait_for_turn(&t_gem.id).await.unwrap().status, TurnStatus::Completed);
    srv_p.await.unwrap();
}

#[tokio::test]
async fn batch2_steer_mid_turn_followup_fifo_queue_and_fork_thread_history() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (step1_entered_tx, step1_entered_rx) = oneshot::channel::<()>();
    let (release_step1_tx, release_step1_rx) = oneshot::channel::<()>();

    let srv = tokio::spawn(async move {
        // Request 1: Turn 1 initial request -> pauses until test enqueues Steer + 2 FollowUps
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req1 = read_http_request(&mut sock).await;
            let req1_str = req1.body.to_string();
            assert!(req1_str.contains("第一轮主任务"));
            let _ = step1_entered_tx.send(());
            let _ = release_step1_rx.await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"初版方案草稿\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Request 2: Same Turn 1 continues immediately after consuming Steer!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req2 = read_http_request(&mut sock).await;
            let req2_str = req2.body.to_string();
            assert!(
                req2_str.contains("插话纠偏：改用零拷贝切片"),
                "Steer prompt must be injected into active Turn 1 before completion! got: {req2_str}"
            );
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"已按插话改用零拷贝切片定稿\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        // Request 3: Auto-drained FollowUp #2 (since FollowUp #1 was cancelled!)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req3 = read_http_request(&mut sock).await;
            let req3_str = req3.body.to_string();
            assert!(
                req3_str.contains("排队任务二：补充边界单测"),
                "Remaining FollowUp must auto-start in FIFO order! got: {req3_str}"
            );
            assert!(
                !req3_str.contains("排队任务一：待撤回"),
                "Cancelled FollowUp must never reach model! got: {req3_str}"
            );
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"choices\":[{\"delta\":{\"content\":\"边界单测已补齐\"},\"finish_reason\":\"stop\"}]}\n\n",
                "data: [DONE]\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    rt.save_provider(SaveProviderInput {
        id: Some("local-b2".into()),
        name: "Local Batch2".into(),
        protocol: WireProtocol::OpenAiChatCompletions,
        endpoint: format!("http://{addr}/v1/chat/completions"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "b2-model".into(),
            label: "Batch2 Model".into(),
        }],
        default_model: "b2-model".into(),
        capabilities: None,
    })
    .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: Some("双轨队列测试".into()),
            provider_id: Some("local-b2".into()),
            model_id: Some("b2-model".into()),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn: turn1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-b2-t1".into(),
            text: "第一轮主任务".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    step1_entered_rx.await.unwrap();

    // Enqueue 1 Steer + 2 FollowUps while Turn 1 is actively running
    let snap_q1 = rt
        .enqueue_prompt(EnqueuePromptInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-b2-steer".into(),
            mode: InboxDeliveryMode::Steer,
            text: "插话纠偏：改用零拷贝切片".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(snap_q1.queued_prompts.len(), 1);

    let snap_q2 = rt
        .enqueue_prompt(EnqueuePromptInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-b2-fu1".into(),
            mode: InboxDeliveryMode::FollowUp,
            text: "排队任务一：待撤回".into(),
            ..Default::default()
        })
        .unwrap();
    let fu1_id = snap_q2
        .queued_prompts
        .iter()
        .find(|q| q.client_command_id == "cmd-b2-fu1")
        .unwrap()
        .id
        .clone();

    let snap_q3 = rt
        .enqueue_prompt(EnqueuePromptInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-b2-fu2".into(),
            mode: InboxDeliveryMode::FollowUp,
            text: "排队任务二：补充边界单测".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(snap_q3.queued_prompts.len(), 3);

    // Cancel FollowUp #1 before Turn 1 finishes
    let snap_after_cancel = rt
        .cancel_queued_prompt(CancelQueuedPromptInput {
            thread_id: th.id.clone(),
            queue_id: fu1_id,
        })
        .unwrap();
    assert_eq!(snap_after_cancel.queued_prompts.len(), 2);

    let summaries_mid = rt.list_threads().unwrap();
    let sum_mid = summaries_mid.iter().find(|s| s.id == th.id).unwrap();
    assert_eq!(sum_mid.queued_count, 2);
    assert_eq!(sum_mid.running_turn_id.as_deref(), Some(turn1.id.as_str()));

    // Release Step 1 -> Turn 1 consumes Steer, completes, and automatically drains FollowUp #2 as Turn 2!
    let _ = release_step1_tx.send(());
    assert_eq!(
        rt.wait_for_turn(&turn1.id).await.unwrap().status,
        TurnStatus::Completed
    );

    // Wait for auto-chained Turn 2 to finish
    srv.await.unwrap();
    for _ in 0..50 {
        let s = rt.open_thread(&th.id).unwrap();
        if s.turns.len() >= 2 && s.turns.iter().all(|t| t.status == TurnStatus::Completed) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let final_snap = rt.open_thread(&th.id).unwrap();
    assert_eq!(final_snap.turns.len(), 2);
    assert!(final_snap.queued_prompts.is_empty());
    let turn2_id = final_snap.turns[1].id.clone();

    // Verify Steer user message belongs to Turn 1, while FollowUp #2 belongs to Turn 2
    let steer_msg_turn = final_snap.items.iter().find_map(|it| match it {
        ConversationItem::UserMessage { turn_id, text, .. }
            if text.contains("插话纠偏：改用零拷贝切片") =>
        {
            Some(turn_id.clone())
        }
        _ => None,
    });
    assert_eq!(steer_msg_turn.as_deref(), Some(turn1.id.as_str()));

    // Test fork_thread:
    // 1) before_turn=true on Turn 2 ("编辑并分叉") -> keeps only Turn 1!
    let forked_before_t2 = rt
        .fork_thread(ForkThreadInput {
            source_thread_id: th.id.clone(),
            up_to_turn_id: Some(turn2_id.clone()),
            before_turn: true,
            mode: None,
            title: None,
        })
        .unwrap();
    assert_ne!(forked_before_t2.id, th.id);
    assert_eq!(forked_before_t2.turns.len(), 1);
    assert_ne!(forked_before_t2.turns[0].id, turn1.id);
    assert!(forked_before_t2.title.ends_with(" · 分叉"));

    // 2) before_turn=false on Turn 2 ("从此处分叉") -> keeps Turn 1 + Turn 2 and indexes FTS!
    let forked_full = rt
        .fork_thread(ForkThreadInput {
            source_thread_id: th.id.clone(),
            up_to_turn_id: Some(turn2_id.clone()),
            before_turn: false,
            mode: Some(sudex_protocol::ForkMode::Inclusive),
            title: Some("零拷贝分叉实验".into()),
        })
        .unwrap();
    assert_eq!(forked_full.turns.len(), 2);
    let search_res = rt.search_history("零拷贝切片定稿").unwrap();
    assert!(
        search_res.hits.iter().any(|h| h.thread_id == forked_full.id),
        "Forked thread items must be FTS-searchable!"
    );

    // 3) ForkMode::SummarySeed -> clean 0-turn summary-seeded thread without bulky tool logs!
    let forked_seed = rt
        .fork_thread(ForkThreadInput {
            source_thread_id: th.id.clone(),
            up_to_turn_id: Some(turn2_id),
            before_turn: false,
            mode: Some(sudex_protocol::ForkMode::SummarySeed),
            title: None,
        })
        .unwrap();
    assert_eq!(forked_seed.turns.len(), 0);
    assert!(forked_seed.title.ends_with(" · 摘要分叉"));
    assert_eq!(
        forked_seed
            .context_usage
            .as_ref()
            .map(|u| u.has_compaction_summary),
        Some(true)
    );
    assert!(forked_seed.items.iter().any(|item| matches!(
        item,
        ConversationItem::SystemNotice { text, .. } if text.contains("净空分叉")
    )));

    // 4) Pinning + pre-chat context_window_override lock
    let pinned_snap = rt
        .set_thread_pinned(sudex_protocol::SetThreadPinnedInput {
            thread_id: forked_seed.id.clone(),
            pinned: true,
        })
        .unwrap();
    assert!(pinned_snap.pinned);
    assert!(
        rt.update_thread_settings(UpdateThreadSettingsInput {
            thread_id: forked_seed.id.clone(),
            reasoning_effort: None,
            approval_mode: None,
            fast_mode: None,
            context_window_override: Some(128_000),
            clear_context_window_override: false,
        })
        .is_err(),
        "Existing thread with history must reject context_window_override modification"
    );
    let empty_th = rt
        .create_thread(CreateThreadInput {
            title: Some("未开启的新会话".into()),
            scope_label: None,
            workspace_root: None,
            isolate_worktree: false,
            provider_id: Some("openai".into()),
            model_id: Some("gpt-5.4".into()),
            reasoning_effort: None,
            approval_mode: Some(ApprovalMode::FullAccess),
            context_window_override: Some(128_000),
        })
        .unwrap();
    assert_eq!(empty_th.approval_mode, ApprovalMode::FullAccess);
    assert!(!empty_th.fast_mode);
    assert_eq!(empty_th.context_window_override, Some(128_000));
    assert_eq!(
        empty_th.context_usage.as_ref().map(|u| u.context_window),
        Some(128_000)
    );
    let updated_empty = rt
        .update_thread_settings(UpdateThreadSettingsInput {
            thread_id: empty_th.id.clone(),
            reasoning_effort: None,
            approval_mode: None,
            fast_mode: Some(true),
            context_window_override: Some(256_000),
            clear_context_window_override: false,
        })
        .unwrap();
    assert!(updated_empty.fast_mode);
    assert_eq!(updated_empty.context_window_override, Some(256_000));
    assert_eq!(
        updated_empty.context_usage.as_ref().map(|u| u.context_window),
        Some(256_000)
    );
}

struct Batch3FsToolProvider {
    root: PathBuf,
    completed_edits: Mutex<HashMap<(String, String), crate::tools::RecordedFileEdit>>,
}

impl Batch3FsToolProvider {
    fn new(root: PathBuf) -> Self {
        Self {
            root,
            completed_edits: Mutex::new(HashMap::new()),
        }
    }

    fn sha256_bytes(bytes: &[u8]) -> String {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        h.update(bytes);
        format!("{:x}", h.finalize())
    }
}

impl ToolProvider for Batch3FsToolProvider {
    fn resolve_referenced_file_in(
        &self,
        root: Option<&str>,
        rel: &str,
    ) -> Result<(String, String), String> {
        let root = root.map(Path::new).unwrap_or(&self.root);
        let text = std::fs::read_to_string(root.join(rel)).map_err(|e| e.to_string())?;
        Ok((rel.to_owned(), text))
    }

    fn tools(&self) -> Vec<ToolSpec> {
        vec![
            ToolSpec {
                name: "workspace_search".into(),
                description: "只读搜索".into(),
                input_schema: serde_json::json!({ "type": "object" }),
            },
            ToolSpec {
                name: "file_edit".into(),
                description: "受控写文件".into(),
                input_schema: serde_json::json!({ "type": "object" }),
            },
            ToolSpec {
                name: "sukit_check".into(),
                description: "检查边界".into(),
                input_schema: json!({"type": "object"}),
            },
            ToolSpec {
                name: "command_run".into(),
                description: "运行命令".into(),
                input_schema: serde_json::json!({ "type": "object" }),
            },
        ]
    }

    fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
        tool_name == "workspace_search"
    }

    fn supports_workspace_auto(
        &self,
        call: &ToolCallRequest,
        _prepared: &PreparedAction,
    ) -> bool {
        call.name == "file_edit"
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
        let name = call.name.clone();
        let path = call
            .arguments
            .get("path")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown")
            .to_string();
        Box::pin(async move {
            match name.as_str() {
                "workspace_search" => Ok(PreparedAction {
                    verb: "搜索代码".into(),
                    target_label: ".".into(),
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                }),
                "file_edit" => Ok(PreparedAction {
                    verb: "修改文件".into(),
                    target_label: path.clone(),
                    detail: None,
                    requires_approval: true,
                    approval_category: Some("file_edit".into()),
                    approval_title: Some(format!("确认修改 {path}")),
                    approval_steps: vec![format!("修改 {path}")],
                    plan_digest: Some(format!("digest-{path}")),
                    diff_preview: Some(format!("--- a/{path}\n+++ b/{path}\n")),
                }),
                "command_run" | "sukit_check" => Ok(PreparedAction {
                    verb: "运行命令".into(),
                    target_label: "gen-dirty".into(),
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                }),
                other => Err(format!("未知工具: {other}")),
            }
        })
    }

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        _permit: ExecutionPermit,
        _cancel_rx: &'a mut tokio::sync::watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        let call_clone = call.clone();
        Box::pin(async move {
            match call_clone.name.as_str() {
                "workspace_search" => Ok(ToolExecutionOutput {
                    operation_id: None,
                    state: OperationState::Succeeded,
                    output_text: "src/a.rs:1: pub fn a() {}".into(),
                    detail: Some("命中 1 处".into()),
                    diff_preview: None,
                    exit_code: Some(0),
                    artifact_ref: None,
                }),
                "file_edit" => {
                    let rel = call_clone
                        .arguments
                        .get("path")
                        .and_then(|v| v.as_str())
                        .unwrap()
                        .to_string();
                    let content = call_clone
                        .arguments
                        .get("content")
                        .and_then(|v| v.as_str())
                        .unwrap();
                    let full = self.root.join(&rel);
                    if let Some(parent) = full.parent() {
                        std::fs::create_dir_all(parent).unwrap();
                    }
                    let existed_before = full.exists();
                    let old_bytes = if existed_before {
                        std::fs::read(&full).unwrap()
                    } else {
                        Vec::new()
                    };
                    let new_bytes = content.as_bytes().to_vec();
                    std::fs::write(&full, &new_bytes).unwrap();
                    let undo_tok = format!("undo-{}-{}", call_clone.turn_id, call_clone.tool_call_id);
                    let rec = crate::tools::RecordedFileEdit {
                        undo_token: undo_tok,
                        file_path: rel.clone(),
                        existed_before,
                        existed_after: true,
                        old_sha256: Self::sha256_bytes(&old_bytes),
                        new_sha256: Self::sha256_bytes(&new_bytes),
                        old_bytes,
                        new_bytes,
                    };
                    self.completed_edits
                        .lock()
                        .unwrap()
                        .insert((call_clone.turn_id, call_clone.tool_call_id), rec);
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: format!("updated {rel}"),
                        detail: Some(format!("已更新 {rel}")),
                        diff_preview: Some(format!("--- a/{rel}\n+++ b/{rel}\n+{content}\n")),
                        exit_code: Some(0),
                        artifact_ref: Some(rel),
                    })
                }
                "sukit_check" => {
                    let findings = call_clone.arguments["count"].as_u64().unwrap();
                    let mut report = json!({"ok": findings == 0, "activeFindingsCount": findings});
                    if findings == 2 {
                        report["findings"] = json!(["E_BOUNDARY ".repeat(3000)]);
                    }
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: report.to_string(),
                        detail: Some(format!("检出 {findings} 项违例")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
                "command_run" => {
                    let dirty_file = self.root.join("generated_by_shell.txt");
                    std::fs::write(&dirty_file, b"shell-output\n").unwrap();
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: "wrote generated_by_shell.txt".into(),
                        detail: None,
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
                other => Err(format!("未知工具: {other}")),
            }
        })
    }

    fn take_edit_ledger_entry(
        &self,
        turn_id: &str,
        tool_call_id: &str,
    ) -> Option<crate::tools::RecordedFileEdit> {
        self.completed_edits
            .lock()
            .unwrap()
            .remove(&(turn_id.to_string(), tool_call_id.to_string()))
    }

    fn restore_file_bytes_in(
        &self,
        _workspace_root: Option<&str>,
        rel_path: &str,
        expected_current_sha256: &str,
        existed_before: bool,
        target_bytes: &[u8],
        _target_sha256: &str,
    ) -> Result<crate::tools::UndoEditResult, String> {
        let full = self.root.join(rel_path);
        let cur_bytes = std::fs::read(&full).map_err(|e| format!("读取失败: {e}"))?;
        let cur_sha = Self::sha256_bytes(&cur_bytes);
        if cur_sha != expected_current_sha256 {
            return Err(format!("外部已修改 {rel_path}"));
        }
        if existed_before {
            std::fs::write(&full, target_bytes).map_err(|e| format!("写回失败: {e}"))?;
        } else {
            let _ = std::fs::remove_file(&full);
        }
        Ok(crate::tools::UndoEditResult {
            file_path: rel_path.to_string(),
            detail: format!("已恢复 {rel_path}"),
        })
    }

    fn inspect_workspace_file_sha256(
        &self,
        _workspace_root: Option<&str>,
        rel_path: &str,
    ) -> Result<Option<String>, String> {
        let full = self.root.join(rel_path);
        if !full.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
        Ok(Some(Self::sha256_bytes(&bytes)))
    }

    fn capture_workspace_dirty_digest(
        &self,
        _workspace_root: Option<&str>,
    ) -> Option<BTreeMap<String, crate::tools::WorkspaceFileDigest>> {
        let mut map = BTreeMap::new();
        for entry in std::fs::read_dir(&self.root).ok()?.flatten() {
            let path = entry.path();
            if path.is_file() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let bytes = std::fs::read(&path).ok()?;
                map.insert(
                    name,
                    crate::tools::WorkspaceFileDigest {
                        status_code: "F".into(),
                        sha256: Some(Self::sha256_bytes(&bytes)),
                    },
                );
            }
        }
        Some(map)
    }

    fn compute_unified_diff(
        &self,
        rel_path: &str,
        old_text: &str,
        new_text: &str,
    ) -> Option<(String, u32, u32)> {
        Some((
            format!("--- a/{rel_path}\n+++ b/{rel_path}\n-{old_text}\n+{new_text}\n"),
            1,
            1,
        ))
    }

    fn read_file_preview_in(
        &self,
        _workspace_root: Option<&str>,
        rel_path: &str,
        focus_line: Option<usize>,
        _context_lines: usize,
    ) -> Result<FilePreviewResult, String> {
        let text = std::fs::read_to_string(self.root.join(rel_path)).map_err(|e| e.to_string())?;
        let lines: Vec<sudex_protocol::FilePreviewLine> = text
            .lines()
            .enumerate()
            .map(|(idx, l)| sudex_protocol::FilePreviewLine {
                line_number: idx + 1,
                text: l.to_string(),
            })
            .collect();
        let total = lines.len();
        Ok(FilePreviewResult {
            path: rel_path.to_string(),
            total_lines: total,
            start_line: 1,
            end_line: total,
            focus_line,
            lines,
        })
    }

    fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
        Box::pin(async { Ok(OperationState::Succeeded) })
    }

    fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}

fn r2_thread(
    rt: &SuDexRuntime,
    endpoint: String,
    protocol: WireProtocol,
    model: &str,
    root: Option<&Path>,
) -> ThreadSnapshot {
    let provider = rt
        .save_provider(SaveProviderInput {
            id: Some("r2-loopback".into()),
            name: "R2".into(),
            protocol,
            endpoint,
            api_key: None,
            clear_api_key: false,
            capabilities: None,
            models: vec![ModelOption {
                id: model.into(),
                label: model.into(),
            }],
            default_model: model.into(),
        })
        .unwrap();
    rt.create_thread(CreateThreadInput {
        provider_id: Some(provider.id),
        model_id: Some(model.into()),
        workspace_root: root.map(|p| p.display().to_string()),
        approval_mode: Some(ApprovalMode::WorkspaceAuto),
        ..Default::default()
    })
    .unwrap()
}

async fn run_mock_turn(rt: &Arc<SuDexRuntime>, thread: &str, prompt: &str) -> TurnStatus {
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.into(),
            text: prompt.into(),
            client_command_id: prompt.into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected a new turn")
    };
    tokio::time::timeout(Duration::from_secs(15), rt.wait_for_turn(&turn.id))
        .await
        .unwrap()
        .unwrap()
        .status
}

#[tokio::test]
async fn ultra_and_custom_workflows_change_only_the_current_turn_context() {
    let ws = tempfile::tempdir().unwrap();
    let commands = ws.path().join(".claude/commands");
    std::fs::create_dir_all(&commands).unwrap();
    std::fs::write(
        commands.join("fix-issue.md"),
        "---\r\ndescription: ISSUE-DESCRIPTION\r\n---\r\nInvestigate $ARGUMENTS",
    )
    .unwrap();
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let thread = r2_thread(
        &rt,
        format!("http://{}/v1", listener.local_addr().unwrap()),
        WireProtocol::OpenAiResponses,
        "gpt-5.4",
        Some(ws.path()),
    );
    let server = tokio::spawn(async move {
        let mut prefix = None;
        for round in 0..3 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await.body;
            let system = req["instructions"].as_str().unwrap();
            assert!(!system.contains("Ultra 深度编排模式") && !system.contains("fix-issue"));
            assert!(!req.to_string().contains("ISSUE-DESCRIPTION"));
            let head = serde_json::to_vec(&(system, &req["tools"])).unwrap();
            assert_eq!(prefix.get_or_insert_with(|| head.clone()), &head);
            let last = req["input"].as_array().unwrap().last().unwrap().to_string();
            assert_eq!(last.contains("Ultra 深度编排模式"), round == 1);
            assert_eq!(last.contains("已从 Ultra 切回常规推理档位"), round == 2);
            assert_eq!(last.contains("[自定义工作流指令: /fix-issue]"), round == 1);
            assert_eq!(last.contains("Investigate #42"), round == 1);
            assert!(!last.contains("$ARGUMENTS"));
            write_sse_headers(&mut sock).await;
            sock.write_all(b"data: {\"type\":\"response.output_text.delta\",\"delta\":\"ok\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{}}\n\n").await.unwrap();
        }
    });
    for (index, effort) in [
        ReasoningEffort::Medium,
        ReasoningEffort::Ultra,
        ReasoningEffort::High,
    ]
    .into_iter()
    .enumerate()
    {
        if index == 2 {
            // The desktop effort picker persists its setting before submitting the turn.
            rt.update_thread_settings(UpdateThreadSettingsInput {
                thread_id: thread.id.clone(),
                reasoning_effort: Some(effort),
                ..Default::default()
            }).unwrap();
        }
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: format!("effort-{index}"),
                text: if index == 1 {
                    "/fix-issue #42"
                } else {
                    "继续"
                }
                .into(),
                reasoning_effort: Some(effort),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected started turn")
        };
        let done = tokio::time::timeout(Duration::from_secs(10), rt.wait_for_turn(&turn.id))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        assert_ne!(
            rt.open_thread(&thread.id)
                .unwrap()
                .context_usage
                .unwrap()
                .cache_status_note
                .as_deref(),
            Some("系统规则或工作区已变更")
        );
    }
    server.await.unwrap();
}

#[test]
fn commit_workflow_is_opt_in_and_project_commands_override_global_and_builtin() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = tmp.path().join("workspace");
    let project = workspace.join(".claude/commands");
    let user = tmp.path().join("home/.agents");
    std::fs::create_dir_all(&project).unwrap();
    std::fs::create_dir_all(user.join("commands")).unwrap();
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig {
            global_skill_roots: Some(vec![(user.join("skills"), "global".into())]),
            ..Default::default()
        },
        Arc::new(MemorySecretStore::new()),
        None,
    ).unwrap();
    let context = |prompt| rt.slash_workflow_context(prompt, workspace.to_str());
    for prompt in ["ordinary message", "explain /commit", "/commitment"] {
        assert!(context(prompt).is_none());
    }
    assert!(context("/commit").unwrap().contains("[内置工作流指令: /commit 受控本地提交]"));
    std::fs::write(user.join("commands/COMMIT.md"), "global $ARGUMENTS").unwrap();
    assert_eq!(context("/commit runtime").unwrap(), "[自定义工作流指令: /commit]\nglobal runtime");
    std::fs::write(project.join("commit.md"), "project $ARGUMENTS").unwrap();
    assert_eq!(context("/commit runtime").unwrap(), "[自定义工作流指令: /commit]\nproject runtime");
}

#[tokio::test]
async fn steer_context_preserves_tool_prefix_and_forks_by_message() {
    let ws = tempfile::tempdir().unwrap();
    let root = ws.path();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::create_dir_all(root.join(".claude/commands")).unwrap();
    std::fs::write(root.join("first.txt"), "FIRST\0-BLOCK").unwrap();
    std::fs::write(root.join("sub/new.txt"), "STEER\0-BLOCK").unwrap();
    std::fs::write(root.join("sub/AGENTS.md"), "SCOPED-RULE").unwrap();
    let rt = SuDexRuntime::open_in_memory_with_config(
        SuDexRuntimeConfig { global_skill_roots: Some(vec![]), ..Default::default() },
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(Batch3FsToolProvider::new(root.to_owned()))),
    )
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let th = r2_thread(
        &rt,
        format!("http://{}/v1", listener.local_addr().unwrap()),
        WireProtocol::OpenAiChatCompletions,
        "deepseek-reasoner",
        Some(root),
    );
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "start".into(),
            text: "主任务".into(),
            referenced_files: vec!["first.txt".into()],
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected started turn")
    };

    let mut first_user = Vec::new();
    let mut diagnostic = thread_memory::ThreadMemory::default();
    let mut user_messages = Vec::new();
    for round in 0..5 {
        let (mut sock, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap();
        let req = read_http_request(&mut sock).await.body;
        let messages = req["messages"].as_array().unwrap();
        let users: Vec<_> = messages.iter().filter(|m| m["role"] == "user").collect();
        let first = serde_json::to_vec(users[0]).unwrap();
        if round == 0 {
            first_user = first;
        } else {
            assert_eq!(first, first_user);
        }
        let boundary = messages.iter().rposition(|m| m["role"] == "user").unwrap();
        assert!(messages[..boundary]
            .iter()
            .filter(|m| m["role"] == "assistant")
            .all(|m| m.get("reasoning_content").is_none()
                && m.get("reasoning_details").is_none()));
        assert!(!messages
            .windows(2)
            .any(|pair| pair[0]["role"] == "user" && pair[1]["role"] == "user"));
        diagnostic.record_request(&req, "segment", None);
        assert_ne!(diagnostic.cache_note, Some("历史消息前缀已重整"));
        if round == 1 || round == 3 {
            let tool_step = messages[boundary + 1..]
                .iter()
                .find(|m| m.get("tool_calls").is_some())
                .unwrap();
            assert_eq!(tool_step["reasoning_content"], "TOOL-THINKING");
            assert_eq!(tool_step["reasoning_details"], json!([{"step": round - 1}]));
            if round == 3 {
                std::fs::write(root.join(".claude/commands/commit.md"), "COMMAND $ARGUMENTS").unwrap();
            }
            for text in if round == 1 {
                &["普通插话", "/commit 仅提交本轮改动"][..]
            } else {
                &["/commit one", "/commit two"][..]
            } {
                rt.enqueue_prompt(EnqueuePromptInput {
                    thread_id: th.id.clone(),
                    client_command_id: (*text).into(),
                    mode: InboxDeliveryMode::Steer,
                    text: (*text).into(),
                    referenced_files: if round == 1 {
                        vec![]
                    } else {
                        vec!["sub/new.txt".into()]
                    },
                    ..Default::default()
                })
                .unwrap();
            }
        }
        if round == 2 || round == 4 {
            assert_eq!(users.len(), if round == 2 { 2 } else { 3 });
            assert!(users[0]["content"]
                .as_str()
                .unwrap()
                .contains("FIRST-BLOCK"));
            assert!(!users[0]["content"]
                .as_str()
                .unwrap()
                .contains("STEER-BLOCK"));
            let steer = users[1]["content"].as_str().unwrap();
            assert!(steer.contains("普通插话") && steer.contains("/commit 仅提交本轮改动"));
            assert!(steer.contains("[内置工作流指令: /commit 受控本地提交]"));
            assert!(steer.contains("未经用户明确要求严禁执行 git push"));
            assert!(!users[1]["content"]
                .as_str()
                .unwrap()
                .contains("FIRST-BLOCK"));
        }
        if round == 4 {
            user_messages = users
                .iter()
                .map(|m| m["content"].as_str().unwrap().to_owned())
                .collect();
            let merged = &user_messages[2];
            assert!(!merged.contains("[内置工作流指令: /commit"));
            let (one, two) = merged.split_once("COMMAND two").unwrap();
            assert!(one.contains("COMMAND one"));
            assert_eq!(merged.matches("SCOPED-RULE").count(), 1);
            assert_eq!(merged.matches("STEER-BLOCK").count(), 2);
            assert!(two.contains("/commit two") && !merged.contains("FIRST-BLOCK"));
            assert!(user_messages.iter().all(|m| !m.contains('\0')));
        }
        let response = if round == 0 || round == 2 {
            json!({"message":{"role":"assistant","reasoning_content":"TOOL-THINKING",
                "reasoning_details":[{"step":round}],
                "tool_calls":[{"id":format!("c{round}"),"type":"function","function":{"name":"workspace_search",
                "arguments":"{}"}}]},"finish_reason":"tool_calls"})
        } else {
            json!({"message":{"role":"assistant","content":"done"},"finish_reason":"stop"})
        };
        let body = json!({"choices":[response]}).to_string();
        sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
    }
    assert_eq!(
        rt.wait_for_turn(&turn.id).await.unwrap().status,
        TurnStatus::Completed
    );
    let fork = rt
        .fork_thread(ForkThreadInput {
            source_thread_id: th.id,
            up_to_turn_id: Some(turn.id),
            before_turn: false,
            mode: Some(sudex_protocol::ForkMode::Inclusive),
            title: None,
        })
        .unwrap();
    let contexts = rt
        .state
        .lock()
        .unwrap()
        .store
        .list_turn_contexts(&fork.id)
        .unwrap();
    let provider = rt
        .list_providers()
        .unwrap()
        .into_iter()
        .find(|p| p.id == fork.active_provider_id)
        .unwrap();
    let request = context::compile_provider_request_with_options(
        &provider,
        &fork.active_model_id,
        "fork",
        &[],
        &fork.items,
        &[],
        &[],
        None,
        None,
        Some(&contexts),
        ReasoningEffort::Auto,
    );
    let cloned: Vec<_> = request.body["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["role"] == "user")
        .map(|m| m["content"].as_str().unwrap())
        .collect();
    assert_eq!(cloned, user_messages);
}

#[tokio::test]
async fn deepseek_reminders_and_new_turns_strip_only_preceding_reasoning() {
    let ws = tempfile::tempdir().unwrap();
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
    )
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let thread = r2_thread(
        &rt,
        format!("http://{}/v1", listener.local_addr().unwrap()),
        WireProtocol::OpenAiChatCompletions,
        "deepseek-reasoner",
        Some(ws.path()),
    );
    let server = tokio::spawn(async move {
        let call = |id, name, args: Value| {
            json!({
                "id":id, "type":"function", "function":{"name":name,"arguments":args.to_string()}
            })
        };
        let mut diagnostic = thread_memory::ThreadMemory::default();
        for round in 0..7 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await.body;
            diagnostic.record_request(&req, "segment", None);
            // Starting turn two removes the turn-scoped reminder from the wire history.
            assert_eq!(diagnostic.cache_note == Some("历史消息前缀已重整"), round == 3, "request {round}");
            let messages = req["messages"].as_array().unwrap();
            assert!(messages.iter().skip(1).all(|m| m["role"] != "system"));
            let boundary = messages.iter().rposition(|m| m["role"] == "user").unwrap();
            for m in &messages[..boundary] {
                assert!(
                    m.get("reasoning_content").is_none() && m.get("reasoning_details").is_none()
                );
            }
            if round == 2 {
                let reminder = messages.last().unwrap();
                assert_eq!(reminder["role"], "user");
                assert!(reminder["content"]
                    .as_str()
                    .unwrap()
                    .starts_with(context::STOP_REMINDER));
            }
            if (3..6).contains(&round) {
                assert!(messages[..boundary]
                    .iter()
                    .any(|m| m["tool_calls"][0]["id"] == "e"));
                assert!(messages[..boundary].iter().any(|m| m["content"] == "done"));
                let current: Vec<_> = messages[boundary + 1..]
                    .iter()
                    .filter(|m| m["role"] == "assistant")
                    .collect();
                assert_eq!(current.len(), round - 3);
                for (idx, m) in current.iter().enumerate() {
                    let step = idx + 3;
                    assert_eq!(m["reasoning_content"], format!("thinking-{step}"));
                    assert_eq!(m["reasoning_details"], json!([{"step":step}]));
                    assert_eq!(m["tool_calls"][0]["function"]["name"], "workspace_search");
                }
            }
            let calls = match round {
                0 => vec![
                    call("e", "file_edit", json!({"path":"a.txt","content":"saved"})),
                    call("v", "sukit_check", json!({"count":1})),
                ],
                3 | 4 => vec![call(
                    if round == 3 { "s1" } else { "s2" },
                    "workspace_search",
                    json!({"query":"a"}),
                )],
                _ => Vec::new(),
            };
            let mut message = json!({"role":"assistant","reasoning_content":format!("thinking-{round}"),
                                     "reasoning_details":[{"step":round}]});
            let finish = if calls.is_empty() {
                message["content"] = json!("done");
                "stop"
            } else {
                message["tool_calls"] = json!(calls);
                "tool_calls"
            };
            let reply = json!({"choices":[{"message":message,"finish_reason":finish}],
                "usage":{"prompt_cache_hit_tokens":75,"prompt_cache_miss_tokens":25}})
            .to_string();
            sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}",reply.len()).as_bytes()).await.unwrap();
        }
    });
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "验证本轮行为").await,
        TurnStatus::Completed
    );
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "再检查一次").await,
        TurnStatus::Completed
    );
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "总结结果").await,
        TurnStatus::Completed
    );
    server.await.unwrap();
    let snap = rt.open_thread(&thread.id).unwrap();
    assert_eq!(
        snap.items
            .iter()
            .filter(|i| matches!(i, ConversationItem::UserMessage { .. }))
            .count(),
        3
    );
    assert_eq!(snap.items.iter().filter(|i| matches!(i, ConversationItem::SystemNotice { turn_id: Some(_), text,.. } if text.starts_with(context::STOP_REMINDER))).count(),1);
    let usage = snap.context_usage.unwrap();
    assert_eq!(usage.last_step_cache_hit_percent, Some(75));
    assert_eq!(usage.cache_status_note.as_deref(), Some("命中前缀缓存"));
}

#[tokio::test]
async fn subagent_calls_only_approval_free_mcp_tools_directly_or_through_search() {
    for allowed in [16, 17] {
        let ws = tempfile::tempdir().unwrap();
        let rt = SuDexRuntime::open_in_memory(
            Arc::new(MemorySecretStore::new()),
            Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
        )
        .unwrap();
        let mcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut docs = cached_test_server("docs", allowed + 1, json!({"type":"object"}));
        docs.transport = McpTransportKind::StreamableHttp;
        docs.command = None;
        docs.endpoint = Some(format!("http://{}/mcp", mcp.local_addr().unwrap()));
        docs.approval_policy = McpApprovalPolicy::ReadOnlyHintAuto;
        docs.cached_tools.last_mut().unwrap().destructive_hint = true;
        rt.extensions.lock().unwrap().data.mcp_servers =
            vec![docs, cached_test_server("private", 1, json!({}))];
        let peer = tokio::spawn(async move {
            loop {
                let (mut sock, _) = mcp.accept().await.unwrap();
                let req = read_http_request(&mut sock).await.body;
                let method = req["method"].as_str().unwrap();
                let result = match method {
                    "initialize" => {
                        json!({"protocolVersion":"2025-03-26","serverInfo":{"name":"docs","version":"1"}})
                    }
                    "notifications/initialized" => {
                        sock.write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                        continue;
                    }
                    "tools/call" => {
                        assert_eq!(
                            req["params"],
                            json!({"name":"tool0","arguments":{"key":"chapter"}})
                        );
                        json!({"content":[{"type":"text","text":"READ-RESULT"}]})
                    }
                    _ => panic!("unexpected method {method}"),
                };
                let body = json!({"jsonrpc":"2.0","id":req["id"],"result":result}).to_string();
                sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await.unwrap();
                if method == "tools/call" {
                    break;
                }
            }
        });
        let llm = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let thread = r2_thread(
            &rt,
            format!("http://{}/v1", llm.local_addr().unwrap()),
            WireProtocol::OpenAiResponses,
            "gpt-5.4",
            Some(ws.path()),
        );
        let routed = allowed > MCP_DIRECT_TOOL_LIMIT;
        let model = tokio::spawn(async move {
            let invoke_step = if routed { 2 } else { 1 };
            for step in 0..=invoke_step + 2 {
                let (mut sock, _) = llm.accept().await.unwrap();
                let req = read_http_request(&mut sock).await.body;
                let input = req["input"].to_string();
                let names: Vec<_> = req["tools"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|t| t["name"].as_str())
                    .collect();
                let call = |id, name, args: Value| {
                    json!({"type":"response.output_item.done","item":{
                    "type":"function_call","id":id,"call_id":id,"name":name,"arguments":args.to_string()}})
                };
                let text = |msg| json!({"type":"response.output_text.delta","delta":msg});
                let events = if step == 0 {
                    vec![call(
                        "delegate",
                        "delegate_subagent",
                        json!({"role":"review","title":"核对","prompt":"读取文档"}),
                    )]
                } else if step == 1 && routed {
                    assert!(
                        names.contains(&"mcp_tool_search") && names.contains(&"mcp_tool_call")
                    );
                    assert!(!names.iter().any(|n| n.starts_with("mcp__")));
                    vec![call("search", "mcp_tool_search", json!({"query":""}))]
                } else if step == invoke_step {
                    if routed {
                        let hits: Vec<Value> = serde_json::from_str(
                            req["input"].as_array().unwrap().last().unwrap()["output"]
                                .as_str()
                                .unwrap(),
                        )
                        .unwrap();
                        assert_eq!(hits.len(), allowed);
                        assert!(hits
                            .iter()
                            .all(|v| v["server_id"] == "docs" && v["read_only"] == true));
                        vec![
                            call(
                                "ok",
                                "mcp_tool_call",
                                json!({"tool":"docs/tool0","arguments":{"key":"chapter"}}),
                            ),
                            call(
                                "denied",
                                "mcp_tool_call",
                                json!({"tool":"private/tool0","arguments":{}}),
                            ),
                        ]
                    } else {
                        assert_eq!(
                            names.iter().filter(|n| n.starts_with("mcp__")).count(),
                            allowed
                        );
                        assert!(names.contains(&"mcp__docs__tool0"));
                        assert!(
                            !names.contains(&"mcp_tool_search")
                                && !names.contains(&"mcp_tool_call")
                        );
                        assert!(
                            !names.contains(&"mcp__private__tool0")
                                && !names.contains(&"mcp__docs__tool16")
                        );
                        vec![
                            call("ok", "mcp__docs__tool0", json!({"key":"chapter"})),
                            call("denied", "mcp__private__tool0", json!({})),
                        ]
                    }
                } else if step == invoke_step + 1 {
                    assert!(input.contains("READ-RESULT"));
                    let output = req["input"].as_array().unwrap().last().unwrap()["output"]
                        .as_str()
                        .unwrap();
                    assert!(output.contains("未") && output.contains("private"));
                    vec![text("只读核对完成")]
                } else {
                    assert!(input.contains("只读核对完成"));
                    vec![text("done")]
                };
                write_sse_headers(&mut sock).await;
                for event in events {
                    sock.write_all(format!("data: {event}\n\n").as_bytes())
                        .await
                        .unwrap();
                }
                sock.write_all(b"data: {\"type\":\"response.completed\",\"response\":{}}\n\n")
                    .await
                    .unwrap();
            }
        });
        assert_eq!(
            run_mock_turn(&rt, &thread.id, "核对只读目录").await,
            TurnStatus::Completed
        );
        model.await.unwrap();
        peer.await.unwrap();
    }
}

#[tokio::test]
async fn explore_retries_output_limit_once_and_receives_final_budget_hint() {
    let ws = tempfile::tempdir().unwrap();
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
    )
    .unwrap();
    rt.extensions.lock().unwrap().data.mcp_servers = vec![cached_test_server("explore", 20, json!({}))];
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let thread = r2_thread(
        &rt,
        format!("http://{}/v1", listener.local_addr().unwrap()),
        WireProtocol::OpenAiResponses,
        "gpt-5.4",
        Some(ws.path()),
    );
    let server = tokio::spawn(async move {
        let synthesis = subagent::MAX_SUBAGENT_ROUNDS + 1;
        for step in 0..=synthesis + 1 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await.body;
            let input = req["input"].to_string();
            let call = |name, args: Value| {
                json!({"type":"response.output_item.done","item":{
                "type":"function_call","id":format!("fc{step}"),"call_id":format!("c{step}"),
                "name":name,"arguments":args.to_string()}})
            };
            let event = match step {
                0 => call(
                    "delegate_subagent",
                    json!({"role":"explore","title":"探索","prompt":"查找入口"}),
                ),
                1 => {
                    json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}})
                }
                2 => {
                    let tools = req["tools"].as_array().unwrap();
                    assert!(!tools.iter().any(|t| t["name"].as_str().unwrap().starts_with("mcp")));
                    call("workspace_search", json!({"query":"entry"}))
                }
                n if n < synthesis => {
                    assert!(input.contains(context::LENGTH_REMINDER));
                    call("workspace_search", json!({"query":"entry"}))
                }
                n if n == synthesis => {
                    assert!(req.get("tools").is_none());
                    assert_eq!(input.matches("[步数预算提示").count(), 1);
                    json!({"type":"response.output_text.delta","delta":"探索已完成"})
                }
                _ => {
                    assert!(input.contains("探索已完成"));
                    assert!(!input.contains(context::LENGTH_REMINDER));
                    json!({"type":"response.output_text.delta","delta":"done"})
                }
            };
            write_sse_headers(&mut sock).await;
            sock.write_all(format!("data: {event}\n\n").as_bytes())
                .await
                .unwrap();
            if step != 1 {
                sock.write_all(b"data: {\"type\":\"response.completed\",\"response\":{}}\n\n")
                    .await
                    .unwrap();
            }
        }
    });
    assert_eq!(
        run_mock_turn(&rt, &thread.id, "子任务复验").await,
        TurnStatus::Completed
    );
    server.await.unwrap();
}

#[tokio::test]
async fn responses_length_recovery_and_final_tool_budget_use_real_rounds() {
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let thread = r2_thread(
        &rt,
        format!("http://{}/v1", listener.local_addr().unwrap()),
        WireProtocol::OpenAiResponses,
        "gpt-5.4",
        None,
    );
    let server = tokio::spawn(async move {
        for round in 0..MAX_TOOL_ROUNDS {
            let (mut sock, _) = listener.accept().await.unwrap();
            let body = read_http_request(&mut sock).await.body;
            let input = body["input"].as_array().unwrap();
            let names: Vec<_> = body["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| t["name"].as_str().unwrap())
                .collect();
            assert_eq!(names, ["tool_output_read", "todo_write", "ask_user", "web_fetch"]);
            if round == 1 {
                assert!(input
                    .last()
                    .unwrap()
                    .to_string()
                    .contains(context::LENGTH_REMINDER));
                assert!(!input.iter().any(|i| i["call_id"] == "partial"));
            }
            let hints: Vec<_> = input
                .iter()
                .filter(|i| i.to_string().contains("[步数预算提示"))
                .collect();
            let last = round + 1 == MAX_TOOL_ROUNDS;
            if last {
                assert_eq!(hints.len(), 1);
                assert_eq!(hints[0]["type"], "function_call_output");
                assert_eq!(hints[0]["call_id"], format!("last-{}", round - 1));
            } else {
                assert!(hints.is_empty());
            }
            let mut events = Vec::new();
            if round == 0 {
                events.push(json!({"type":"response.output_item.added","item":{"id":"partial","call_id":"partial","type":"function_call","name":"todo_write","arguments":"{"}}));
                events.push(json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}));
            } else {
                if last {
                    events.push(json!({"type":"response.output_text.delta","delta":"done"}));
                } else {
                    for name in ["first", "last"] {
                        let id = format!("{name}-{round}");
                        events.push(json!({"type":"response.output_item.done","item":{"id":id,"call_id":id,
                            "type":"function_call","name":"todo_write","arguments":"{\"todos\":[]}"}}));
                    }
                }
                events.push(
                    json!({"type":"response.completed","response":{"id":format!("r{round}")}}),
                );
            }
            write_sse_headers(&mut sock).await;
            for event in events {
                sock.write_all(format!("data: {event}\n\n").as_bytes())
                    .await
                    .unwrap();
            }
        }
    });
    assert_eq!(run_mock_turn(&rt, &thread.id, "验证本轮行为").await, TurnStatus::Completed);
    server.await.unwrap();
    let snap = rt.open_thread(&thread.id).unwrap();
    assert!(!snap.items.iter().any(
        |i| matches!(i, ConversationItem::Action { tool_call_id, .. } if tool_call_id == "partial")
    ));
}

#[test]
fn background_gate_lists_only_for_turn_handles_and_reports_only_running_ones() {
    assert_eq!(
        background_stop_feedback(&[], || panic!("unexpected process list")),
        None
    );
    let process = |id: &str, status: &str| BackgroundProcessInfo {
        handle_id: id.into(),
        status: status.into(),
        pid: 1,
        label: None,
        exit_code: None,
        command: String::new(),
        cwd: String::new(),
        elapsed_ms: 0,
        recent_output: String::new(),
    };
    let list = || {
        Ok(vec![
            process("old", "running"),
            process("done", "exited"),
            process("live", "running"),
        ])
    };
    assert_eq!(background_stop_feedback(&["done".into()], list), None);
    let feedback = background_stop_feedback(&["done".into(), "live".into()], list).unwrap();
    assert!(
        feedback.contains("live") && !feedback.contains("old") && !feedback.contains("done")
    );
}

#[test]
fn dirty_gate_compares_only_written_paths_and_the_latest_check() {
    let mut dirty = BTreeMap::new();
    let green = (1, true, "cargo test".into());
    assert_eq!(
        stop_gate_feedback(&dirty, Some(&green), |_| panic!("unexpected read")),
        None
    );
    dirty.insert("deleted".into(), (None, 2));
    assert!(stop_gate_feedback(&dirty, Some(&green), |_| Ok(None))
        .unwrap()
        .contains("重新验证"));
    assert!(
        stop_gate_feedback(&dirty, None, |_| Ok(Some("external".into())))
            .unwrap()
            .contains("deleted")
    );
    assert_eq!(stop_gate_feedback(&dirty, None, |_| Ok(None)), None);
    assert_eq!(
        stop_gate_feedback(&dirty, None, |_| Err("read error".into())),
        None
    );
    assert!(!verification_passed(
        "sukit_check",
        Some(1),
        r#"{"ok":true,"activeFindingsCount":0}"#
    ));
}

#[tokio::test]
async fn failed_checks_get_one_reminder_and_compaction_tool_calls_never_execute() {
    let ws = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let edit = |path: &str| ("file_edit", json!({"path": path, "content": "saved"}));
        let check = |n| ("sukit_check", json!({"count": n}));
        let mut requests = Vec::new();
        let steps = [
            vec![edit("first.txt"), check(1)],
            vec![],
            vec![check(0)],
            vec![],
            vec![edit("second.txt"), check(1)],
            vec![],
            vec![check(2)],
            vec![],
            vec![edit("simple.txt")],
            vec![],
            vec![edit("unexpected.txt")],
        ];
        for (round, calls) in steps.into_iter().enumerate() {
            let (mut sock, _) = listener.accept().await.unwrap();
            requests.push(read_http_request(&mut sock).await.body);
            write_sse_headers(&mut sock).await;
            let mut events = vec![json!({"type":"response.output_text.delta","delta":"完成"})];
            if matches!(round, 0 | 4 | 8) {
                events.push(json!({"type":"response.output_item.done","item":{
                    "id":format!("rs{round}"),"type":"reasoning","encrypted_content":format!("sealed-{round}")
                }}));
            }
            for (idx, (name, args)) in calls.into_iter().enumerate() {
                events.push(json!({"type":"response.output_item.done","item":{
                    "id":format!("fc{round}_{idx}"),"call_id":format!("c{round}_{idx}"),
                    "type":"function_call","name":name,"arguments":args.to_string()
                }}));
            }
            events.push(json!({"type":"response.completed","response":{"id":format!("r{round}")}}));
            for event in events {
                sock.write_all(format!("data: {event}\n\n").as_bytes())
                    .await
                    .unwrap();
            }
        }
        requests
    });
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(Batch3FsToolProvider::new(ws.path().to_owned()))),
    )
    .unwrap();
    let provider = rt
        .save_provider(SaveProviderInput {
            id: Some("gate".into()),
            name: "Gate".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();
    let thread = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(provider.id),
            workspace_root: Some(ws.path().display().to_string()),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap();
    for (idx, reminders) in [1, 1, 0].into_iter().enumerate() {
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: format!("turn{idx}"),
                text: format!("编辑文件 {idx}"),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("turn did not start")
        };
        assert_eq!(
            rt.wait_for_turn(&turn.id).await.unwrap().status,
            TurnStatus::Completed
        );
        let snap = rt.open_thread(&thread.id).unwrap();
        assert_eq!(
            snap.items
                .iter()
                .filter(|it| matches!(it,
            ConversationItem::SystemNotice { turn_id: Some(turn_id), text, .. } if turn_id == &turn.id
                && text.starts_with("[收口自动复验] 验证未通过：sukit_check")))
                .count(),
            reminders
        );
        if reminders == 0 {
            let clean: Vec<_> = snap
                .items
                .into_iter()
                .filter(|it| it.turn_id() == Some(&turn.id))
                .collect();
            assert!(
                !build_deterministic_compaction_summary(None, &clean, None).contains("已排除方向")
            );
        }
    }
    let result = rt
        .compact_thread(CompactThreadInput {
            thread_id: thread.id.clone(),
            focus_note: None,
        })
        .await
        .unwrap();
    assert!(!result.used_model_summary);
    assert!(!ws.path().join("unexpected.txt").exists());
    let (failed_id, spill_id) = result
        .snapshot
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Action {
                id,
                detail: Some(d),
                artifact_ref: Some(spill),
                ..
            } if d == "检出 2 项违例" => Some((id, spill)),
            _ => None,
        })
        .unwrap();
    let summary = rt
        .state
        .lock()
        .unwrap()
        .store
        .get_thread_row(&thread.id)
        .unwrap()
        .unwrap()
        .compaction_summary
        .unwrap();
    assert!(
        summary.contains("已排除方向与关键报错")
            && summary.contains(failed_id)
            && summary.contains("检出 2 项违例")
            && summary.contains(spill_id)
    );
    let requests = server.await.unwrap();
    let compact = requests.last().unwrap();
    for key in ["tools", "instructions", "prompt_cache_key", "reasoning"] {
        assert_eq!(requests[0].get(key), compact.get(key), "{key}");
    }
    assert!(compact["input"]
        .to_string()
        .contains("已排除方向与关键报错"));
    assert!(!compact["input"].to_string().contains("simple.txt"));
    assert!(requests[1]["input"].to_string().contains("sealed-0"));
    assert!(compact["input"].to_string().contains("sealed-0"));
    assert!(compact["input"].to_string().contains("sealed-4"));
    assert!(!compact["input"].to_string().contains("sealed-8"));
}

#[tokio::test]
async fn batch3_cross_restart_undo_net_diff_shell_dirty_plan_only_and_scoped_search() {
    let tmp = tempfile::tempdir().unwrap();
    let ws_dir = tmp.path().join("workspace");
    std::fs::create_dir_all(ws_dir.join("src")).unwrap();
    std::fs::write(ws_dir.join("src/a.rs"), "pub fn a() -> i32 { 0 }\n").unwrap();
    std::fs::write(ws_dir.join("src/b.rs"), "pub fn b() -> i32 { 0 }\n").unwrap();
    let db_path = tmp.path().join("batch3.db");

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        let plan_prefix;
        // Advertise the stable schema even when PlanOnly must reject the write.
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let tools_str = serde_json::to_string(&req.body["tools"]).unwrap_or_default();
            assert!(tools_str.contains("todo_write"), "PlanOnly must expose todo_write");
            assert!(tools_str.contains("workspace_search"), "PlanOnly must expose read-only tools");
            assert!(tools_str.contains("file_edit") && tools_str.contains("command_run"));
            assert!(req.body["input"].to_string().contains("规划只读模式"));
            assert!(!req.body["instructions"].to_string().contains("规划只读模式"));
            plan_prefix = (req.body["instructions"].clone(), req.body["tools"].clone());

            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_p1\",\"call_id\":\"cp1\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"TAMPER\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_p2\",\"call_id\":\"cp2\",\"type\":\"function_call\",\"name\":\"todo_write\",\"arguments\":\"{\\\"todos\\\":[{\\\"id\\\":\\\"t1\\\",\\\"content\\\":\\\"梳理模块\\\",\\\"status\\\":\\\"completed\\\"},{\\\"id\\\":\\\"t2\\\",\\\"content\\\":\\\"落地重构\\\",\\\"status\\\":\\\"inProgress\\\"}]}\"}}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rp_0\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            let body_str = serde_json::to_string(&req.body).unwrap();
            assert!(
                body_str.contains("运行时已硬性禁止调用"),
                "PlanOnly hard gate error must be fed back to model! got: {body_str}"
            );
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成只读方案规划。\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"rp_1\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }

        // Turn 2 (WorkspaceAuto): 2 consecutive edits to `src/a.rs` + 1 edit to `src/b.rs` + `command_run` generating `generated_by_shell.txt`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut sock).await;
            assert!(req.body["input"].to_string().contains("规划只读限制已解除"));
            assert_eq!(plan_prefix, (req.body["instructions"].clone(), req.body["tools"].clone()));
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e1\",\"call_id\":\"ce1\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"pub fn a() -> i32 { 1 }\\\\n\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e2\",\"call_id\":\"ce2\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/a.rs\\\",\\\"content\\\":\\\"pub fn a() -> i32 { 2 }\\\\n\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_e3\",\"call_id\":\"ce3\",\"type\":\"function_call\",\"name\":\"file_edit\",\"arguments\":\"{\\\"path\\\":\\\"src/b.rs\\\",\\\"content\\\":\\\"pub fn b() -> i32 { 9 }\\\\n\\\"}\"}}\n\n",
                "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_c1\",\"call_id\":\"cc1\",\"type\":\"function_call\",\"name\":\"command_run\",\"arguments\":\"{}\"}}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"re_0\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已完成双文件修改与脚本产物生成（专属词：天枢网格拓扑）。\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"re_1\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }

        // Turn 3 in other workspace thread (for scoped search verification)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"另一工程也提到天枢网格拓扑。\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"ro_0\",\"status\":\"completed\"}}\n\n"
            );
            sock.write_all(sse.as_bytes()).await.unwrap();
        }
    });

    let ws_str = ws_dir.to_string_lossy().into_owned();
    let (th_id, turn2_id) = {
        let tools1 = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
        let rt1 = SuDexRuntime::open(
            &db_path,
            Arc::new(MemorySecretStore::new()),
            tools1 as Arc<dyn ToolProvider>,
        )
        .unwrap();
        rt1.save_provider(SaveProviderInput {
            id: Some("local-b3".into()),
            name: "Local Batch3".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();

        let th = rt1
            .create_thread(CreateThreadInput {
                title: Some("Batch3 主会话".into()),
                workspace_root: Some(ws_str.clone()),
                provider_id: Some("local-b3".into()),
                model_id: Some("gpt-5.4".into()),
                approval_mode: Some(ApprovalMode::PlanOnly),
                ..Default::default()
            })
            .unwrap();

        // 1) PlanOnly Turn 1
        let StartTurnOutcome::Started { turn: t1, .. } = rt1
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "b3-t1".into(),
                text: "先制定只读方案".into(),
                approval_mode: Some(ApprovalMode::PlanOnly),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt1.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(
            std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
            "pub fn a() -> i32 { 0 }\n",
            "PlanOnly must never touch disk even when model emits file_edit!"
        );
        let snap_after_t1 = rt1.open_thread(&th.id).unwrap();
        assert_eq!(snap_after_t1.todos.len(), 2);

        // 2) WorkspaceAuto Turn 2 (2 edits on a.rs, 1 edit on b.rs, 1 shell dirty file)
        let StartTurnOutcome::Started { turn: t2, .. } = rt1
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "b3-t2".into(),
                text: "执行多文件修改".into(),
                approval_mode: Some(ApprovalMode::WorkspaceAuto),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt1.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        for item in rt1.open_thread(&th.id).unwrap().items {
            if let ConversationItem::UserMessage { text, .. } = item {
                assert!(!text.starts_with(context::STOP_REMINDER), "{text}");
            }
        }


        // 3) Create a second thread in a DIFFERENT workspace for scoped search test
        let th_other = rt1
            .create_thread(CreateThreadInput {
                title: Some("其他项目会话".into()),
                workspace_root: Some("D:/OtherWorkspace_B3".into()),
                provider_id: Some("local-b3".into()),
                model_id: Some("gpt-5.4".into()),
                ..Default::default()
            })
            .unwrap();
        let StartTurnOutcome::Started { turn: t3, .. } = rt1
            .start_turn(StartTurnInput {
                thread_id: th_other.id,
                client_command_id: "b3-t3".into(),
                text: "其他工程对话".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt1.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

        (th.id, t2.id)
        // `rt1` and `tools1` (with all in-memory maps!) are DROPPED here to simulate full process restart!
    };

    srv.await.unwrap();

    // Reopen `rt2` from disk SQLite + `edit-blobs/` CAS with a brand-new `Batch3FsToolProvider` (empty in-memory map!)
    let tools2 = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
    let rt2 = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        tools2 as Arc<dyn ToolProvider>,
    )
    .unwrap();

    let snap_reopened = rt2.open_thread(&th_id).unwrap();
    assert_eq!(snap_reopened.todos.len(), 2, "todos must survive process restart");

    // Verify Net File Diffs: `src/a.rs` (edit_count=2, 0 -> 2), `src/b.rs` (edit_count=1), `generated_by_shell.txt` (ShellDetected)
    let a_net = snap_reopened
        .net_file_diffs
        .iter()
        .find(|d| d.file_path == "src/a.rs")
        .expect("expected src/a.rs net diff");
    assert_eq!(a_net.edit_count, 2);
    assert!(a_net.can_revert_file);
    assert!(a_net.unified_diff.as_deref().unwrap().contains("0"));
    assert!(a_net.unified_diff.as_deref().unwrap().contains("2"));

    let shell_net = snap_reopened
        .net_file_diffs
        .iter()
        .find(|d| d.file_path == "generated_by_shell.txt")
        .expect("expected shell dirty attribution");
    assert_eq!(shell_net.source, FileChangeSource::ShellDetected);
    assert!(!shell_net.can_revert_file);

    // Pre-flight external-edit conflict protection on `undo_turn_edits`:
    // Externally tamper with `src/b.rs` -> `undo_turn_edits` must abort BEFORE touching `src/a.rs`!
    std::fs::write(ws_dir.join("src/b.rs"), "EXTERNAL_USER_EDIT\n").unwrap();
    assert!(
        rt2.undo_turn_edits(UndoTurnInput {
            thread_id: th_id.clone(),
            turn_id: turn2_id.clone(),
        })
        .is_err(),
        "undo_turn_edits must abort when any file in the turn was modified externally"
    );
    assert_eq!(
        std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
        "pub fn a() -> i32 { 2 }\n",
        "pre-flight abort must leave src/a.rs untouched!"
    );

    // Restore `src/b.rs` to post-turn state, then test per-file revert (`revert_file_changes`) on `src/a.rs` across restart!
    std::fs::write(ws_dir.join("src/b.rs"), "pub fn b() -> i32 { 9 }\n").unwrap();
    let rev_a = rt2
        .revert_file_changes(RevertFileInput {
            thread_id: th_id.clone(),
            file_path: "src/a.rs".into(),
        })
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(ws_dir.join("src/a.rs")).unwrap(),
        "pub fn a() -> i32 { 0 }\n",
        "revert_file_changes must restore original pre-turn baseline across 2 edits and restart!"
    );
    assert!(rev_a
        .snapshot
        .net_file_diffs
        .iter()
        .all(|d| d.file_path != "src/a.rs"));

    // Now undo remaining turn edits (`src/b.rs`) via `undo_turn_edits` across restart!
    let undo_turn = rt2
        .undo_turn_edits(UndoTurnInput {
            thread_id: th_id.clone(),
            turn_id: turn2_id,
        })
        .unwrap();
    assert_eq!(undo_turn.reverted_files, vec!["src/b.rs".to_string()]);
    assert_eq!(
        std::fs::read_to_string(ws_dir.join("src/b.rs")).unwrap(),
        "pub fn b() -> i32 { 0 }\n"
    );

    // Verify `read_file_preview` and workspace-scoped `search_history_in_workspace`
    let preview = rt2
        .read_file_preview(ReadFilePreviewInput {
            workspace_root: Some(ws_str.clone()),
            path: "src/a.rs".into(),
            line: Some(1),
            context_lines: Some(5),
        })
        .unwrap();
    assert_eq!(preview.focus_line, Some(1));

    let global_hits = rt2.search_history("天枢网格拓扑").unwrap();
    assert_eq!(global_hits.hits.len(), 2);
    let scoped_hits = rt2
        .search_history_in_workspace("天枢网格拓扑", Some(&ws_str))
        .unwrap();
    assert_eq!(scoped_hits.hits.len(), 1);
    assert_eq!(scoped_hits.hits[0].thread_id, th_id);
}

#[tokio::test]
async fn batch4_parallel_isolated_subagents_and_ask_user_interactive_gate_work_in_plan_mode() {
    use crate::credentials::MemorySecretStore;
    use sudex_protocol::{ModelOption, UserQuestionAnswer, WireProtocol};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let tmp = tempfile::tempdir().unwrap();
    let ws_dir = tmp.path().join("ws_b4");
    std::fs::create_dir_all(ws_dir.join("src")).unwrap();
    std::fs::write(ws_dir.join("src/a.rs"), "pub fn core_gate() -> bool { true }\n").unwrap();
    let db_path = tmp.path().join("batch4.sqlite3");

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        async fn recv_json(listener: &tokio::net::TcpListener) -> (tokio::net::TcpStream, String) {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = Vec::with_capacity(16_384);
            let mut chunk = [0u8; 4096];
            loop {
                let n = sock.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(hdr_end) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let body_start = hdr_end + 4;
                    let hdr = String::from_utf8_lossy(&buf[..hdr_end]);
                    let content_len = hdr
                        .lines()
                        .find_map(|l| {
                            let lower = l.to_ascii_lowercase();
                            lower
                                .strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if buf.len() >= body_start + content_len {
                        let body =
                            String::from_utf8_lossy(&buf[body_start..body_start + content_len])
                                .to_string();
                        return (sock, body);
                    }
                }
            }
            (sock, String::from_utf8_lossy(&buf).to_string())
        }

        async fn reply_sse(mut sock: tokio::net::TcpStream, sse_body: &str) {
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse_body}"
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            let _ = sock.shutdown().await;
        }

        // Request 1 (Parent Round 0 in PlanOnly): verify delegate_subagent + ask_user exposed, emit 2 parallel delegate_subagent calls!
        let (s1, b1) = recv_json(&listener).await;
        assert!(b1.contains("delegate_subagent"), "PlanOnly must expose delegate_subagent");
        assert!(b1.contains("ask_user"), "PlanOnly must expose ask_user");
        assert!(b1.contains("\"name\":\"file_edit\""));
        assert!(b1.contains("prompt_cache_key"), "Responses must carry prompt_cache_key");
        let sse1 = concat!(
            "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s1\",\"call_id\":\"cs1\",\"type\":\"function_call\",\"name\":\"delegate_subagent\",\"arguments\":\"{\\\"role\\\":\\\"explore\\\",\\\"title\\\":\\\"探索核心门禁\\\",\\\"prompt\\\":\\\"搜索 core_gate\\\"}\"}}\n\n",
            "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_s2\",\"call_id\":\"cs2\",\"type\":\"function_call\",\"name\":\"delegate_subagent\",\"arguments\":\"{\\\"role\\\":\\\"review\\\",\\\"title\\\":\\\"审查边界安全\\\",\\\"prompt\\\":\\\"审查 src/a.rs\\\"}\"}}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_p0\"}}\n\n"
        );
        reply_sse(s1, sse1).await;

        // Requests 2 & 3 (2 concurrent subagents — order may arrive in either order!)
        for _ in 0..2 {
            let (sub_sock, sub_body) = recv_json(&listener).await;
            // Subagent tool list MUST NOT include recursive `delegate_subagent`, `ask_user`, or `file_edit`!
            let parsed: serde_json::Value = serde_json::from_str(&sub_body).unwrap();
            let tool_names: Vec<&str> = parsed["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|t| t["name"].as_str())
                .collect();
            assert!(tool_names.contains(&"workspace_search"));
            assert!(!tool_names.contains(&"delegate_subagent"));
            assert!(!tool_names.contains(&"ask_user"));
            assert!(!tool_names.contains(&"file_edit"));

            let is_explore = sub_body.contains("探索核心门禁");
            if is_explore {
                // Explore subagent calls `workspace_search` first!
                let sse_sub_step1 = concat!(
                    "data: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_sub1\",\"call_id\":\"csub1\",\"type\":\"function_call\",\"name\":\"workspace_search\",\"arguments\":\"{\\\"query\\\":\\\"core_gate\\\"}\"}}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_e1\"}}\n\n"
                );
                reply_sse(sub_sock, sse_sub_step1).await;
            } else {
                let sse_rev = concat!(
                    "data: {\"type\":\"response.output_text.delta\",\"delta\":\"审查结论：核心门禁无竞态风险。\"}\n\n",
                    "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_r1\",\"usage\":{\"input_tokens\":300,\"output_tokens\":40}}}\n\n"
                );
                reply_sse(sub_sock, sse_rev).await;
            }
        }

        // Request 4 (Explore subagent Round 1 after `workspace_search` tool output)
        let (s_exp2, b_exp2) = recv_json(&listener).await;
        assert!(b_exp2.contains("function_call_output"));
        let sse_exp2 = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"探索结论：已定位 src/a.rs:1 的 core_gate。\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sub_e2\",\"usage\":{\"input_tokens\":450,\"input_tokens_details\":{\"cached_tokens\":320},\"output_tokens\":50}}}\n\n"
        );
        reply_sse(s_exp2, sse_exp2).await;

        // Request 5 (Parent Round 1: receives both subagent reports, now calls `ask_user`!)
        let (s_p1, b_p1) = recv_json(&listener).await;
        assert!(b_p1.contains("探索结论：已定位 src/a.rs:1"));
        assert!(b_p1.contains("审查结论：核心门禁无竞态风险"));
        let ask_args = serde_json::json!({
            "title": "确认缓存回退方案",
            "questions": [
                {
                    "id": "q1",
                    "header": "回退策略",
                    "question": "遇到未知参数是否自动剥离重试？",
                    "options": [
                        { "label": "自动剥离重试（推荐）", "description": "兼容三方中转" },
                        { "label": "严格报错", "description": "不自动降级" }
                    ]
                }
            ]
        })
        .to_string();
        let ask_escaped = ask_args.replace('\\', "\\\\").replace('"', "\\\"");
        let sse_ask = format!(
            "data: {{\"type\":\"response.output_item.done\",\"item\":{{\"id\":\"fc_ask\",\"call_id\":\"cask1\",\"type\":\"function_call\",\"name\":\"ask_user\",\"arguments\":\"{ask_escaped}\"}}}}\n\n\
                 data: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"r_p1\"}}}}\n\n"
        );
        reply_sse(s_p1, &sse_ask).await;

        // Request 6 (Parent Round 2: receives user's structured answer and completes turn!)
        let (s_p2, b_p2) = recv_json(&listener).await;
        assert!(b_p2.contains("自动剥离重试（推荐）"));
        assert!(b_p2.contains("优先兼容 CodexExecutor"));
        let sse_done = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已综合子智能体报告与你的选项生成最终方案。\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_p2\"}}\n\n"
        );
        reply_sse(s_p2, sse_done).await;
    });

    let tools = Arc::new(Batch3FsToolProvider::new(ws_dir.clone()));
    let rt = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        tools as Arc<dyn ToolProvider>,
    )
    .unwrap();

    rt.save_provider(SaveProviderInput {
        id: Some("local-b4".into()),
        name: "Local B4".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{addr}/v1/responses"),
        api_key: None,
        clear_api_key: false,
        models: vec![ModelOption {
            id: "gpt-6.2-sol".into(),
            label: "GPT-6.2 Sol".into(),
        }],
        default_model: "gpt-6.2-sol".into(),
        capabilities: None,
    })
    .unwrap();

    let th = rt
        .create_thread(CreateThreadInput {
            title: Some("Batch4 子代理与提问测试".into()),
            workspace_root: Some(ws_dir.to_string_lossy().to_string()),
            provider_id: Some("local-b4".into()),
            model_id: Some("gpt-6.2-sol".into()),
            approval_mode: Some(ApprovalMode::PlanOnly),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "b4-cmd-1".into(),
            text: "分析并确认缓存方案".into(),
            approval_mode: Some(ApprovalMode::PlanOnly),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn started")
    };

    // Wait until `UserInputRequest` appears in snapshot and thread summary marks `has_pending_approval = true`
    let mut found_req_id = None;
    for _ in 0..80 {
        let snap = rt.open_thread(&th.id).unwrap();
        for it in &snap.items {
            if let ConversationItem::UserInputRequest {
                request_id,
                answers,
                ..
            } = it
            {
                if answers.is_none() {
                    found_req_id = Some(request_id.clone());
                    break;
                }
            }
        }
        if found_req_id.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    let req_id = found_req_id.expect("expected pending UserInputRequest item");
    let summaries = rt.list_threads().unwrap();
    let th_sum = summaries.iter().find(|s| s.id == th.id).unwrap();
    assert!(
        th_sum.has_pending_approval,
        "ThreadSummary must flag pending interaction while awaiting ask_user"
    );

    // Submit structured user answer
    let updated_snap = rt
        .respond_user_input(RespondUserInput {
            thread_id: th.id.clone(),
            request_id: req_id,
            answers: vec![UserQuestionAnswer {
                question_id: "q1".into(),
                selected_options: vec!["自动剥离重试（推荐）".into()],
                custom_text: Some("优先兼容 CodexExecutor".into()),
            }],
            skipped: false,
        })
        .unwrap();
    assert!(updated_snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::UserInputRequest {
            answers: Some(ans),
            skipped: false,
            ..
        } if ans.len() == 1
    )));

    let final_turn = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(final_turn.status, TurnStatus::Completed);

    let final_snap = rt.open_thread(&th.id).unwrap();
    // Parent snapshot must have the 2 `delegate_subagent` actions + 1 `ask_user` action,
    // and ZERO leaked subagent internal `workspace_search` actions!
    let sub_actions: Vec<&ConversationItem> = final_snap
        .items
        .iter()
        .filter(|it| matches!(it, ConversationItem::Action { tool_name: Some(tn), state: ActionState::Succeeded, .. } if tn == "delegate_subagent"))
        .collect();
    assert_eq!(sub_actions.len(), 2, "both parallel subagents must succeed");
    let leaked_sub_search = final_snap.items.iter().any(|it| {
        matches!(
            it,
            ConversationItem::Action {
                tool_name: Some(tn),
                ..
            } if tn == "workspace_search"
        )
    });
    assert!(
        !leaked_sub_search,
        "subagent internal workspace_search must stay isolated from parent transcript!"
    );

    srv.await.unwrap();
}
