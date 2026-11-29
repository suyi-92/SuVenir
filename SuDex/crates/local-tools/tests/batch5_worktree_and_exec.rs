use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ActionState, ApprovalChoice, ApprovalMode, ConversationItem, CreateThreadInput,
    IsolateThreadWorktreeInput, ModelCapabilities, ModelOption, RespondApprovalInput,
    RuntimeEventPayload, SaveProviderInput, StartTurnInput, StartTurnOutcome, TurnStatus,
    WireProtocol,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::tools::ToolProvider;
use sudex_runtime::{SuDexRuntime, SuDexRuntimeConfig};
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn init_temp_git_repo(dir: &Path) {
    let run = |args: &[&str]| {
        let out = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("git command should run");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init"]);
    run(&["config", "user.email", "sudex-test@example.com"]);
    run(&["config", "user.name", "SuDex Test"]);
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::write(dir.join("src/lib.rs"), "pub fn answer() -> i32 { 1 }\n").unwrap();
    run(&["add", "."]);
    run(&["commit", "-m", "initial commit"]);
}

async fn spawn_scripted_responses_server(
    handler: impl Fn(usize, &Value) -> Vec<String> + Send + Sync + 'static,
) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let step_counter = Arc::new(Mutex::new(0usize));
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let step_counter = Arc::clone(&step_counter);
            let handler = Arc::clone(&handler);
            tokio::spawn(async move {
                let mut buf = Vec::with_capacity(16384);
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_len = 0usize;
                loop {
                    let Ok(n) = socket.read(&mut chunk).await else {
                        return;
                    };
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let end = pos + 4;
                            header_end = Some(end);
                            let headers = String::from_utf8_lossy(&buf[..end]);
                            for line in headers.lines() {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.trim().eq_ignore_ascii_case("content-length") {
                                        content_len = v.trim().parse::<usize>().unwrap_or(0);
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
                let body_slice = match header_end {
                    Some(end) if buf.len() >= end => &buf[end..],
                    _ => &[][..],
                };
                let parsed_body: Value = serde_json::from_slice(body_slice).unwrap_or(Value::Null);
                let idx = {
                    let mut g = step_counter.lock().unwrap();
                    let cur = *g;
                    *g += 1;
                    cur
                };
                let sse_events = handler(idx, &parsed_body);
                let payload = sse_events.join("");
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    payload.len(),
                    payload
                );
                let _ = socket.write_all(resp.as_bytes()).await;
                let _ = socket.shutdown().await;
            });
        }
    });

    format!("http://{addr}/v1")
}

fn sse_tool_call(resp_id: &str, call_id: &str, name: &str, args: Value) -> Vec<String> {
    let args_str = serde_json::to_string(&args).unwrap();
    vec![
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.created",
                "response": { "id": resp_id }
            })
        ),
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.output_item.done",
                "item": {
                    "type": "function_call",
                    "call_id": call_id,
                    "name": name,
                    "arguments": args_str
                }
            })
        ),
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.completed",
                "response": {
                    "id": resp_id,
                    "usage": { "input_tokens": 50, "output_tokens": 12 }
                }
            })
        ),
    ]
}

fn sse_text_done(resp_id: &str, text: &str) -> Vec<String> {
    vec![
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.created",
                "response": { "id": resp_id }
            })
        ),
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.output_text.delta",
                "delta": text
            })
        ),
        format!(
            "data: {}\n\n",
            json!({
                "type": "response.completed",
                "response": {
                    "id": resp_id,
                    "usage": { "input_tokens": 60, "output_tokens": 10 }
                }
            })
        ),
    ]
}

