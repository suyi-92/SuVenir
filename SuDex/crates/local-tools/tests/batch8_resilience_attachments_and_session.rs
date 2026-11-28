use serde_json::{json, Value};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ActionState, ApprovalMode, ConversationItem, CreateThreadInput, ModelOption, NoticeTone,
    RenameThreadInput, RuntimeEventPayload, SaveProviderInput, SetWorkspaceInput, StartTurnInput,
    StartTurnOutcome, TextAttachmentInput, TurnStatus, WireProtocol,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::SuDexRuntime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

async fn read_http_req(stream: &mut TcpStream) -> (String, Value) {
    let mut buf = Vec::with_capacity(32_768);
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        assert!(n > 0, "unexpected EOF reading HTTP request headers");
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let hdr = std::str::from_utf8(&buf[..header_end]).unwrap();
    let req_line = hdr.lines().next().unwrap_or("");
    let path = req_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();
    let content_len: usize = hdr
        .lines()
        .find_map(|l| {
            let lower = l.to_ascii_lowercase();
            lower
                .strip_prefix("content-length:")
                .and_then(|v| v.trim().parse().ok())
        })
        .unwrap_or(0);
    while buf.len() < header_end + content_len {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let body: Value =
        serde_json::from_slice(&buf[header_end..header_end + content_len]).unwrap_or(Value::Null);
    (path, body)
}

async fn write_sse_final_text_with_usage(
    mut stream: TcpStream,
    text: &str,
    in_tok: u32,
    out_tok: u32,
) {
    let delta_evt = json!({
        "type": "response.output_text.delta",
        "delta": text,
    });
    let done_evt = json!({
        "type": "response.completed",
        "response": {
            "id": "resp_done",
            "status": "completed",
            "usage": {
                "input_tokens": in_tok,
                "output_tokens": out_tok,
            }
        }
    });
    let sse = format!("data: {delta_evt}\n\ndata: {done_evt}\n\n");
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        sse.len(),
        sse
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    let _ = stream.shutdown().await;
}

async fn write_sse_multi_tool_calls(
    mut stream: TcpStream,
    calls: &[(String, String, Value)],
) {
    let mut sse = String::new();
    for (call_id, tool_name, args) in calls {
        let args_str = serde_json::to_string(args).unwrap();
        let item_evt = json!({
            "type": "response.output_item.done",
            "item": {
                "id": format!("fc_{call_id}"),
                "call_id": call_id,
                "type": "function_call",
                "name": tool_name,
                "arguments": args_str,
            }
        });
        sse.push_str(&format!("data: {item_evt}\n\n"));
    }
    let done_evt = json!({
        "type": "response.completed",
        "response": { "id": "resp_multi_tools", "status": "completed" }
    });
    sse.push_str(&format!("data: {done_evt}\n\n"));
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        sse.len(),
        sse
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    let _ = stream.shutdown().await;
}

async fn write_http_error(
    mut stream: TcpStream,
    status_line: &str,
    extra_headers: &str,
    body_json: &Value,
) {
    let body = serde_json::to_string(body_json).unwrap();
    let resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    let _ = stream.shutdown().await;
}

async fn wait_for_turn_terminal(rt: &Arc<SuDexRuntime>, thread_id: &str) -> sudex_protocol::ThreadSnapshot {
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        let snap = rt.open_thread(thread_id).unwrap();
        if let Some(last) = snap.turns.last() {
            if last.status != TurnStatus::Running {
                return snap;
            }
        }
        assert!(Instant::now() < deadline, "timed out waiting for turn completion");
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
}

#[tokio::test]
async fn test_1_transient_429_503_retry_recovery_and_instant_cancellation() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let hit_count = Arc::new(AtomicUsize::new(0));
    let hit_count_srv = Arc::clone(&hit_count);

    let srv = tokio::spawn(async move {
        // Turn 1: 429 (Retry-After: 0.02) -> 503 -> 200 OK
        for step in 0..3 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut sock).await;
            hit_count_srv.fetch_add(1, Ordering::SeqCst);
            match step {
                0 => {
                    write_http_error(
                        sock,
                        "429 Too Many Requests",
                        "Retry-After: 0.02\r\n",
                        &json!({ "error": { "message": "transient rate limit" } }),
                    )
                    .await;
                }
                1 => {
                    write_http_error(
                        sock,
                        "503 Service Unavailable",
                        "",
                        &json!({ "error": { "message": "upstream gateway busy" } }),
                    )
                    .await;
                }
                _ => {
                    write_sse_final_text_with_usage(sock, "瞬态抖动自动恢复成功", 120, 24).await;
                }
            }
        }

        // Turn 2: Hard billing quota 429 MUST NOT spin-retry
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut sock).await;
            hit_count_srv.fetch_add(1, Ordering::SeqCst);
            write_http_error(
                sock,
                "429 Too Many Requests",
                "",
                &json!({ "error": { "code": "insufficient_quota", "message": "You exceeded your current quota" } }),
            )
            .await;
        }

        // Turn 3: Long Retry-After: 10s cancelled immediately by user Stop
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut sock).await;
            hit_count_srv.fetch_add(1, Ordering::SeqCst);
            write_http_error(
                sock,
                "429 Too Many Requests",
                "Retry-After: 10\r\n",
                &json!({ "error": { "message": "long rate limit window" } }),
            )
            .await;
        }
    });

    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(LocalCodingToolProvider::default())),
    )
    .unwrap();
    rt.set_retry_base_backoff_ms_for_tests(15);

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-loopback".into()),
            name: "Mock Loopback".into(),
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

    let thread = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();

    // 1) Transient 429 + 503 auto-recovers
    let out1 = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-retry-ok".into(),
            text: "测试瞬态限流退避重连".into(),
            ..Default::default()
        })
        .unwrap();
    assert!(matches!(out1, StartTurnOutcome::Started { .. }));
    let snap1 = wait_for_turn_terminal(&rt, &thread.id).await;
    assert_eq!(snap1.turns.last().unwrap().status, TurnStatus::Completed);
    assert_eq!(hit_count.load(Ordering::SeqCst), 3);
    assert!(snap1.items.iter().any(|it| matches!(
        it,
        ConversationItem::AssistantMessage { text, .. } if text == "瞬态抖动自动恢复成功"
    )));
    assert!(snap1.items.iter().any(|it| matches!(
        it,
        ConversationItem::SystemNotice { tone: NoticeTone::Info, text, .. }
            if text.contains("上游瞬态抖动已恢复（第 2 次重试成功）")
    )));

    // 2) Hard insufficient_quota fails immediately without retrying
    let _ = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-hard-quota".into(),
            text: "测试硬性额度耗尽不盲目重试".into(),
            ..Default::default()
        })
        .unwrap();
    let snap2 = wait_for_turn_terminal(&rt, &thread.id).await;
    assert_eq!(snap2.turns.last().unwrap().status, TurnStatus::Failed);
    assert_eq!(hit_count.load(Ordering::SeqCst), 4);

    // 3) User interrupt during 10s Retry-After cancels in < 400ms
    let mut rx = rt.subscribe();
    let cancel_started = Instant::now();
    let _ = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-cancel-backoff".into(),
            text: "测试长退避等待期间立即停止".into(),
            ..Default::default()
        })
        .unwrap();

    // Wait until retry warning notice arrives
    loop {
        let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
            .await
            .unwrap()
            .unwrap();
        if let RuntimeEventPayload::ItemUpserted {
            item: ConversationItem::SystemNotice { tone: NoticeTone::Warning, text, .. },
        } = ev.payload
        {
            if text.contains("10.0s") {
                break;
            }
        }
    }
    rt.interrupt_turn(&thread.id).unwrap();
    let snap3 = wait_for_turn_terminal(&rt, &thread.id).await;
    assert_eq!(snap3.turns.last().unwrap().status, TurnStatus::Cancelled);
    assert!(
        cancel_started.elapsed() < Duration::from_millis(500),
        "interrupt during Retry-After backoff must cancel immediately"
    );

    srv.await.unwrap();
}

