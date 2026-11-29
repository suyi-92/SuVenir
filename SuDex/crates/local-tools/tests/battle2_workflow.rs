use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use sudex_local_tools::process::run_managed_process_streaming;
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ApprovalChoice, ConversationItem, CreateThreadInput, ModelOption, RespondApprovalInput,
    RuntimeEventPayload, SaveProviderInput, StartTurnInput, StartTurnOutcome, TurnStatus,
    UndoActionInput, WireProtocol,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::tools::ToolProvider;
use sudex_runtime::SuDexRuntime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    format!("{:x}", h.finalize())
}

async fn read_http_json_body(stream: &mut TcpStream) -> Value {
    let mut buf = Vec::with_capacity(8192);
    let mut header_end = None;
    let mut content_len = 0usize;
    let mut chunk = [0u8; 4096];

    loop {
        let n = stream.read(&mut chunk).await.expect("read socket");
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = Some(pos + 4);
                let headers = String::from_utf8_lossy(&buf[..pos]);
                for line in headers.lines() {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse().unwrap_or(0);
                        }
                    }
                }
            }
        }
        if let Some(end) = header_end {
            if buf.len() >= end + content_len {
                break;
            }
        }
    }
    let body = &buf[header_end.unwrap_or(0)..];
    serde_json::from_slice(body).unwrap_or(Value::Null)
}

