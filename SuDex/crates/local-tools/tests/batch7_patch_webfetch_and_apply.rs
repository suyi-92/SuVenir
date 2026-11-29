use serde_json::{json, Value};
use std::sync::Arc;
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ActionState, ApplyFileContentInput, ApprovalChoice, ApprovalMode, ConversationItem,
    CreateThreadInput, ModelOption, PreviewFileApplyInput, RespondApprovalInput, RevertFileInput,
    SaveProviderInput, StartTurnInput, StartTurnOutcome, TurnStatus, UndoActionInput,
    WireProtocol,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::tools::ToolProvider;
use sudex_runtime::SuDexRuntime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

async fn read_http_req(stream: &mut TcpStream) -> (String, Value) {
    let mut buf = Vec::with_capacity(16_384);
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

async fn write_sse_tool_call(
    mut stream: TcpStream,
    call_id: &str,
    tool_name: &str,
    args: &Value,
) {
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
    let done_evt = json!({
        "type": "response.completed",
        "response": { "id": format!("resp_{call_id}"), "status": "completed" }
    });
    let sse = format!("data: {item_evt}\n\ndata: {done_evt}\n\n");
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        sse.len(),
        sse
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    let _ = stream.shutdown().await;
}

async fn write_sse_final_text(mut stream: TcpStream, text: &str) {
    let delta_evt = json!({
        "type": "response.output_text.delta",
        "delta": text,
    });
    let done_evt = json!({
        "type": "response.completed",
        "response": { "id": "resp_done", "status": "completed" }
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

#[tokio::test]
async fn scoped_rules_are_attached_once_per_segment_without_changing_the_prefix() {
    let ws = tempfile::tempdir().unwrap();
    let sub = ws.path().join("subproj");
    std::fs::create_dir_all(sub.join("src")).unwrap();
    std::fs::write(ws.path().join("AGENTS.md"), "ROOT-CONTRACT").unwrap();
    std::fs::write(sub.join("AGENTS.md"), "SUB-CONTRACT").unwrap();
    std::fs::write(sub.join("src/CLAUDE.md"), "NESTED-CONTRACT").unwrap();
    std::fs::create_dir(sub.join("docs")).unwrap();
    std::fs::write(sub.join("docs/CLAUDE.md"), "DOCS-CONTRACT").unwrap();
    std::fs::create_dir(sub.join("src/module")).unwrap();
    std::fs::write(sub.join("src/module/AGENTS.md"), "BATCH-CONTRACT").unwrap();
    for file in ["lib.rs", "module/a.rs", "module/b.rs"] {
        std::fs::write(sub.join("src").join(file), "content").unwrap();
    }
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(Arc::new(LocalCodingToolProvider::new(Some(
            ws.path().into(),
        )))),
    )
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let provider = rt
        .save_provider(SaveProviderInput {
            id: Some("rules".into()),
            name: "Rules".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{}/v1", listener.local_addr().unwrap()),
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
            ..Default::default()
        })
        .unwrap();
    let server = tokio::spawn(async move {
        let mut prefix = None;
        for step in 0..6 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (_, req) = read_http_req(&mut sock).await;
            let current = (req["instructions"].clone(), req["tools"].clone());
            assert!(current.0.as_str().unwrap().contains("ROOT-CONTRACT"));
            assert!(!current.0.as_str().unwrap().contains("SUB-CONTRACT"));
            assert_eq!(prefix.get_or_insert_with(|| current.clone()), &current);
            let input = req["input"].as_array().unwrap();
            match step {
                0 => {
                    let first = req["input"].to_string();
                    for rule in ["SUB-CONTRACT", "NESTED-CONTRACT", "DOCS-CONTRACT"] {
                        assert_eq!(first.matches(rule).count(), 1);
                    }
                    let mut events = String::new();
                    for (id, file) in [("a", "lib.rs"), ("b", "module/a.rs"), ("c", "module/b.rs")] {
                        let args = json!({"path":format!("subproj/src/{file}")});
                        let event = json!({"type":"response.output_item.done","item":{
                            "type":"function_call","id":id,"call_id":id,"name":"file_read","arguments":args.to_string()}});
                        events.push_str(&format!("data: {event}\n\n"));
                    }
                    let done = json!({"type":"response.completed","response":{"id":"read-two"}});
                    sock.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{events}data: {done}\n\n").as_bytes()).await.unwrap();
                }
                1 | 5 => {
                    let outputs: Vec<_> = input
                        .iter()
                        .filter(|i| i["type"] == "function_call_output")
                        .filter_map(|i| i["output"].as_str())
                        .collect();
                    assert_eq!(outputs.len(), if step == 1 { 3 } else { 1 });
                    assert_eq!(
                        outputs
                            .iter()
                            .filter(|s| s.contains("SUB-CONTRACT"))
                            .count(),
                        usize::from(step == 5)
                    );
                    if step == 5 {
                        assert!(outputs.iter().any(|s| s.ends_with("[子目录项目规则：subproj/AGENTS.md]\nSUB-CONTRACT\n\n[子目录项目规则：subproj/src/CLAUDE.md]\nNESTED-CONTRACT")));
                    } else {
                        assert!(outputs.iter().all(|s| !s.contains("NESTED-CONTRACT")));
                        assert_eq!(outputs.iter().filter(|s| s.contains("BATCH-CONTRACT")).count(), 1);
                    }
                    if step == 1 {
                        write_sse_tool_call(
                            sock,
                            "again",
                            "file_read",
                            &json!({"path":"subproj/src/module/b.rs"}),
                        )
                        .await;
                    } else {
                        write_sse_final_text(sock, "done").await;
                    }
                }
                2 => {
                    assert!(!input.last().unwrap()["output"]
                        .as_str()
                        .unwrap()
                        .contains("子目录项目规则"));
                    write_sse_final_text(sock, "done").await;
                }
                3 => write_sse_final_text(sock, "压缩摘要").await,
                _ => {
                    write_sse_tool_call(
                        sock,
                        "list",
                        "workspace_list",
                        &json!({"path":"subproj/src"}),
                    )
                    .await
                }
            }
        }
    });
    for step in 0..2 {
        if step == 1 {
            let compact = rt
                .compact_thread(sudex_protocol::CompactThreadInput {
                    thread_id: thread.id.clone(),
                    focus_note: None,
                })
                .await
                .unwrap();
            assert!(compact.compacted_count > 0 && compact.used_model_summary);
        }
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: format!("rules-{step}"),
                referenced_files: if step == 0 {
                    vec!["subproj/src/lib.rs".into(), "subproj/docs/".into()]
                } else { Vec::new() },
                text: "读取项目文件".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected started turn")
        };
        assert_eq!(
            tokio::time::timeout(
                std::time::Duration::from_secs(10),
                rt.wait_for_turn(&turn.id)
            )
            .await
            .unwrap()
            .unwrap()
            .status,
            TurnStatus::Completed
        );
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

#[tokio::test]
async fn first_turn_inherits_workspace_and_next_input_reports_file_and_branch_drift() {
    let ws = tempfile::tempdir().unwrap();
    std::fs::create_dir(ws.path().join(".git")).unwrap();
    let head = ws.path().join(".git/HEAD");
    let file = ws.path().join("read.txt");
    std::fs::write(&head, "ref: refs/heads/main").unwrap();
    std::fs::write(&file, "first").unwrap();
    let tools = Arc::new(LocalCodingToolProvider::new(None));
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(tools.clone()),
    )
    .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let provider = rt
        .save_provider(SaveProviderInput {
            id: Some("drift".into()),
            name: "Drift".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{}/v1", listener.local_addr().unwrap()),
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
    tools.set_workspace_path(Some(ws.path().to_owned())).unwrap();
    let thread = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(provider.id),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(std::path::Path::new(thread.workspace_root.as_deref().unwrap()).canonicalize().unwrap(), ws.path().canonicalize().unwrap());
    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let (_, initial) = read_http_req(&mut sock).await;
        write_sse_tool_call(sock, "read", "file_read", &json!({"path":"./read.txt"})).await;
        for step in 1..=4 {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (_, req) = read_http_req(&mut sock).await;
            assert_eq!(initial["instructions"], req["instructions"]);
            assert_eq!(initial["tools"], req["tools"]);
            let tail = req["input"].as_array().unwrap().last().unwrap().to_string();
            assert_eq!(
                tail.contains("[工作区状态变更：当前 Git 分支已切换为 topic]"),
                step == 2
            );
            assert_eq!(tail.contains("[外部文件变更提示"), matches!(step, 2 | 4));
            if matches!(step, 2 | 4) {
                assert!(tail.contains("read.txt]"));
            }
            write_sse_final_text(sock, "done").await;
        }
    });
    for turn in 0..4 {
        if turn == 1 {
            std::fs::write(&file, "changed").unwrap();
            std::fs::write(&head, "ref: refs/heads/topic").unwrap();
        }
        if turn == 3 {
            std::fs::remove_file(&file).unwrap();
        }
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: format!("drift-{turn}"),
                text: "继续".into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected started turn")
        };
        assert_eq!(
            rt.wait_for_turn(&turn.id).await.unwrap().status,
            TurnStatus::Completed
        );
    }
    server.await.unwrap();
}

#[tokio::test]
async fn batch7_apply_patch_atomic_multi_file_add_fuzzy_update_move_delete_and_full_undo() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws_patch");
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(
        ws.join("src/calc.rs"),
        "pub fn compute(val: i32) -> i32 {   \n    let offset = 10;\n    val + offset\n}\n",
    )
    .unwrap();
    std::fs::write(
        ws.join("src/legacy_name.rs"),
        "pub const LEGACY_TAG: &str = \"v1\";\n",
    )
    .unwrap();
    std::fs::write(ws.join("src/obsolete.txt"), "remove this file\n").unwrap();
    std::fs::write(ws.join(".env"), "SECRET_KEY=never_touch\n").unwrap();

    let db_path = tmp.path().join("batch7_patch.db");
    let llm_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let llm_addr = llm_listener.local_addr().unwrap();

    // Patch 1: Attempt to touch `.env` alongside `src/calc.rs` -> MUST fail atomically without modifying `src/calc.rs`!
    let forbidden_patch = "\
*** Begin Patch
*** Update File: src/calc.rs
@@
-    let offset = 10;
+    let offset = 999;
*** Update File: .env
@@
-SECRET_KEY=never_touch
+SECRET_KEY=tampered
*** End Patch";

    // Patch 2: Valid 4-in-1 multi-file V4A patch:
    // - Add `src/added.rs`
    // - Fuzzy indentation/trailing-space Update `src/calc.rs` (unindented context lines!)
    // - Move + Update `src/legacy_name.rs` -> `src/modern_name.rs`
    // - Delete `src/obsolete.txt`
    let valid_patch = "\
*** Begin Patch
*** Add File: src/added.rs
+pub fn greet() -> &'static str {
+    \"hello batch7\"
+}
*** Update File: src/calc.rs
@@ pub fn compute
 let offset = 10;
