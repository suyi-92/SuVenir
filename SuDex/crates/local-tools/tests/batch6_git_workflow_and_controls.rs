use serde_json::{json, Value};
use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ApprovalChoice, ApprovalMode, ConversationItem, CreateThreadInput, GitCommitInput,
    GitFileStatusKind, InspectGitWorkingTreeInput, MergeThreadWorktreeInput, ModelOption,
    RespondApprovalInput, RuntimeEventPayload, SaveProviderInput, StartTurnInput,
    StartTurnOutcome, StopBackgroundProcessInput, TurnStatus, UpdateAllowedPrefixInput,
    WireProtocol, WorkspaceScopeInput,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::{SuDexRuntime, SuDexRuntimeConfig};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

fn run_git(cwd: &Path, args: &[&str]) {
    let out = Command::new("git")
        .arg("-C")
        .arg(cwd)
        .args(args)
        .output()
        .expect("git should execute");
    assert!(
        out.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&out.stderr)
    );
}

fn init_sample_git_repo(repo_dir: &Path) {
    std::fs::create_dir_all(repo_dir.join("src")).unwrap();
    std::fs::write(
        repo_dir.join("src/lib.rs"),
        "pub fn compute() -> i32 {\n    1\n}\n",
    )
    .unwrap();
    std::fs::write(repo_dir.join("README.md"), "# Demo Repo\n").unwrap();

    run_git(repo_dir, &["init", "-b", "main"]);
    run_git(repo_dir, &["config", "user.name", "SuDex Test"]);
    run_git(repo_dir, &["config", "user.email", "test@sudex.local"]);
    run_git(repo_dir, &["add", "."]);
    run_git(repo_dir, &["commit", "-m", "initial commit"]);
}

async fn read_http_json_body(stream: &mut TcpStream) -> Value {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut tmp).await.unwrap();
        assert!(n > 0);
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };
    let header_str = std::str::from_utf8(&buf[..header_end]).unwrap();
    let mut content_len = 0usize;
    for line in header_str.split("\r\n") {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }
    while buf.len() < header_end + content_len {
        let n = stream.read(&mut tmp).await.unwrap();
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    serde_json::from_slice(&buf[header_end..header_end + content_len]).unwrap_or(Value::Null)
}

async fn write_sse_text_reply(stream: &mut TcpStream, reply: &str) {
    let sse = format!(
        "data: {}\n\ndata: [DONE]\n\n",
        json!({
            "choices": [{
                "delta": { "content": reply },
                "finish_reason": "stop"
            }]
        })
    );
    let resp = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        sse.len(),
        sse
    );
    stream.write_all(resp.as_bytes()).await.unwrap();
    stream.flush().await.unwrap();
}

async fn reply_start_background(socket: &mut TcpStream) {
    let tc_chunk = json!({
        "choices": [{
            "delta": {
                "tool_calls": [{
                    "index": 0,
                    "id": "call_bg_ui_1",
                    "type": "function",
                    "function": {
                        "name": "command_bg_start",
                        "arguments": "{\"command\":\"Write-Output 'BG_LIVE_SERVER_UP'; Start-Sleep -Seconds 30\",\"label\":\"dev-preview\"}"
                    }
                }]
            },
            "finish_reason": "tool_calls"
        }]
    });
    let sse2 = format!("data: {tc_chunk}\n\ndata: [DONE]\n\n");
    let resp2 = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        sse2.len(),
        sse2
    );
    socket.write_all(resp2.as_bytes()).await.unwrap();
    socket.flush().await.unwrap();
}