#[tokio::test]
async fn streaming_process_emits_chunks_before_exit_and_preserves_split_multibyte_utf8() {
    let tmp = tempfile::tempdir().expect("tempdir");

    // 1) Split 3-byte Chinese UTF-8 characters across separate flushes -> ZERO U+FFFD!
    let split_utf8_chunks: Arc<Mutex<Vec<(Instant, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let split_chunks_ref = Arc::clone(&split_utf8_chunks);
    let (_cancel_tx, mut cancel_rx) = tokio::sync::watch::channel(false);

    let ps_split_script = concat!(
        "$s = [Console]::OpenStandardOutput();",
        "$b = [System.Text.Encoding]::UTF8.GetBytes(\"中文多字节验证\n\");",
        "$s.Write($b, 0, 2); $s.Flush(); Start-Sleep -Milliseconds 140;",
        "$s.Write($b, 2, 5); $s.Flush(); Start-Sleep -Milliseconds 140;",
        "$s.Write($b, 7, $b.Length - 7); $s.Flush();"
    );

    let split_res = run_managed_process_streaming(
        "powershell.exe",
        &[
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            ps_split_script.to_string(),
        ],
        tmp.path(),
        Duration::from_secs(15),
        &mut cancel_rx,
        Some(Arc::new(move |chunk: &str| {
            split_chunks_ref
                .lock()
                .unwrap()
                .push((Instant::now(), chunk.to_string()));
        })),
    )
    .await
    .expect("run split utf8 process");

    assert_eq!(split_res.exit_code, Some(0));
    let split_joined: String = split_utf8_chunks
        .lock()
        .unwrap()
        .iter()
        .map(|(_, s)| s.as_str())
        .collect();
    assert!(
        split_joined.contains("中文多字节验证"),
        "expected intact Chinese text, got: {split_joined:?}"
    );
    assert!(
        !split_joined.contains('\u{FFFD}'),
        "UTF-8 multi-byte split must NEVER emit U+FFFD: {split_joined:?}"
    );

    // 2) Multi-stage stdout + stderr streaming: verify first chunk arrives well before child exits
    let received: Arc<Mutex<Vec<(Instant, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let received_ref = Arc::clone(&received);
    let (_tx2, mut rx2) = tokio::sync::watch::channel(false);

    let cmd = concat!(
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;",
        "Write-Output '阶段1-实时流开始'; [Console]::Out.Flush();",
        "Start-Sleep -Milliseconds 250;",
        "Write-Output '阶段2-中文增量输出'; [Console]::Error.WriteLine('警告流测试'); [Console]::Out.Flush();",
        "Start-Sleep -Milliseconds 250;",
        "Write-Output '阶段3-流式完成'"
    );

    let out = run_managed_process_streaming(
        "powershell.exe",
        &[
            "-NoProfile".to_string(),
            "-NonInteractive".to_string(),
            "-Command".to_string(),
            cmd.to_string(),
        ],
        tmp.path(),
        Duration::from_secs(15),
        &mut rx2,
        Some(Arc::new(move |chunk: &str| {
            received_ref
                .lock()
                .unwrap()
                .push((Instant::now(), chunk.to_string()));
        })),
    )
    .await
    .expect("run multi-stage streaming process");
    let finished_at = Instant::now();

    assert_eq!(out.exit_code, Some(0));
    let events = received.lock().unwrap().clone();
    assert!(
        events.len() >= 2,
        "expected at least 2 incremental streaming callbacks, got {}",
        events.len()
    );
    let lead_ms = finished_at
        .saturating_duration_since(events[0].0)
        .as_millis();
    assert!(
        lead_ms >= 150,
        "first chunk must arrive well before child process exits (lead_ms={lead_ms})"
    );
    let streamed_text: String = events.iter().map(|(_, s)| s.as_str()).collect();
    assert!(streamed_text.contains("阶段1-实时流开始"));
    assert!(streamed_text.contains("阶段2-中文增量输出"));
    assert!(streamed_text.contains("[stderr] 警告流测试"));
    assert!(streamed_text.contains("阶段3-流式完成"));
    assert!(!streamed_text.contains('\u{FFFD}'));
}

#[tokio::test]
async fn runtime_emits_action_output_delta_and_overlays_live_output_on_open_thread() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let provider = Arc::new(LocalCodingToolProvider::new(Some(tmp.path().to_path_buf())));

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Step 1: request command_run
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let instructions = req["instructions"].as_str().unwrap();
            let host_check = if instructions.contains("PowerShell 7 (pwsh.exe") {
                "echo ok && echo done"
            } else {
                assert!(instructions.contains("Windows PowerShell 5.1 (powershell.exe)"));
                "if ($PSVersionTable.PSVersion.Major -ne 5) { exit 1 }; echo done"
            };
            let cmd = format!(
                "Write-Output 'LIVE_CHUNK_ALPHA'; Start-Sleep -Milliseconds 400; {host_check}; \
                 Write-Output \"中文-$ProgressPreference\"; Write-Output 'LIVE_CHUNK_BETA'"
            );
            let args_json = serde_json::to_string(&json!({ "command": cmd })).unwrap();
            let sse = format!(
                "data: {}\n\ndata: {}\n\n",
                json!({
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "call_id": "call_live_cmd",
                        "name": "command_run",
                        "arguments": args_json
                    }
                }),
                json!({
                    "type": "response.completed",
                    "response": { "id": "resp_live_1" }
                })
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        // Step 2: finish turn
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"命令执行完成\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_live_2\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), Some(provider))
        .expect("open runtime");
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-stream-oai".into()),
            name: "Mock Stream OAI".into(),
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

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-live-rt".into(),
            text: "执行流式命令".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    // Wait for approval prompt and approve once
    let (approval_id, plan_digest) = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let ev = rx.recv().await.unwrap();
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
    })
    .await
    .expect("approval timeout");

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(plan_digest),
    })
    .unwrap();

    // Wait for ActionOutputDelta while running and verify open_thread overlays live output!
    let mut saw_delta = false;
    let mut saw_live_overlay = false;
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let ev = rx.recv().await.unwrap();
            match ev.payload {
                RuntimeEventPayload::ActionOutputDelta {
                    item_id,
                    output_text,
                    ..
                } => {
                    if output_text.contains("LIVE_CHUNK_ALPHA") {
                        saw_delta = true;
                        let reopened = rt.open_thread(&th.id).unwrap();
                        if let Some(ConversationItem::Action {
                            output_text: Some(live_txt),
                            ..
                        }) = reopened.items.iter().find(|it| it.id() == item_id)
                        {
                            if live_txt.contains("LIVE_CHUNK_ALPHA") {
                                saw_live_overlay = true;
                            }
                        }
                    }
                }
                RuntimeEventPayload::TurnUpdated { turn: t }
                    if t.id == turn.id && t.status != TurnStatus::Running =>
                {
                    break;
                }
                _ => {}
            }
        }
    })
    .await
    .expect("turn completion timeout");

    assert!(saw_delta, "must emit ActionOutputDelta during command_run");
    assert!(
        saw_live_overlay,
        "open_thread during running command must preserve live_action_output overlay"
    );

    let snapshot = rt.open_thread(&th.id).unwrap();
    assert!(snapshot.items.iter().any(|it| matches!(it, ConversationItem::Action {
        exit_code: Some(0), output_text: Some(text), ..
    } if text.lines().any(|line| line == "done") && text.contains("中文-SilentlyContinue") && text.contains("LIVE_CHUNK_BETA"))));
    server.await.unwrap();
}