#[tokio::test]
async fn test_2_auto_compact_pressure_watermark_and_overflow_self_healing() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        // Thread A (Pressure >= 90% on 4096 window):
        // Turn 1 -> 200 OK (usage input_tokens=1600)
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_sse_final_text_with_usage(s, "第一轮长背景梳理完成", 1600, 120).await;
        }
        // Turn 2 -> 200 OK (usage input_tokens=3850 -> 94% of 4096!)
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_sse_final_text_with_usage(s, "第二轮模块分析完成", 3850, 140).await;
        }
        // Turn 3 triggers pre-step Auto-Compact (1st req = compaction summary, 2nd req = actual Turn 3)
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let (_, body) = read_http_req(&mut s).await;
            let raw = serde_json::to_string(&body).unwrap();
            assert!(
                raw.contains("工作交接摘要"),
                "expected pre-step auto-compaction summary call, got: {raw}"
            );
            write_sse_final_text_with_usage(s, "### 目标\n已完成前两轮架构梳理。", 200, 60).await;
        }
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_sse_final_text_with_usage(s, "第三轮在压缩后轻装完成", 420, 80).await;
        }

        // Thread B (Reactive OverflowError self-healing):
        // Seed Turn 1 & Turn 2 with normal token usage (< 90%)
        for idx in 1..=2 {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_sse_final_text_with_usage(s, &format!("预置历史第 {idx} 轮"), 300, 50).await;
        }
        // Turn 3: 1st attempt rejected with HTTP 400 context_length_exceeded ->
        // 2nd call is reactive auto-compaction summary -> 3rd call succeeds!
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_http_error(
                s,
                "400 Bad Request",
                "",
                &json!({
                    "error": {
                        "code": "context_length_exceeded",
                        "message": "This model's maximum context length is 4096 tokens."
                    }
                }),
            )
            .await;
        }
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let (_, body) = read_http_req(&mut s).await;
            let raw = serde_json::to_string(&body).unwrap();
            assert!(raw.contains("工作交接摘要"));
            write_sse_final_text_with_usage(s, "### 目标\n超限自愈摘要。", 180, 45).await;
        }
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let _ = read_http_req(&mut s).await;
            write_sse_final_text_with_usage(s, "窗口超限后同轮自动压缩重发成功", 360, 70).await;
        }
    });

    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(LocalCodingToolProvider::default())),
    )
    .unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-compact".into()),
            name: "Mock Compact".into(),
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

    // Thread A: Pre-step >= 90% watermark auto-compact
    let th_a = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            context_window_override: Some(4096),
            ..Default::default()
        })
        .unwrap();
    for i in 1..=3 {
        let _ = rt
            .start_turn(StartTurnInput {
                thread_id: th_a.id.clone(),
                client_command_id: format!("pa-{i}"),
                text: format!("第 {i} 轮架构问题"),
                ..Default::default()
            })
            .unwrap();
        let snap = wait_for_turn_terminal(&rt, &th_a.id).await;
        assert_eq!(snap.turns.last().unwrap().status, TurnStatus::Completed);
        if i == 3 {
            assert!(snap.context_usage.as_ref().unwrap().has_compaction_summary);
            assert!(snap.items.iter().any(|it| matches!(
                it,
                ConversationItem::SystemNotice { text, .. } if text.contains("上下文接近窗口上限，已自动压缩")
            )));
        }
    }

    // Thread B: Reactive OverflowError self-healing within the same turn
    let th_b = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.4".into()),
            ..Default::default()
        })
        .unwrap();
    for i in 1..=3 {
        let _ = rt
            .start_turn(StartTurnInput {
                thread_id: th_b.id.clone(),
                client_command_id: format!("of-{i}"),
                text: format!("测试超限自愈第 {i} 轮"),
                ..Default::default()
            })
            .unwrap();
        let snap = wait_for_turn_terminal(&rt, &th_b.id).await;
        assert_eq!(snap.turns.last().unwrap().status, TurnStatus::Completed);
        if i == 3 {
            assert!(snap.items.iter().any(|it| matches!(
                it,
                ConversationItem::AssistantMessage { text, .. }
                    if text == "窗口超限后同轮自动压缩重发成功"
            )));
            assert!(snap.items.iter().any(|it| matches!(
                it,
                ConversationItem::SystemNotice { text, .. } if text.contains("检测到上下文长度超限，已自动压缩")
            )));
        }
    }

    srv.await.unwrap();
}