#[test]
fn git_working_tree_inspect_scoped_commit_and_worktree_merge_lifecycle() {
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("project-main");
    let wt_parent = tmp.path().join("managed-worktrees");
    let data_dir = tmp.path().join("data");
    init_sample_git_repo(&repo_dir);

    let tools = Arc::new(LocalCodingToolProvider::new(Some(repo_dir.clone())));
    let runtime = SuDexRuntime::open_with_config(
        &data_dir.join("history.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(data_dir.join("extensions.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: Some(wt_parent.clone()),
        },
        Arc::new(MemorySecretStore::new()),
        tools,
    )
    .unwrap();

    // Create an isolated worktree thread (`sudex/*`)
    let wt_thread = runtime
        .create_thread(CreateThreadInput {
            title: Some("隔离特性开发".into()),
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
            isolate_worktree: true,
            ..Default::default()
        })
        .unwrap();
    let wt_root = Path::new(wt_thread.workspace_root.as_deref().unwrap()).to_path_buf();
    let wt_branch = wt_thread.worktree_branch.clone().unwrap();
    assert!(wt_branch.starts_with("sudex/"));
    assert_ne!(wt_root, repo_dir);

    // Modify tracked file + create untracked file + create an unrelated second untracked file
    std::fs::write(
        wt_root.join("src/lib.rs"),
        "pub fn compute() -> i32 {\n    42\n}\n",
    )
    .unwrap();
    std::fs::write(wt_root.join("src/helper.rs"), "pub const STEP: i32 = 2;\n").unwrap();
    std::fs::write(wt_root.join("notes.txt"), "draft note\n").unwrap();
    // Secret file must never leak plaintext diff or be committable
    std::fs::write(wt_root.join(".env"), "SECRET_TOKEN=top_secret_123\n").unwrap();

    let overview = runtime
        .inspect_git_working_tree(InspectGitWorkingTreeInput {
            thread_id: Some(wt_thread.id.clone()),
            workspace_root: None,
        })
        .unwrap();
    assert!(overview.is_git_repo);
    assert_eq!(overview.branch.as_deref(), Some(wt_branch.as_str()));
    assert_eq!(overview.base_branch.as_deref(), Some("main"));
    assert_eq!(overview.files.len(), 4);

    let lib_entry = overview.files.iter().find(|f| f.path == "src/lib.rs").unwrap();
    assert_eq!(lib_entry.status, GitFileStatusKind::Modified);
    assert!(lib_entry.unified_diff.as_deref().unwrap().contains("+    42"));

    let helper_entry = overview
        .files
        .iter()
        .find(|f| f.path == "src/helper.rs")
        .unwrap();
    assert_eq!(helper_entry.status, GitFileStatusKind::Untracked);
    assert!(helper_entry
        .unified_diff
        .as_deref()
        .unwrap()
        .contains("+pub const STEP: i32 = 2;"));

    let env_entry = overview.files.iter().find(|f| f.path == ".env").unwrap();
    assert!(!env_entry
        .unified_diff
        .as_deref()
        .unwrap_or_default()
        .contains("top_secret_123"));

    // Committing `.env` must be blocked by secret protection
    let blocked_secret = runtime.commit_git_changes(GitCommitInput {
        thread_id: Some(wt_thread.id.clone()),
        workspace_root: None,
        paths: vec![".env".into()],
        message: "should fail".into(),
    });
    assert!(blocked_secret.is_err());
    std::fs::remove_file(wt_root.join(".env")).unwrap();

    // Scoped commit of ONLY `src/lib.rs` and `src/helper.rs`, leaving `notes.txt` uncommitted!
    let commit_res = runtime
        .commit_git_changes(GitCommitInput {
            thread_id: Some(wt_thread.id.clone()),
            workspace_root: None,
            paths: vec!["src/lib.rs".into(), "src/helper.rs".into()],
            message: "【SUYI】更新隔离分支计算逻辑与辅助常量".into(),
        })
        .unwrap();
    assert_eq!(commit_res.committed_files, 2);
    assert_eq!(commit_res.overview.ahead_of_base, 1);
    assert_eq!(commit_res.overview.files.len(), 1);
    assert_eq!(commit_res.overview.files[0].path, "notes.txt");

    // Merging while `notes.txt` is uncommitted WITHOUT `commit_message` must refuse safely
    let dirty_merge = runtime.merge_thread_worktree(MergeThreadWorktreeInput {
        thread_id: wt_thread.id.clone(),
        commit_message: None,
    });
    assert!(dirty_merge.is_err());

    // Merging WITH `commit_message` auto-commits `notes.txt`, merges into `main`, cleans worktree, and restores thread to `repo_dir`!
    let merge_res = runtime
        .merge_thread_worktree(MergeThreadWorktreeInput {
            thread_id: wt_thread.id.clone(),
            commit_message: Some("【SUYI】补充草稿说明并合入主分支".into()),
        })
        .unwrap();
    assert_eq!(merge_res.target_branch, "main");
    assert_eq!(merge_res.merged_commits, 2);
    assert!(merge_res.removed_worktree);
    assert!(!wt_root.exists(), "managed worktree directory should be removed after clean merge");
    assert!(merge_res.snapshot.worktree_branch.is_none());
    assert!(merge_res.snapshot.worktree_base_root.is_none());

    // Base repo on `main` now has the merged changes!
    let merged_lib = std::fs::read_to_string(repo_dir.join("src/lib.rs")).unwrap();
    assert!(merged_lib.contains("42"));
    assert!(repo_dir.join("src/helper.rs").is_file());
    assert!(repo_dir.join("notes.txt").is_file());
}