#[tokio::test]
async fn workspace_file_listing_and_reference_resolution_enforce_hard_security_guards() {
    let parent = tempfile::tempdir().expect("parent tempdir");
    let ws = parent.path().join("project");
    std::fs::create_dir_all(ws.join("src/nested")).unwrap();
    std::fs::create_dir_all(ws.join(".git")).unwrap();
    std::fs::create_dir_all(ws.join(".ssh")).unwrap();
    std::fs::create_dir_all(ws.join(".gnupg")).unwrap();
    std::fs::create_dir_all(ws.join("target/stable")).unwrap();
    std::fs::create_dir_all(ws.join("node_modules/pkg")).unwrap();

    std::fs::write(ws.join("src/main.rs"), "fn main() { println!(\"hello\"); }\n").unwrap();
    std::fs::write(ws.join("src/nested/guide.md"), "# 架构说明\n").unwrap();
    // > 16 KiB Chinese content to test UTF-8 safe truncation
    let big_chinese = "中文架构约束记录\n".repeat(1200);
    assert!(big_chinese.len() > 20 * 1024);
    std::fs::write(ws.join("src/long.txt"), &big_chinese).unwrap();
    std::fs::write(ws.join("src/binary.bin"), b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").unwrap();

    // Forbidden paths inside workspace & outside workspace (including .envrc, .env_local, .env-prod!)
    std::fs::write(ws.join(".env"), "API_KEY=secret").unwrap();
    std::fs::write(ws.join(".env.local"), "API_KEY=secret2").unwrap();
    std::fs::write(ws.join(".env.example"), "API_KEY=example").unwrap();
    std::fs::write(ws.join(".envrc"), "export SECRET=1").unwrap();
    std::fs::write(ws.join(".env_local"), "SECRET=2").unwrap();
    std::fs::write(ws.join(".env-prod"), "SECRET=3").unwrap();
    std::fs::write(ws.join(".git/config"), "[core]\n").unwrap();
    std::fs::write(ws.join(".ssh/id_rsa"), "PRIVATE KEY").unwrap();
    std::fs::write(ws.join(".gnupg/secring.gpg"), "GPG").unwrap();
    std::fs::write(ws.join("target/stable/suterm.exe"), "BIN").unwrap();
    std::fs::write(ws.join("node_modules/pkg/index.js"), "export {}").unwrap();
    std::fs::write(parent.path().join("outside.txt"), "outside secret").unwrap();

    let provider = LocalCodingToolProvider::new(Some(ws.clone()));

    // 1) list_workspace_files excludes sensitive/build dirs and ranks filename matches first
    let all_listed = provider.list_workspace_files("", 50).unwrap();
    assert!(all_listed.iter().any(|p| p == "src/main.rs"));
    assert!(all_listed.iter().any(|p| p == "src/nested/guide.md"));
    for forbidden in [
        ".env",
        ".env.local",
        ".env.example",
        ".envrc",
        ".env_local",
        ".env-prod",
        ".git/config",
        ".ssh/id_rsa",
        ".gnupg/secring.gpg",
        "target/stable/suterm.exe",
        "node_modules/pkg/index.js",
    ] {
        assert!(
            !all_listed.iter().any(|p| p == forbidden),
            "list_workspace_files must NEVER expose {forbidden}: {all_listed:?}"
        );
    }

    let query_main = provider.list_workspace_files("main", 10).unwrap();
    assert_eq!(query_main.first().map(String::as_str), Some("src/main.rs"));

    // 2) resolve_referenced_file succeeds on safe text files & safely truncates > 16 KiB UTF-8
    let (main_rel, main_content) = provider.resolve_referenced_file("src/main.rs").unwrap();
    assert_eq!(main_rel, "src/main.rs");
    assert!(main_content.contains("fn main()"));

    let (long_rel, long_content) = provider.resolve_referenced_file("src/long.txt").unwrap();
    assert_eq!(long_rel, "src/long.txt");
    assert!(long_content.contains("超过 16 KiB 摘录上限，已截断"));
    assert!(!long_content.contains('\u{FFFD}'));

    // 3) Hard-reject all forbidden, escaping, and binary paths
    for bad in [
        ".env",
        ".env.local",
        ".env.example",
        ".envrc",
        ".env_local",
        ".env-prod",
        ".git/config",
        ".ssh/id_rsa",
        ".gnupg/secring.gpg",
        "target/stable/suterm.exe",
        "../outside.txt",
        "src/binary.bin",
    ] {
        let res = provider.resolve_referenced_file(bad);
        assert!(
            res.is_err(),
            "resolve_referenced_file MUST hard-reject {bad}, got Ok({:?})",
            res.ok()
        );
    }
}

#[tokio::test]
async fn file_edit_safe_undo_restores_bytes_deletes_new_files_and_refuses_external_modifications() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let ws = tmp.path();
    std::fs::create_dir_all(ws.join("src")).unwrap();

    let original_bytes = b"line-1\r\nold_value = 1;\r\nline-3\r\n".to_vec();
    let original_sha = sha256_hex(&original_bytes);
    let demo_path = ws.join("src/demo.ts");
    let created_path = ws.join("src/brand_new.ts");
    std::fs::write(&demo_path, &original_bytes).unwrap();

    let provider = Arc::new(LocalCodingToolProvider::new(Some(ws.to_path_buf())));

    // Mock server handles 3 turns:
    // Turn 1: file_edit existing src/demo.ts (1 -> 42) -> will be undone cleanly
    // Turn 2: file_edit creating src/brand_new.ts -> will be undone (deleted)
    // Turn 3: file_edit existing src/demo.ts (1 -> 77) -> externally mutated -> undo MUST refuse!
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let expected_sha_for_server = original_sha.clone();
    let server = tokio::spawn(async move {
        let edits = [
            (
                "call_rt_edit_1",
                json!({
                    "path": "src/demo.ts",
                    "expected_sha256": expected_sha_for_server,
                    "edits": [{
                        "old_text": "old_value = 1;",
                        "new_text": "old_value = 42;"
                    }]
                }),
                "已修改 demo.ts -> 42",
            ),
            (
                "call_rt_create_2",
                json!({
                    "path": "src/brand_new.ts",
                    "create_if_missing": true,
                    "edits": [{
                        "old_text": "",
                        "new_text": "export const created = true;\n"
                    }]
                }),
                "已新建 brand_new.ts",
            ),
            (
                "call_rt_edit_3",
                json!({
                    "path": "src/demo.ts",
                    "expected_sha256": expected_sha_for_server,
                    "edits": [{
                        "old_text": "old_value = 1;",
                        "new_text": "old_value = 77;"
                    }]
                }),
                "已修改 demo.ts -> 77",
            ),
        ];

        for (idx, (call_id, args, reply)) in edits.into_iter().enumerate() {
            // Step A: request file_edit
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_json_body(&mut sock).await;
                let args_json = serde_json::to_string(&args).unwrap();
                let sse = format!(
                    "data: {}\n\ndata: {}\n\n",
                    json!({
                        "type": "response.output_item.done",
                        "item": {
                            "type": "function_call",
                            "call_id": call_id,
                            "name": "file_edit",
                            "arguments": args_json
                        }
                    }),
                    json!({
                        "type": "response.completed",
                        "response": { "id": format!("resp_e_{idx}_a") }
                    })
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            // Step B: finish turn
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_json_body(&mut sock).await;
                let sse = format!(
                    "data: {}\n\ndata: {}\n\n",
                    json!({ "type": "response.output_text.delta", "delta": reply }),
                    json!({ "type": "response.completed", "response": { "id": format!("resp_e_{idx}_b") } })
                );
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), Some(provider))
        .expect("open runtime");
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("mock-undo-oai".into()),
            name: "Mock Undo OAI".into(),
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

    async fn run_and_approve_edit(
        rt: &Arc<SuDexRuntime>,
        thread_id: &str,
        cmd_id: &str,
        prompt: &str,
    ) -> String {
        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread_id.to_string(),
                client_command_id: cmd_id.to_string(),
                text: prompt.to_string(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };

        let (approval_id, plan_digest) = tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let ev = rx.recv().await.unwrap();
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
        })
        .await
        .expect("approval timeout");

        rt.respond_approval(RespondApprovalInput {
            thread_id: thread_id.to_string(),
            approval_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: Some(plan_digest),
        })
        .unwrap();

        let finished = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(finished.status, TurnStatus::Completed);

        let snap = rt.open_thread(thread_id).unwrap();
        snap.items
            .iter()
            .rev()
            .find_map(|it| match it {
                ConversationItem::Action {
                    id,
                    undo_token: Some(_),
                    undone: false,
                    ..
                } => Some(id.clone()),
                _ => None,
            })
            .expect("Action must carry undo_token")
    }

    // Part 1: Undo existing file edit -> restores exact bytes & SHA-256, marks undone, blocks repeat undo
    let edit1_id = run_and_approve_edit(&rt, &th.id, "cmd-u1", "修改 demo.ts 为 42").await;
    assert!(std::fs::read_to_string(&demo_path)
        .unwrap()
        .contains("old_value = 42;"));

    let snap_after_u1 = rt
        .undo_action_edit(UndoActionInput {
            thread_id: th.id.clone(),
            item_id: edit1_id.clone(),
        })
        .expect("undo_action_edit 1 succeeds");
    assert_eq!(sha256_hex(&std::fs::read(&demo_path).unwrap()), original_sha);
    assert_eq!(std::fs::read(&demo_path).unwrap(), original_bytes);
    match snap_after_u1
        .items
        .iter()
        .find(|it| it.id() == edit1_id)
        .unwrap()
    {
        ConversationItem::Action {
            undone, undo_token, ..
        } => {
            assert!(*undone);
            assert!(undo_token.is_none());
        }
        _ => panic!("expected Action"),
    }
    assert!(snap_after_u1.items.iter().any(|it| matches!(
        it,
        ConversationItem::SystemNotice { text, .. } if text.contains("已撤销")
    )));
    // Second undo must fail
    assert!(rt
        .undo_action_edit(UndoActionInput {
            thread_id: th.id.clone(),
            item_id: edit1_id,
        })
        .is_err());

    // Part 2: Undo newly created file -> deletes created file cleanly
    let create2_id = run_and_approve_edit(&rt, &th.id, "cmd-u2", "新建 brand_new.ts").await;
    assert!(created_path.exists());
    rt.undo_action_edit(UndoActionInput {
        thread_id: th.id.clone(),
        item_id: create2_id,
    })
    .expect("undo_action_edit 2 succeeds");
    assert!(!created_path.exists(), "undo of created file must delete it");

    // Part 3: External manual modification after file_edit -> SHA-256 mismatch refuses WITHOUT overwriting!
    let edit3_id = run_and_approve_edit(&rt, &th.id, "cmd-u3", "修改 demo.ts 为 77").await;
    assert!(std::fs::read_to_string(&demo_path)
        .unwrap()
        .contains("old_value = 77;"));

    let user_manual_bytes = b"line-1\r\nold_value = 999; // user manual edit\r\nline-3\r\n";
    std::fs::write(&demo_path, user_manual_bytes).unwrap();

    let mismatch_err = rt
        .undo_action_edit(UndoActionInput {
            thread_id: th.id.clone(),
            item_id: edit3_id,
        })
        .expect_err("must refuse undo when disk SHA-256 mismatches");
    assert!(
        mismatch_err.contains("手动修改")
            || mismatch_err.contains("SHA-256")
            || mismatch_err.contains("变动")
            || mismatch_err.contains("不一致"),
        "unexpected mismatch error: {mismatch_err}"
    );
    // Crucial safety invariant: user's manual bytes are 100% preserved!
    assert_eq!(std::fs::read(&demo_path).unwrap(), user_manual_bytes);

    server.await.unwrap();
}