#[tokio::test]
async fn test_3_six_way_parallel_readonly_tools_and_text_attachments_plus_dir_mention_and_rename() {
    let tmp = tempfile::tempdir().unwrap();
    let src_dir = tmp.path().join("src");
    std::fs::create_dir_all(src_dir.join("nested")).unwrap();
    for idx in 1..=6 {
        std::fs::write(
            src_dir.join(format!("mod_{idx}.rs")),
            format!("pub const MODULE_ID: usize = {idx};\n"),
        )
        .unwrap();
    }
    std::fs::write(src_dir.join("nested").join("helper.rs"), "pub fn help() {}\n").unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let srv = tokio::spawn(async move {
        // Round 1: Verify @src/ directory summary + inline small text + spilled >12KiB log with txtatt-* spill_id,
        // then emit 6 parallel `file_read` calls + 1 `tool_output_read` call in a single batch!
        let extracted_spill_id: String;
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let (_, body) = read_http_req(&mut s).await;
            let raw = serde_json::to_string(&body).unwrap();
            assert!(
                raw.contains("[引用目录: src/]"),
                "expected @src/ directory structure summary in turn context"
            );
            assert!(
                raw.contains("[附加文本文件: mini-note.txt"),
                "expected inline small text attachment"
            );
            assert!(
                raw.contains("[附加大日志文件: huge-crash.log") && raw.contains("txtatt-"),
                "expected spilled large log header with txtatt-* spill_id"
            );
            assert!(
                !raw.contains("UNIQUE_MIDDLE_PANIC_FRAME_777"),
                "middle of >12KiB log must be folded out of initial prompt context"
            );

            let marker = "spill_id=";
            let pos = raw.find(marker).expect("spill_id marker must exist") + marker.len();
            extracted_spill_id = raw[pos..]
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .collect();
            assert!(extracted_spill_id.starts_with("txtatt-"));

            let mut calls: Vec<(String, String, Value)> = (1..=6)
                .map(|i| {
                    (
                        format!("c_read_{i}"),
                        "file_read".to_string(),
                        json!({ "path": format!("src/mod_{i}.rs") }),
                    )
                })
                .collect();
            calls.push((
                "c_spill".to_string(),
                "tool_output_read".to_string(),
                json!({
                    "spill_id": extracted_spill_id,
                    "query": "UNIQUE_MIDDLE_PANIC_FRAME_777"
                }),
            ));
            write_sse_multi_tool_calls(s, &calls).await;
        }

        // Round 2: Verify `tool_output_read` found the middle panic frame and all 6 `file_read` outputs arrived!
        {
            let (mut s, _) = listener.accept().await.unwrap();
            let (_, body) = read_http_req(&mut s).await;
            let raw = serde_json::to_string(&body).unwrap();
            assert!(
                raw.contains("UNIQUE_MIDDLE_PANIC_FRAME_777"),
                "tool_output_read must retrieve middle line from txtatt-* SpillStore"
            );
            for i in 1..=6 {
                assert!(raw.contains(&format!("MODULE_ID: usize = {i}")));
            }
            write_sse_final_text_with_usage(s, "6 路并发读取与大日志按需检索验证通过", 600, 90).await;
        }
    });

    let tools = Arc::new(LocalCodingToolProvider::default());
    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), Some(tools)).unwrap();
    rt.set_workspace(SetWorkspaceInput {
        root_path: Some(tmp.path().to_string_lossy().to_string()),
    })
    .unwrap();

    // Verify `list_workspace_files` exposes trailing-slash directory entries while keeping files ranked cleanly
    let dir_list = rt.list_workspace_files("src/", 10).unwrap();
    assert!(dir_list.iter().any(|e| e == "src/"));

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-batch8".into()),
            name: "Mock Batch8".into(),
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
            provider_id: Some(prov.id),
            model_id: Some("gpt-5.4".into()),
            approval_mode: Some(ApprovalMode::ConfirmWrites),
            ..Default::default()
        })
        .unwrap();

    // Secret filename `.env` MUST be blocked before starting turn
    let secret_err = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-secret-block".into(),
            text: "看看这个配置".into(),
            text_attachments: vec![TextAttachmentInput {
                name: ".env.production".into(),
                content: "SECRET=123".into(),
            }],
            ..Default::default()
        })
        .unwrap_err();
    assert!(secret_err.contains("安全拦截"));

    // Build > 12 KiB log with unique middle marker
    let mut big_lines = Vec::new();
    for i in 1..=400 {
        if i == 200 {
            big_lines.push("ERROR at frame 200: UNIQUE_MIDDLE_PANIC_FRAME_777".to_string());
        } else {
            big_lines.push(format!(
                "[2026-11-28T20:00:00Z INFO worker] routine trace line number {i:04} padding_abcdef_0123456789"
            ));
        }
    }
    let big_log = big_lines.join("\n");
    assert!(big_log.len() > 16 * 1024);

    let _ = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-batch8-full".into(),
            text: "请结合目录结构与崩溃日志并发检查 6 个模块".into(),
            referenced_files: vec!["src/".into()],
            text_attachments: vec![
                TextAttachmentInput {
                    name: "mini-note.txt".into(),
                    content: "复现环境：Windows 11 Release".into(),
                },
                TextAttachmentInput {
                    name: "huge-crash.log".into(),
                    content: big_log,
                },
            ],
            ..Default::default()
        })
        .unwrap();

    let snap = wait_for_turn_terminal(&rt, &th.id).await;
    assert_eq!(snap.turns.last().unwrap().status, TurnStatus::Completed);

    // Verify all 6 parallel `file_read` actions succeeded in exact deterministic order 1..=6
    let read_targets: Vec<String> = snap
        .items
        .iter()
        .filter_map(|it| match it {
            ConversationItem::Action {
                tool_name: Some(tn),
                target_label,
                state,
                ..
            } if tn == "file_read" => {
                assert_eq!(*state, ActionState::Succeeded);
                Some(target_label.clone())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        read_targets,
        (1..=6)
            .map(|i| format!("src/mod_{i}.rs"))
            .collect::<Vec<_>>()
    );

    // Verify UserMessage recorded both TextAttachmentMeta items
    let user_msg = snap
        .items
        .iter()
        .find(|it| matches!(it, ConversationItem::UserMessage { .. }))
        .unwrap();
    if let ConversationItem::UserMessage {
        referenced_files,
        text_attachments,
        ..
    } = user_msg
    {
        assert_eq!(referenced_files, &vec!["src/".to_string()]);
        assert_eq!(text_attachments.len(), 2);
        assert_eq!(text_attachments[0].name, "mini-note.txt");
        assert_eq!(text_attachments[1].name, "huge-crash.log");
        assert!(text_attachments[1]
            .spill_id
            .as_deref()
            .unwrap()
            .starts_with("txtatt-"));
    }

    // Verify `rename_thread` updates SQLite + FTS5 + short Chinese fallback search!
    let renamed = rt
        .rename_thread(RenameThreadInput {
            thread_id: th.id.clone(),
            title: "网格雅可比奇异单元专项复盘".into(),
        })
        .unwrap();
    assert_eq!(renamed.title, "网格雅可比奇异单元专项复盘");
    assert_eq!(rt.open_thread(&th.id).unwrap().title, "网格雅可比奇异单元专项复盘");

    let hit_fts = rt.search_history("雅可比奇异").unwrap();
    assert!(hit_fts.hits.iter().any(|h| h.thread_id == th.id));

    let hit_short = rt.search_history("复盘").unwrap();
    assert!(hit_short.hits.iter().any(|h| h.thread_id == th.id));

    srv.await.unwrap();
}