#[tokio::test]
async fn worktree_merge_conflict_preserves_process_until_successful_retry() {
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("conflict-main");
    let wt_parent = tmp.path().join("conflict-worktrees");
    let data_dir = tmp.path().join("conflict-data");
    init_sample_git_repo(&repo_dir);

    let tools = Arc::new(LocalCodingToolProvider::new(Some(repo_dir.clone())));
    let runtime = SuDexRuntime::open_with_config(
        &data_dir.join("history.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(data_dir.join("extensions.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: Some(wt_parent),
        },
        Arc::new(MemorySecretStore::new()),
        tools,
    )
    .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    );
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        read_http_json_body(&mut socket).await;
        reply_start_background(&mut socket).await;
        for _ in 0..2 {
            let (mut socket, _) = listener.accept().await.unwrap();
            read_http_json_body(&mut socket).await;
            write_sse_text_reply(&mut socket, "保留后台服务").await;
        }
    });
    let provider = runtime
        .save_provider(SaveProviderInput {
            id: Some("merge-test".into()),
            name: "Merge fixture".into(),
            endpoint,
            protocol: WireProtocol::OpenAiChatCompletions,
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "test".into(),
                label: "Test".into(),
            }],
            default_model: "test".into(),
            capabilities: None,
        })
        .unwrap();
    let wt_thread = runtime
        .create_thread(CreateThreadInput {
            title: Some("冲突测试".into()),
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
            isolate_worktree: true,
            provider_id: Some(provider.id),
            approval_mode: Some(ApprovalMode::FullAccess),
            ..Default::default()
        })
        .unwrap();
    let wt_root = Path::new(wt_thread.workspace_root.as_deref().unwrap()).to_path_buf();

    // Commit conflicting line on main repo
    std::fs::write(
        repo_dir.join("src/lib.rs"),
        "pub fn compute() -> i32 {\n    100\n}\n",
    )
    .unwrap();
    run_git(&repo_dir, &["add", "src/lib.rs"]);
    run_git(&repo_dir, &["commit", "-m", "main change"]);

    // Commit conflicting line in worktree
    std::fs::write(
        wt_root.join("src/lib.rs"),
        "pub fn compute() -> i32 {\n    999\n}\n",
    )
    .unwrap();
    runtime
        .commit_git_changes(GitCommitInput {
            thread_id: Some(wt_thread.id.clone()),
            workspace_root: None,
            paths: vec!["src/lib.rs".into()],
            message: "worktree conflicting change".into(),
        })
        .unwrap();

    let StartTurnOutcome::Started { turn, .. } = runtime
        .start_turn(StartTurnInput {
            thread_id: wt_thread.id.clone(),
            client_command_id: "keep-background".into(),
            text: "在隔离目录保留后台服务".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected started turn")
    };
    assert_eq!(
        runtime.wait_for_turn(&turn.id).await.unwrap().status,
        TurnStatus::Completed
    );
    server.await.unwrap();
    let scope = WorkspaceScopeInput {
        thread_id: Some(wt_thread.id.clone()),
        workspace_root: None,
    };
    let processes = runtime.list_background_processes(scope.clone()).unwrap();
    assert_eq!(processes.len(), 1);
    assert_eq!(processes[0].status, "running");
    #[cfg(windows)]
    let handle = unsafe {
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
        OpenProcess(PROCESS_SYNCHRONIZE, false, processes[0].pid).unwrap()
    };

    let conflict_err = runtime
        .merge_thread_worktree(MergeThreadWorktreeInput {
            thread_id: wt_thread.id.clone(),
            commit_message: None,
        })
        .unwrap_err();
    assert!(conflict_err.contains("冲突"));
    assert!(wt_root.exists(), "worktree must be preserved on conflict");

    // Verify `main` repo was cleanly aborted with 0 unmerged conflict state
    let main_overview = runtime
        .inspect_git_working_tree(InspectGitWorkingTreeInput {
            thread_id: None,
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
        })
        .unwrap();
    assert!(
        main_overview.files.is_empty(),
        "main repo must remain completely clean after conflict abort"
    );
    assert_eq!(
        runtime.list_background_processes(scope).unwrap()[0].pid,
        processes[0].pid
    );
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{Foundation::WAIT_TIMEOUT, System::Threading::WaitForSingleObject};
        assert_eq!(WaitForSingleObject(handle, 0), WAIT_TIMEOUT);
    }
    run_git(&repo_dir, &["revert", "--no-edit", "HEAD"]);
    let merged = runtime
        .merge_thread_worktree(MergeThreadWorktreeInput {
            thread_id: wt_thread.id,
            commit_message: None,
        })
        .unwrap();
    assert!(merged.removed_worktree);
    assert!(!wt_root.exists());
    let branches = Command::new("git")
        .arg("-C")
        .arg(&repo_dir)
        .args(["branch", "--list", "sudex/*"])
        .output()
        .unwrap();
    assert!(branches.status.success() && branches.stdout.is_empty());
    #[cfg(windows)]
    unsafe {
        use windows::Win32::{
            Foundation::{CloseHandle, WAIT_OBJECT_0},
            System::Threading::WaitForSingleObject,
        };
        let result = WaitForSingleObject(handle, 2000);
        CloseHandle(handle).unwrap();
        assert_eq!(result, WAIT_OBJECT_0);
    }
}