-val + offset
+val + offset * 2
*** Update File: src/legacy_name.rs
*** Move to: src/modern_name.rs
@@
-pub const LEGACY_TAG: &str = \"v1\";
+pub const MODERN_TAG: &str = \"v2\";
*** Delete File: src/obsolete.txt
*** End Patch";

    let server = tokio::spawn(async move {
        // Round 0: model attempts forbidden `.env` batch
        let (mut s0, _) = llm_listener.accept().await.unwrap();
        let (_, req0) = read_http_req(&mut s0).await;
        let tools_str = serde_json::to_string(&req0["tools"]).unwrap();
        assert!(tools_str.contains("apply_patch"));
        write_sse_tool_call(s0, "cp_bad", "apply_patch", &json!({ "patch": forbidden_patch }))
            .await;

        // Round 1: model sees `.env` rejection and submits valid 4-file batch
        let (mut s1, _) = llm_listener.accept().await.unwrap();
        let (_, req1) = read_http_req(&mut s1).await;
        let body1_str = serde_json::to_string(&req1).unwrap();
        assert!(body1_str.contains(".env"), "expected .env guard feedback");
        write_sse_tool_call(s1, "cp_ok", "apply_patch", &json!({ "patch": valid_patch })).await;

        // Round 2: model finishes turn
        let (mut s2, _) = llm_listener.accept().await.unwrap();
        let (_, req2) = read_http_req(&mut s2).await;
        let body2_str = serde_json::to_string(&req2).unwrap();
        assert!(
            body2_str.contains("filesChanged") && body2_str.contains("src/modern_name.rs"),
            "unexpected round 2 tool output: {body2_str}"
        );
        write_sse_final_text(s2, "已完成多文件原子补丁变更。").await;
    });

    let ws_str = ws.to_string_lossy().to_string();
    let tools = Arc::new(LocalCodingToolProvider::new(Some(ws.clone())));
    let rt = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        tools as Arc<dyn ToolProvider>,
    )
    .unwrap();

    rt.save_provider(SaveProviderInput {
        id: Some("local-b7".into()),
        name: "Local Batch 7".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{llm_addr}/v1/responses"),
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
            title: Some("Batch7 原子补丁测试".into()),
            workspace_root: Some(ws_str.clone()),
            provider_id: Some("local-b7".into()),
            model_id: Some("gpt-6.2-sol".into()),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "b7-patch-1".into(),
            text: "执行多文件重构".into(),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn started");
    };

    assert_eq!(
        rt.wait_for_turn(&turn.id).await.unwrap().status,
        TurnStatus::Completed
    );
    server.await.unwrap();

    // Verify `.env` untouched and all 4 valid operations landed on disk
    assert_eq!(
        std::fs::read_to_string(ws.join(".env")).unwrap(),
        "SECRET_KEY=never_touch\n"
    );
    assert!(ws.join("src/added.rs").is_file());
    let calc_after = std::fs::read_to_string(ws.join("src/calc.rs")).unwrap();
    assert!(
        calc_after.contains("    val + offset * 2"),
        "Tier-3 fuzzy match must preserve 4-space indentation: {calc_after}"
    );
    assert!(!ws.join("src/legacy_name.rs").exists());
    assert_eq!(
        std::fs::read_to_string(ws.join("src/modern_name.rs"))
            .unwrap()
            .replace("\r\n", "\n"),
        "pub const MODERN_TAG: &str = \"v2\";\n"
    );
    assert!(!ws.join("src/obsolete.txt").exists());

    // Reopen runtime from SQLite + `edit-blobs/` CAS to verify cross-restart persistence & full multi-file undo!
    drop(rt);
    let tools_reopened = Arc::new(LocalCodingToolProvider::new(Some(ws.clone())));
    let rt2 = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        tools_reopened as Arc<dyn ToolProvider>,
    )
    .unwrap();

    let snap = rt2.open_thread(&th.id).unwrap();
    assert_eq!(
        snap.net_file_diffs.len(),
        5,
        "expected 5 net file diff entries (added, calc, legacy_name deleted, modern_name added, obsolete deleted)"
    );
    for entry in &snap.net_file_diffs {
        assert!(
            entry.can_revert_file,
            "every entry including deleted/moved files must be revertible: {:?}",
            entry
        );
    }

    let patch_action_id = snap
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::Action {
                id,
                tool_name,
                state,
                undo_token,
                ..
            } if tool_name.as_deref() == Some("apply_patch")
                && *state == ActionState::Succeeded
                && undo_token.is_some() =>
            {
                Some(id.clone())
            }
            _ => None,
        })
        .expect("expected succeeded apply_patch action with undo_token");

    // Undo the single `apply_patch` action -> ALL 5 file paths (including deleted `obsolete.txt` & moved `legacy_name.rs`) restore atomically!
    let undone_snap = rt2
        .undo_action_edit(UndoActionInput {
            thread_id: th.id.clone(),
            item_id: patch_action_id,
        })
        .unwrap();
    assert!(undone_snap.net_file_diffs.is_empty());
    assert!(!ws.join("src/added.rs").exists());
    assert!(!ws.join("src/modern_name.rs").exists());
    assert_eq!(
        std::fs::read_to_string(ws.join("src/legacy_name.rs")).unwrap(),
        "pub const LEGACY_TAG: &str = \"v1\";\n"
    );
    assert_eq!(
        std::fs::read_to_string(ws.join("src/obsolete.txt")).unwrap(),
        "remove this file\n"
    );
    assert!(
        std::fs::read_to_string(ws.join("src/calc.rs"))
            .unwrap()
            .contains("    val + offset\n")
    );
}