#[tokio::test]
async fn concurrent_double_undo_succeeds_exactly_once_and_cleanly_rejects_second() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let ws = tmp.path();
    std::fs::create_dir_all(ws.join("src")).unwrap();

    let original_bytes = b"export const count = 1;\n".to_vec();
    let original_sha = sha256_hex(&original_bytes);
    let target_path = ws.join("src/counter.ts");
    std::fs::write(&target_path, &original_bytes).unwrap();

    let provider = Arc::new(LocalCodingToolProvider::new(Some(ws.to_path_buf())));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let sha_for_server = original_sha.clone();

    let server = tokio::spawn(async move {
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let args_json = serde_json::to_string(&json!({
                "path": "src/counter.ts",
                "expected_sha256": sha_for_server,
                "edits": [{
                    "old_text": "count = 1;",
                    "new_text": "count = 2;"
                }]
            }))
            .unwrap();
            let sse = format!(
                "data: {}\n\ndata: {}\n\n",
                json!({
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "call_id": "call_race_undo",
                        "name": "file_edit",
                        "arguments": args_json
                    }
                }),
                json!({
                    "type": "response.completed",
                    "response": { "id": "resp_race_1" }
                })
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已修改 counter.ts\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_race_2\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), Some(provider))
        .expect("open runtime");
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("race-oai".into()),
            name: "Race OAI".into(),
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

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-race-undo".into(),
            text: "修改 counter.ts".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    let (approval_id, plan_digest) = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let ev = rx.recv().await.unwrap();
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
    })
    .await
    .expect("approval timeout");

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(plan_digest),
    })
    .unwrap();

    assert_eq!(
        rt.wait_for_turn(&turn.id).await.unwrap().status,
        TurnStatus::Completed
    );

    let snap = rt.open_thread(&th.id).unwrap();
    let action_id = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Action {
                id,
                undo_token: Some(_),
                ..
            } => Some(id.clone()),
            _ => None,
        })
        .expect("action with undo token");

    // Fire two concurrent undo_action_edit calls synchronized via a Barrier(2)
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let rt1 = Arc::clone(&rt);
    let rt2 = Arc::clone(&rt);
    let tid1 = th.id.clone();
    let tid2 = th.id.clone();
    let aid1 = action_id.clone();
    let aid2 = action_id.clone();
    let b1 = Arc::clone(&barrier);
    let b2 = Arc::clone(&barrier);

    let h1 = tokio::task::spawn_blocking(move || {
        b1.wait();
        rt1.undo_action_edit(UndoActionInput {
            thread_id: tid1,
            item_id: aid1,
        })
    });
    let h2 = tokio::task::spawn_blocking(move || {
        b2.wait();
        rt2.undo_action_edit(UndoActionInput {
            thread_id: tid2,
            item_id: aid2,
        })
    });

    let r1 = h1.await.unwrap();
    let r2 = h2.await.unwrap();
    let ok_count = usize::from(r1.is_ok()) + usize::from(r2.is_ok());
    let err_count = usize::from(r1.is_err()) + usize::from(r2.is_err());
    assert_eq!(ok_count, 1, "exactly ONE concurrent undo may succeed");
    assert_eq!(err_count, 1, "second concurrent undo MUST fail cleanly");

    assert_eq!(
        sha256_hex(&std::fs::read(&target_path).unwrap()),
        original_sha
    );
    let final_snap = rt.open_thread(&th.id).unwrap();
    let undo_notices = final_snap
        .items
        .iter()
        .filter(|it| matches!(it, ConversationItem::SystemNotice { text, .. } if text.contains("已撤销")))
        .count();
    assert_eq!(
        undo_notices, 1,
        "must emit exactly 1 undo SystemNotice, never duplicate"
    );

    server.await.unwrap();
}