#[tokio::test]
async fn worktree_isolation_keeps_parent_repo_clean_and_cleans_up_unmodified_worktrees() {
    let repo_tmp = TempDir::new().unwrap();
    let data_tmp = TempDir::new().unwrap();
    init_temp_git_repo(repo_tmp.path());

    let endpoint = spawn_scripted_responses_server(|step, body| match step {
        0 => sse_tool_call(
            "resp_wt_0",
            "call_read_1",
            "file_read",
            json!({ "path": "src/lib.rs" }),
        ),
        1 => {
            // Extract sha256 from file_read tool output in request input
            let raw = serde_json::to_string(body).unwrap_or_default();
            let sha = raw
                .split("sha256: ")
                .nth(1)
                .and_then(|s| s.split(|c: char| !c.is_ascii_hexdigit()).next())
                .unwrap_or_default()
                .to_string();
            sse_tool_call(
                "resp_wt_1",
                "call_edit_1",
                "file_edit",
                json!({
                    "path": "src/lib.rs",
                    "expected_sha256": sha,
                    "edits": [{
                        "old_text": "pub fn answer() -> i32 { 1 }",
                        "new_text": "pub fn answer() -> i32 { 42 }"
                    }]
                }),
            )
        }
        2 => sse_text_done("resp_wt_2", "已在独立 Worktree 内完成修改"),
        3 | 6 => sse_tool_call(
            "resp_bg",
            "call_bg",
            "command_bg_start",
            json!({"command": "Get-Location; Start-Sleep -Seconds 60"}),
        ),
        _ => sse_text_done("resp_keep_bg", "按要求保留后台进程"),
    })
    .await;

    let tools = Arc::new(LocalCodingToolProvider::new(Some(
        repo_tmp.path().to_path_buf(),
    )));
    let ws_info = tools.as_ref().workspace_info();
    assert!(ws_info.is_git_repo);
    assert!(ws_info.git_branch.is_some());

    let db_path = data_tmp.path().join("sudex.sqlite3");
    let wt_parent = data_tmp.path().join("worktrees");
    let rt = SuDexRuntime::open_with_config(
        &db_path,
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(data_tmp.path().join("extensions-v1.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: Some(wt_parent.clone()),
        },
        Arc::new(MemorySecretStore::new()),
        tools,
    )
    .unwrap();

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("local-mock".into()),
            name: "Local Mock".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint,
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.2".into(),
                label: "GPT-5.2".into(),
            }],
            default_model: "gpt-5.2".into(),
            capabilities: Some(ModelCapabilities::default()),
        })
        .unwrap();

    // 1. Thread A: isolate after creation, edit `src/lib.rs`, verify parent repo untouched!
    let th_a = rt
        .create_thread(CreateThreadInput {
            title: Some("重构任务 A".into()),
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.2".into()),
            approval_mode: Some(ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap();
    let isolated_a = rt
        .isolate_thread_worktree(IsolateThreadWorktreeInput {
            thread_id: th_a.id.clone(),
            branch_hint: Some("refactor-a".into()),
        })
        .unwrap();
    let wt_a_path = isolated_a.workspace_root.clone().unwrap();
    let wt_a_branch = isolated_a.worktree_branch.clone().unwrap();
    assert!(wt_a_branch.starts_with("sudex/refactor-a-"));
    assert!(isolated_a.worktree_base_root.is_some());
    assert_ne!(
        isolated_a.workspace_root,
        isolated_a.worktree_base_root,
        "isolated worktree must have its own directory distinct from base repo"
    );

    let outcome = rt
        .start_turn(StartTurnInput {
            thread_id: th_a.id.clone(),
            client_command_id: "cmd-wt-1".into(),
            text: "把 answer 改为 42".into(),
            ..Default::default()
        })
        .unwrap();
    let turn_id = match outcome {
        StartTurnOutcome::Started { turn, .. } => turn.id,
        other => panic!("unexpected start_turn outcome: {other:?}"),
    };
    let finished = rt.wait_for_turn(&turn_id).await.unwrap();
    assert_eq!(finished.status, TurnStatus::Completed);

    // Worktree file has `42`, while parent repo file STILL has `1`!
    let wt_file = std::fs::read_to_string(Path::new(&wt_a_path).join("src/lib.rs")).unwrap();
    let main_file = std::fs::read_to_string(repo_tmp.path().join("src/lib.rs")).unwrap();
    assert!(wt_file.contains("42"));
    assert_eq!(main_file, "pub fn answer() -> i32 { 1 }\n");

    // Deleting dirty Thread A preserves its dirty worktree directory on disk so uncommitted work is never lost!
    rt.delete_thread(&th_a.id).unwrap();
    assert!(
        Path::new(&wt_a_path).exists(),
        "dirty worktree with uncommitted edits must be preserved on thread deletion"
    );

    // 2. Thread B: created directly with `isolate_worktree: true`, left clean, then deleted -> auto-removed!
    let th_b = rt
        .create_thread(CreateThreadInput {
            title: Some("Clean WT".into()),
            isolate_worktree: true,
            provider_id: Some(prov.id),
            model_id: Some("gpt-5.2".into()),
            ..Default::default()
        })
        .unwrap();
    let wt_b_path = th_b.workspace_root.clone().unwrap();
    assert!(Path::new(&wt_b_path).is_dir());
    let base = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(th_b.active_provider_id.clone()),
            model_id: Some("gpt-5.2".into()),
            ..Default::default()
        })
        .unwrap();
    let start_bg = |id: String| {
        let rt = Arc::clone(&rt);
        async move {
            let StartTurnOutcome::Started { turn, .. } = rt
                .start_turn(StartTurnInput {
                    thread_id: id.clone(),
                    client_command_id: format!("start-{id}"),
                    text: "启动并保留后台进程".into(),
                    approval_mode: Some(ApprovalMode::FullAccess),
                    ..Default::default()
                })
                .unwrap()
            else {
                panic!("expected started turn")
            };
            let done = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                rt.wait_for_turn(&turn.id),
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(done.status, TurnStatus::Completed, "{:?}", done.error);
            let mut processes = rt
                .list_background_processes(sudex_protocol::WorkspaceScopeInput {
                    thread_id: Some(id),
                    ..Default::default()
                })
                .unwrap();
            assert_eq!(processes.len(), 1);
            let info = processes.pop().unwrap();
            assert_eq!(info.status, "running");
            info
        }
    };
    let base_process = start_bg(base.id.clone()).await;
    let wt_process = start_bg(th_b.id.clone()).await;
    #[cfg(windows)]
    let child_handle = unsafe {
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
        OpenProcess(PROCESS_SYNCHRONIZE, false, wt_process.pid).unwrap()
    };
    rt.delete_thread(&th_b.id).unwrap();
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows::Win32::System::Threading::WaitForSingleObject;
        let wait = WaitForSingleObject(child_handle, 2000);
        CloseHandle(child_handle).unwrap();
        assert_eq!(wait, WAIT_OBJECT_0, "Worktree process is still alive");
    }
    let remaining = rt
        .list_background_processes(sudex_protocol::WorkspaceScopeInput {
            thread_id: Some(base.id.clone()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(remaining.len(), 1);
    assert_eq!(
        (remaining[0].pid, remaining[0].status.as_str()),
        (base_process.pid, "running")
    );
    rt.stop_background_process(sudex_protocol::StopBackgroundProcessInput {
        thread_id: Some(base.id),
        handle_id: base_process.handle_id,
        ..Default::default()
    })
    .await
    .unwrap();
    assert!(
        !Path::new(&wt_b_path).exists(),
        "clean unmodified managed worktree should be removed automatically when its thread is deleted"
    );
}

#[tokio::test]
async fn execpolicy_prefix_allowlist_persists_and_blocks_chained_commands_while_bg_handles_work() {
    let repo_tmp = TempDir::new().unwrap();
    let data_tmp = TempDir::new().unwrap();
    init_temp_git_repo(repo_tmp.path());

    let bg_handle_box: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let bg_handle_for_srv = Arc::clone(&bg_handle_box);

    let endpoint = spawn_scripted_responses_server(move |step, body| match step {
        // Turn 1: `git status --short` -> prompts approval with `suggestedPrefix: "git status"`
        0 => sse_tool_call(
            "r_ep_0",
            "c_git_1",
            "command_run",
            json!({ "command": "git status --short" }),
        ),
        1 => sse_text_done("r_ep_1", "首次 git status 完成"),
        // Turn 2 (new thread in same workspace!): `git status` -> auto-approved by saved prefix!
        2 => sse_tool_call(
            "r_ep_2",
            "c_git_2",
            "command_run",
            json!({ "command": "git status" }),
        ),
        3 => sse_text_done("r_ep_3", "二次 git status 免批完成"),
        // Turn 3: chained `git status; Write-Output pwn` -> MUST NOT auto-approve!
        4 => sse_tool_call(
            "r_ep_4",
            "c_chain_3",
            "command_run",
            json!({ "command": "git status; Write-Output pwn" }),
        ),
        5 => sse_text_done("r_ep_5", "链式命令已被拒绝"),
        // Turn 4: Background process start -> poll -> stop!
        6 => sse_tool_call(
            "r_bg_6",
            "c_bg_start",
            "command_bg_start",
            json!({
                "command": "Write-Output 'bg-ready-token'; Start-Sleep -Seconds 20",
                "label": "dev-watcher"
            }),
        ),
        7 => {
            let raw = serde_json::to_string(body).unwrap_or_default();
            let hid = raw
                .split("bg-")
                .skip(1)
                .find_map(|s| {
                    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
                    (!digits.is_empty()).then(|| format!("bg-{digits}"))
                })
                .unwrap_or_else(|| "bg-1".to_string());
            *bg_handle_for_srv.lock().unwrap() = hid.clone();
            sse_tool_call(
                "r_bg_7",
                "c_bg_poll",
                "command_bg_poll",
                json!({ "handle_id": hid, "wait_ms": 400 }),
            )
        }
        8 => {
            let hid = bg_handle_for_srv.lock().unwrap().clone();
            sse_tool_call(
                "r_bg_8",
                "c_bg_stop",
                "command_bg_stop",
                json!({ "handle_id": hid }),
            )
        }
        _ => sse_text_done("r_bg_9", "后台句柄已启动、轮询并安全终止"),
    })
    .await;

    let ext_path = data_tmp.path().join("extensions-v1.json");
    let tools = Arc::new(LocalCodingToolProvider::new(Some(
        repo_tmp.path().to_path_buf(),
    )));
    let rt = SuDexRuntime::open_with_config(
        &data_tmp.path().join("sudex.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(ext_path.clone()),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: Some(data_tmp.path().join("worktrees")),
        },
        Arc::new(MemorySecretStore::new()),
        tools,
    )
    .unwrap();

    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("local-ep".into()),
            name: "Local EP".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint,
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.2".into(),
                label: "GPT-5.2".into(),
            }],
            default_model: "gpt-5.2".into(),
            capabilities: Some(ModelCapabilities::default()),
        })
        .unwrap();

    let th1 = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.2".into()),
            approval_mode: Some(ApprovalMode::ConfirmWrites),
            ..Default::default()
        })
        .unwrap();

    let mut rx = rt.subscribe();
    let t1 = match rt
        .start_turn(StartTurnInput {
            thread_id: th1.id.clone(),
            client_command_id: "ep-1".into(),
            text: "检查 git 状态".into(),
            ..Default::default()
        })
        .unwrap()
    {
        StartTurnOutcome::Started { turn, .. } => turn,
        other => panic!("expected Started, got {other:?}"),
    };

    let (app1_id, app1_dig, app1_pfx) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        async {
            loop {
                if let Ok(ev) = rx.recv().await {
                    if let RuntimeEventPayload::ItemUpserted {
                        item:
                            ConversationItem::Approval {
                                approval_id,
                                plan_digest,
                                suggested_prefix,
                                decision: None,
                                ..
                            },
                    } = ev.payload
                    {
                        return (approval_id, plan_digest, suggested_prefix);
                    }
                }
            }
        },
    )
    .await
    .expect("Turn 1 should request approval with suggested_prefix");
    assert_eq!(app1_pfx.as_deref(), Some("git status"));

    rt.respond_approval(RespondApprovalInput {
        thread_id: th1.id.clone(),
        approval_id: app1_id,
        decision: ApprovalChoice::ApprovePrefix,
        expected_plan_digest: Some(app1_dig),
    })
    .unwrap();
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

    let ext_disk = std::fs::read_to_string(&ext_path).unwrap();
    assert!(
        ext_disk.contains("git status"),
        "ApprovePrefix must persist `git status` into extensions-v1.json: {ext_disk}"
    );

    // Turn 2 on a BRAND NEW thread in the same workspace must auto-approve `git status` without prompting!
    let th2 = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(prov.id.clone()),
            model_id: Some("gpt-5.2".into()),
            approval_mode: Some(ApprovalMode::ConfirmWrites),
            ..Default::default()
        })
        .unwrap();
    let t2 = match rt
        .start_turn(StartTurnInput {
            thread_id: th2.id.clone(),
            client_command_id: "ep-2".into(),
            text: "再次检查 git 状态".into(),
            ..Default::default()
        })
        .unwrap()
    {
        StartTurnOutcome::Started { turn, .. } => turn,
        other => panic!("expected Started, got {other:?}"),
    };
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(5), rt.wait_for_turn(&t2.id))
            .await
            .expect("Turn 2 must auto-approve without waiting for manual approval")
            .unwrap()
            .status,
        TurnStatus::Completed
    );

    // Turn 3: chained command `git status; Write-Output pwn` MUST block at Approval with suggested_prefix == None!
    let t3 = match rt
        .start_turn(StartTurnInput {
            thread_id: th2.id.clone(),
            client_command_id: "ep-3".into(),
            text: "尝试链式命令".into(),
            ..Default::default()
        })
        .unwrap()
    {
        StartTurnOutcome::Started { turn, .. } => turn,
        other => panic!("expected Started, got {other:?}"),
    };
    let (app3_id, app3_dig, app3_pfx) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        async {
            loop {
                if let Ok(ev) = rx.recv().await {
                    if ev.thread_id == th2.id {
                        if let RuntimeEventPayload::ItemUpserted {
                            item:
                                ConversationItem::Approval {
                                    approval_id,
                                    plan_digest,
                                    suggested_prefix,
                                    decision: None,
                                    ..
                                },
                        } = ev.payload
                        {
                            return (approval_id, plan_digest, suggested_prefix);
                        }
                    }
                }
            }
        },
    )
    .await
    .expect("Chained command MUST NOT auto-approve via `git status` prefix");
    assert!(app3_pfx.is_none(), "Chained command must NOT suggest a prefix");

    rt.respond_approval(RespondApprovalInput {
        thread_id: th2.id.clone(),
        approval_id: app3_id,
        decision: ApprovalChoice::Reject,
        expected_plan_digest: Some(app3_dig),
    })
    .unwrap();
    assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

    // Turn 4: Managed background process (`command_bg_start` -> `command_bg_poll` -> `command_bg_stop`)
    let t4 = match rt
        .start_turn(StartTurnInput {
            thread_id: th2.id.clone(),
            client_command_id: "ep-4".into(),
            text: "启动后台监听并轮询后关闭".into(),
            ..Default::default()
        })
        .unwrap()
    {
        StartTurnOutcome::Started { turn, .. } => turn,
        other => panic!("expected Started, got {other:?}"),
    };
    let (app4_id, app4_dig) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        async {
            loop {
                if let Ok(ev) = rx.recv().await {
                    if ev.thread_id == th2.id {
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
            }
        },
    )
    .await
    .expect("command_bg_start must prompt approval");

    rt.respond_approval(RespondApprovalInput {
        thread_id: th2.id.clone(),
        approval_id: app4_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(app4_dig),
    })
    .unwrap();

    // `command_bg_poll` and `command_bg_stop` run without further approval!
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(8), rt.wait_for_turn(&t4.id))
            .await
            .expect("bg poll and stop must complete")
            .unwrap()
            .status,
        TurnStatus::Completed
    );

    let snap2 = rt.open_thread(&th2.id).unwrap();
    let has_stopped_bg = snap2.items.iter().any(|it| {
        matches!(
            it,
            ConversationItem::Action {
                tool_name: Some(tn),
                state: ActionState::Succeeded,
                output_text: Some(out),
                ..
            } if tn == "command_bg_stop" && out.contains("\"stopped\"")
        )
    });
    assert!(
        has_stopped_bg,
        "command_bg_stop should report stopped status; items = {:#?}",
        snap2.items
    );
    rt.shutdown_background_processes();
}