#[tokio::test]
async fn batch7_web_fetch_ssrf_blocking_domain_approval_and_code_block_controlled_apply() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws_web");
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join("src/panel.tsx"), "export const Version = 1;\n").unwrap();

    // 1. Local HTTP documentation server (simulating external doc server via explicit test loopback hook)
    let doc_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let doc_addr = doc_listener.local_addr().unwrap();
    let doc_srv = tokio::spawn(async move {
        for page_no in 1..=2 {
            let (mut sock, _) = doc_listener.accept().await.unwrap();
            let (path, _) = read_http_req(&mut sock).await;
            let html = format!(
                "<!DOCTYPE html><html><head><title>Doc Page {page_no}</title><script>evil()</script></head>\
                 <body><nav>SkipNav</nav><main><h1>Section {page_no}</h1><p>Path is <code>{path}</code>.</p></main></body></html>"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                html.len(),
                html
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
            let _ = sock.shutdown().await;
        }
    });

    // 2. Mock LLM server running in PlanOnly mode:
    //    - First tries SSRF to `https://169.254.169.254/latest/meta-data/` -> hard-blocked at prepare!
    //    - Then fetches `http://127.0.0.1:<doc_port>/guide` -> pauses for inline approval (`ApproveForThread`)!
    //    - Then fetches `http://127.0.0.1:<doc_port>/api` -> auto-approved for same domain (`web_fetch:127.0.0.1`) without second prompt!
    let llm_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let llm_addr = llm_listener.local_addr().unwrap();
    let doc_url_1 = format!("http://127.0.0.1:{}/guide", doc_addr.port());
    let doc_url_2 = format!("http://127.0.0.1:{}/api", doc_addr.port());

    let llm_srv = tokio::spawn(async move {
        // Step 0: SSRF attempt to cloud metadata IP
        let (mut s0, _) = llm_listener.accept().await.unwrap();
        let (_, req0) = read_http_req(&mut s0).await;
        let tools_str = serde_json::to_string(&req0["tools"]).unwrap();
        assert!(
            tools_str.contains("web_fetch"),
            "PlanOnly must expose web_fetch"
        );
        assert!(
            tools_str.contains("apply_patch"),
            "PlanOnly must preserve the workspace tool schema"
        );
        write_sse_tool_call(
            s0,
            "wf_ssrf",
            "web_fetch",
            &json!({ "url": "https://169.254.169.254/latest/meta-data/" }),
        )
        .await;

        // Step 1: SSRF blocked -> now fetch `/guide` (triggers first domain approval)
        let (mut s1, _) = llm_listener.accept().await.unwrap();
        let (_, req1) = read_http_req(&mut s1).await;
        let b1 = serde_json::to_string(&req1).unwrap();
        assert!(b1.contains("SSRF 安全拦截"), "expected SSRF rejection: {b1}");
        write_sse_tool_call(s1, "wf_1", "web_fetch", &json!({ "url": doc_url_1 })).await;

        // Step 2: `/guide` extracted -> now fetch `/api` on same domain (should NOT pause for approval!)
        let (mut s2, _) = llm_listener.accept().await.unwrap();
        let (_, req2) = read_http_req(&mut s2).await;
        let b2 = serde_json::to_string(&req2).unwrap();
        assert!(b2.contains("# Section 1"));
        assert!(!b2.contains("evil()"));
        assert!(!b2.contains("SkipNav"));
        write_sse_tool_call(s2, "wf_2", "web_fetch", &json!({ "url": doc_url_2 })).await;

        // Step 3: `/api` extracted -> finish turn
        let (mut s3, _) = llm_listener.accept().await.unwrap();
        let (_, req3) = read_http_req(&mut s3).await;
        let b3 = serde_json::to_string(&req3).unwrap();
        assert!(b3.contains("# Section 2"));
        write_sse_final_text(s3, "已完成文档查阅并整理方案。").await;
    });

    let ws_str = ws.to_string_lossy().to_string();
    let tools = Arc::new(LocalCodingToolProvider::new(Some(ws.clone())));
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(tools as Arc<dyn ToolProvider>),
    )
    .unwrap();
    rt.set_allow_loopback_web_fetch_for_tests(true);

    rt.save_provider(SaveProviderInput {
        id: Some("local-wf".into()),
        name: "Local WebFetch".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: format!("http://{llm_addr}/v1/responses"),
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
            title: Some("Batch7 WebFetch 测试".into()),
            workspace_root: Some(ws_str.clone()),
            provider_id: Some("local-wf".into()),
            model_id: Some("gpt-6.2-sol".into()),
            approval_mode: Some(ApprovalMode::PlanOnly),
            ..Default::default()
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "b7-wf-1".into(),
            text: "查阅开发文档".into(),
            approval_mode: Some(ApprovalMode::PlanOnly),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn started");
    };

    // Wait for inline approval prompt on `wf_1` and grant `ApproveForThread` (`web_fetch:127.0.0.1`)
    let mut approved = false;
    for _ in 0..80 {
        let snap = rt.open_thread(&th.id).unwrap();
        if let Some((app_id, digest)) = snap.items.iter().find_map(|it| match it {
            ConversationItem::Approval {
                approval_id,
                plan_digest,
                decision,
                ..
            } if decision.is_none() => Some((approval_id.clone(), plan_digest.clone())),
            _ => None,
        }) {
            rt.respond_approval(RespondApprovalInput {
                thread_id: th.id.clone(),
                approval_id: app_id,
                decision: ApprovalChoice::ApproveForThread,
                expected_plan_digest: Some(digest),
            })
            .unwrap();
            approved = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(approved, "expected inline domain approval prompt for web_fetch");

    assert_eq!(
        rt.wait_for_turn(&turn.id).await.unwrap().status,
        TurnStatus::Completed
    );
    doc_srv.await.unwrap();
    llm_srv.await.unwrap();

    // 3. Test controlled code-block preview & apply (`preview_workspace_file_apply` + `apply_workspace_file_content` + `revert_file_changes`)
    let preview = rt
        .preview_workspace_file_apply(PreviewFileApplyInput {
            thread_id: Some(th.id.clone()),
            workspace_root: None,
            file_path: "src/panel.tsx".into(),
            new_content: "export const Version = 2;\nexport const Ready = true;\n".into(),
        })
        .unwrap();
    assert!(preview.existed_before);
    assert_eq!(preview.added_lines, 2);
    assert_eq!(preview.removed_lines, 1);
    assert!(preview.unified_diff.contains("+export const Version = 2;"));

    let applied = rt
        .apply_workspace_file_content(ApplyFileContentInput {
            thread_id: th.id.clone(),
            file_path: "src/panel.tsx".into(),
            new_content: "export const Version = 2;\nexport const Ready = true;\n".into(),
            expected_base_sha256: Some(preview.base_sha256),
        })
        .unwrap();
    assert_eq!(applied.file_path, "src/panel.tsx");
    assert_eq!(applied.snapshot.net_file_diffs.len(), 1);
    assert!(
        std::fs::read_to_string(ws.join("src/panel.tsx"))
            .unwrap()
            .contains("Version = 2")
    );

    let reverted = rt
        .revert_file_changes(RevertFileInput {
            thread_id: th.id.clone(),
            file_path: "src/panel.tsx".into(),
        })
        .unwrap();
    assert!(reverted.snapshot.net_file_diffs.is_empty());
    assert_eq!(
        std::fs::read_to_string(ws.join("src/panel.tsx")).unwrap(),
        "export const Version = 1;\n"
    );
}