#[tokio::test]
async fn slash_review_dollar_skill_prefix_allowlist_and_bg_process_controls_work_end_to_end() {
    let tmp = tempfile::tempdir().unwrap();
    let repo_dir = tmp.path().join("workflow-repo");
    let data_dir = tmp.path().join("workflow-data");
    init_sample_git_repo(&repo_dir);

    // Create a project Skill `.agents/skills/audit-pro/SKILL.md`
    let skill_dir = repo_dir.join(".agents/skills/audit-pro");
    std::fs::create_dir_all(&skill_dir).unwrap();
    std::fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: audit-pro\ndescription: 深度锁序审计规范\n---\nUNIQUE_DIRECT_SKILL_MARKER_9921：必须核对锁顺序。\n",
    )
    .unwrap();
    run_git(&repo_dir, &["add", "."]);
    run_git(&repo_dir, &["commit", "-m", "add skill"]);

    // Modify `src/lib.rs` so `/review` captures live diff!
    std::fs::write(
        repo_dir.join("src/lib.rs"),
        "pub fn compute() -> i32 {\n    777\n}\n",
    )
    .unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let captured_req1: Arc<std::sync::Mutex<Option<String>>> = Arc::new(std::sync::Mutex::new(None));
    let captured_req1_clone = Arc::clone(&captured_req1);

    let server = tokio::spawn(async move {
        // Request 1: `/review` + `$audit-pro` Round-0 turn
        {
            let (mut s1, _) = listener.accept().await.unwrap();
            let body1 = read_http_json_body(&mut s1).await;
            let dumped1 = serde_json::to_string(&body1).unwrap();
            *captured_req1_clone.lock().unwrap() = Some(dumped1);
            write_sse_text_reply(&mut s1, "已完成 P0-P3 审查：`src/lib.rs:2` 无并发缺陷。").await;
        }

        // /commit reuses the real repository snapshot, but only in its user message.
        let (mut socket, _) = listener.accept().await.unwrap();
        let body = read_http_json_body(&mut socket).await;
        let messages = body["messages"].as_array().unwrap();
        assert!(!messages[0]["content"].as_str().unwrap().contains("/commit"));
        let input = messages.last().unwrap()["content"].as_str().unwrap();
        for expected in ["/commit 仅提交 src", "[内置工作流指令: /commit 受控本地提交]",
                         "src/lib.rs", "+    777", "仅本地提交", "严禁执行 git push"] {
            assert!(input.contains(expected), "missing {expected}: {input}");
        }
        write_sse_text_reply(&mut socket, "已核查本地改动。").await;

        // Spawn background process via `command_bg_start`
        {
            let (mut s2, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut s2).await;
            reply_start_background(&mut s2).await;
        }

        // Request 3: reply after bg start approval
        {
            let (mut s3, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut s3).await;
            write_sse_text_reply(&mut s3, "后台预览服务已启动。").await;
        }
        let (mut s4, _) = listener.accept().await.unwrap();
        let body = read_http_json_body(&mut s4).await;
        let reminder = body["messages"].as_array().unwrap().last().unwrap()["content"].as_str().unwrap();
        assert!(reminder.contains("[收口自动复验]") && reminder.contains("bg-1") && reminder.contains("command_bg_stop"));
        write_sse_text_reply(&mut s4, "按要求保留后台预览服务 bg-1。").await;
    });

    let tools = Arc::new(LocalCodingToolProvider::new(Some(repo_dir.clone())));
    let runtime = SuDexRuntime::open_with_config(
        &data_dir.join("history.sqlite3"),
        SuDexRuntimeConfig {
            shared_providers_path: None,
            extensions_path: Some(data_dir.join("extensions.json")),
            global_skill_roots: Some(Vec::new()),
            worktrees_dir: None,
        },
        Arc::new(MemorySecretStore::new()),
        tools,
    )
    .unwrap();

    // Test Prefix Allowlist CRUD & safety rejection
    let bad_pfx = runtime.add_allowed_command_prefix(UpdateAllowedPrefixInput {
        thread_id: None,
        workspace_root: Some(repo_dir.to_string_lossy().to_string()),
        prefix: "cargo test && calc.exe".into(),
    });
    assert!(bad_pfx.is_err());

    let added = runtime
        .add_allowed_command_prefix(UpdateAllowedPrefixInput {
            thread_id: None,
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
            prefix: "cargo test --workspace".into(),
        })
        .unwrap();
    assert_eq!(added.prefixes, vec!["cargo test".to_string()]);

    let after_rm = runtime
        .remove_allowed_command_prefix(UpdateAllowedPrefixInput {
            thread_id: None,
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
            prefix: "cargo test".into(),
        })
        .unwrap();
    assert!(after_rm.prefixes.is_empty());

    let p = runtime
        .save_provider(SaveProviderInput {
            id: Some("local-b6".into()),
            name: "Local B6".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: format!("http://{addr}/v1/chat/completions"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-test".into(),
                label: "GPT Test".into(),
            }],
            default_model: "gpt-test".into(),
            capabilities: None,
        })
        .unwrap();

    let thread = runtime
        .create_thread(CreateThreadInput {
            workspace_root: Some(repo_dir.to_string_lossy().to_string()),
            provider_id: Some(p.id),
            model_id: Some("gpt-test".into()),
            approval_mode: Some(ApprovalMode::ConfirmWrites),
            ..Default::default()
        })
        .unwrap();

    // Turn 1: `/review` + pinned `$audit-pro`
    let StartTurnOutcome::Started { turn: t1, .. } = runtime
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-review-1".into(),
            text: "/review 重点核查算术返回值".into(),
            pinned_skills: vec!["audit-pro".into()],
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn 1 started");
    };
    let t1_done = runtime.wait_for_turn(&t1.id).await.unwrap();
    assert_eq!(t1_done.status, TurnStatus::Completed, "turn 1 error: {:?}", t1_done.error);
    let dumped1 = captured_req1.lock().unwrap().clone().unwrap_or_default();
    assert!(
        dumped1.contains("UNIQUE_DIRECT_SKILL_MARKER_9921"),
        "$audit-pro SKILL.md should be injected directly on Round 0 without extra tool round; got: {}",
        &dumped1[..dumped1.len().min(600)]
    );
    assert!(
        dumped1.contains("777"),
        "/review should inject live git diff into Round 0 context; got: {}",
        &dumped1[..dumped1.len().min(600)]
    );

    let snap1 = runtime.open_thread(&thread.id).unwrap();
    assert!(snap1.title.contains("代码审查"));
    let user_msg_ctx = snap1
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::UserMessage { context_label, .. } => context_label.clone(),
            _ => None,
        })
        .unwrap_or_default();
    assert!(user_msg_ctx.contains("/review"));
    assert!(user_msg_ctx.contains("$audit-pro"));

    let StartTurnOutcome::Started { turn, .. } = runtime.start_turn(StartTurnInput {
        thread_id: thread.id.clone(),
        client_command_id: "cmd-local-commit".into(),
        text: "/commit 仅提交 src".into(),
        ..Default::default()
    }).unwrap() else { panic!("expected /commit turn") };
    assert_eq!(runtime.wait_for_turn(&turn.id).await.unwrap().status, TurnStatus::Completed);

    // Start managed background process, inspect via `list_background_processes`, then stop via `stop_background_process`
    let mut rx = runtime.subscribe();
    let StartTurnOutcome::Started { turn: t2, .. } = runtime
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "cmd-bg-ui-2".into(),
            text: "启动并保留后台预览进程".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected turn 2 started");
    };

    // Wait for inline approval event and approve once
    let approval_id = loop {
        let ev = rx.recv().await.unwrap();
        if let RuntimeEventPayload::ItemUpserted {
            item: ConversationItem::Approval { approval_id, decision: None, .. },
        } = ev.payload
        {
            break approval_id;
        }
    };
    runtime
        .respond_approval(RespondApprovalInput {
            thread_id: thread.id.clone(),
            approval_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: None,
        })
        .unwrap();
    assert_eq!(runtime.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
    let snapshot = runtime.open_thread(&thread.id).unwrap();
    assert_eq!(snapshot.items.iter().filter(|item| matches!(item, ConversationItem::SystemNotice { text, .. }
        if text.starts_with("[收口自动复验]"))).count(), 1);

    // Wait briefly for `BG_LIVE_SERVER_UP` output to reach ring buffer
    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    let bg_list = runtime
        .list_background_processes(WorkspaceScopeInput {
            thread_id: Some(thread.id.clone()),
            workspace_root: None,
        })
        .unwrap();
    assert_eq!(bg_list.len(), 1);
    assert_eq!(bg_list[0].status, "running");
    assert_eq!(bg_list[0].label.as_deref(), Some("dev-preview"));
    assert!(bg_list[0].recent_output.contains("BG_LIVE_SERVER_UP"));

    let stopped = runtime
        .stop_background_process(StopBackgroundProcessInput {
            thread_id: Some(thread.id.clone()),
            workspace_root: None,
            handle_id: bg_list[0].handle_id.clone(),
        })
        .await
        .unwrap();
    assert_eq!(stopped.status, "stopped");
    server.await.unwrap();
}