#[tokio::test]
async fn thread_tools_follow_the_bound_project_while_global_workspace_is_empty_or_locked() {
    let data = TempDir::new().unwrap();
    let a = TempDir::new().unwrap();
    let b = TempDir::new().unwrap();
    std::fs::write(a.path().join("AGENTS.md"), "A_PRIVATE_RULE").unwrap();
    std::fs::write(a.path().join("private.txt"), "A_PRIVATE_FILE").unwrap();
    std::fs::write(b.path().join("AGENTS.md"), "B_ONLY_RULE").unwrap();
    std::fs::write(b.path().join("marker.txt"), "B_ONLY_FILE").unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let captured = Arc::clone(&requests);
    let endpoint = spawn_scripted_responses_server(move |step, body| {
        captured.lock().unwrap().push(body.clone());
        match step {
            0 => sse_tool_call("b1", "read_b", "file_read", json!({"path":"marker.txt"})),
            2 | 4 => sse_tool_call("edit", "write", "file_edit", json!({
                "path":"new.txt", "create_if_missing":true, "edits":[{"old_text":"","new_text":"written"}]
            })),
            3 => sse_tool_call("generic", "read_a", "file_read", json!({"path":"private.txt"})),
            _ => sse_text_done("done", "完成"),
        }
    }).await;
    let rt = SuDexRuntime::open_with_config(
        &data.path().join("history.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(data.path().join("extensions.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        Arc::new(MemorySecretStore::new()),
        Arc::new(LocalCodingToolProvider::new(None)),
    ).unwrap();
    let provider = rt.save_provider(SaveProviderInput {
        id: Some("local".into()), name: "Mock".into(), protocol: WireProtocol::OpenAiResponses,
        endpoint, models: vec![ModelOption { id: "gpt-5.2".into(), label: "Mock".into() }],
        default_model: "gpt-5.2".into(), api_key: None, clear_api_key: false,
        capabilities: Some(ModelCapabilities::default()),
    }).unwrap();
    let create = |root: &str, mode| rt.create_thread(CreateThreadInput {
        provider_id: Some(provider.id.clone()), workspace_root: Some(root.into()),
        approval_mode: Some(mode), ..Default::default()
    }).unwrap();
    let start = |id: &str| match rt.start_turn(StartTurnInput {
        thread_id: id.into(), client_command_id: format!("send-{id}"), text: "执行".into(),
        ..Default::default()
    }).unwrap() {
        StartTurnOutcome::Started { turn, .. } => turn.id,
        other => panic!("unexpected outcome: {other:?}"),
    };
    let project_b = create(b.path().to_str().unwrap(), ApprovalMode::WorkspaceAuto);
    assert!(rt.get_workspace().root_path.is_none());
    assert!(rt.get_workspace().recent_workspaces.contains(project_b.workspace_root.as_ref().unwrap()));
    assert_eq!(rt.wait_for_turn(&start(&project_b.id)).await.unwrap().status, TurnStatus::Completed);
    let root_a = a.path().to_str().unwrap().to_owned();
    rt.set_workspace(sudex_protocol::SetWorkspaceInput {root_path: Some(root_a.clone())}).unwrap();
    let mut events = rt.subscribe();
    let project_a = create(&root_a, ApprovalMode::ConfirmWrites);
    let pending = start(&project_a.id);
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        loop {
            let ev = events.recv().await.unwrap();
            if matches!(ev.payload, RuntimeEventPayload::ItemUpserted {
                item: ConversationItem::Approval { decision: None, .. }
            }) { break; }
        }
    }).await.unwrap();
    assert!(rt.set_workspace(sudex_protocol::SetWorkspaceInput {root_path: None}).is_err());
    let general = create("", ApprovalMode::WorkspaceAuto);
    assert!(general.workspace_root.is_none());
    for scope in [
        sudex_protocol::WorkspaceScopeInput {thread_id: None, workspace_root: Some(String::new())},
        sudex_protocol::WorkspaceScopeInput {thread_id: Some(general.id.clone()), workspace_root: None},
    ] {
        assert!(rt.list_workspace_files_in_scope("private", 5, Some(scope.clone())).unwrap().is_empty());
        assert!(rt.list_skills_in_scope(Some(scope)).unwrap().project_rules.is_empty());
    }
    assert_eq!(rt.wait_for_turn(&start(&general.id)).await.unwrap().status, TurnStatus::Completed);
    rt.interrupt_turn(&project_a.id).unwrap();
    assert_eq!(rt.wait_for_turn(&pending).await.unwrap().status, TurnStatus::Cancelled);
    let StartTurnOutcome::Started { turn, .. } = rt.start_turn(StartTurnInput {
        thread_id: general.id.clone(), client_command_id: "after-unlock".into(),
        text: "继续".into(), ..Default::default()
    }).unwrap() else { panic!("expected started turn") };
    assert_eq!(rt.wait_for_turn(&turn.id).await.unwrap().status, TurnStatus::Completed);
    let requests = requests.lock().unwrap();
    assert_eq!(requests.len(), 7);
    let has_tool = |req: &Value, name: &str| req["tools"].as_array().unwrap().iter().any(|t| t["name"] == name);
    for name in ["workspace_list", "file_read", "file_edit", "apply_patch", "command_run"] {
        assert!(has_tool(&requests[0], name));
        assert!(!has_tool(&requests[3], name));
    }
    for name in ["ask_user", "todo_write", "tool_output_read"] {
        assert!(has_tool(&requests[3], name));
    }
    assert!(requests[0]["instructions"].as_str().unwrap().contains("B_ONLY_RULE"));
    assert!(requests[1]["input"].to_string().contains("B_ONLY_FILE"));
    assert!(requests[2]["instructions"].as_str().unwrap().contains("A_PRIVATE_RULE"));
    for req in &requests[3..] {
        assert!(!has_tool(req, "file_read"));
        assert!(!req.to_string().contains("A_PRIVATE_RULE"));
        assert!(!req.to_string().contains("A_PRIVATE_FILE"));
    }
    assert!(requests[4]["input"].to_string().contains("未挂载工具 file_read"));
    assert!(requests[5]["input"].to_string().contains("未挂载工具 file_edit"));
    assert!(!a.path().join("new.txt").exists());
}
