use std::sync::{Arc, Mutex};
use sudex_protocol::{
    CompactThreadInput, ConversationItem, CreateThreadInput, ImageAttachmentInput, ModelOption,
    OperationState, SaveProviderInput, SelectModelInput, StartTurnInput, StartTurnOutcome,
    TurnStatus, WireProtocol, WorkspaceInfo,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::tools::{
    BoxToolFuture, ExecutionPermit, NoopToolProvider, PreparedAction, ToolCallRequest,
    ToolExecutionOutput, ToolProvider, ToolSpec,
};
use sudex_runtime::SuDexRuntime;

async fn read_req_json(sock: &mut tokio::net::TcpStream) -> serde_json::Value {
    let mut raw = Vec::new();
    let mut tmp = [0u8; 4096];
    let mut content_len = 0usize;
    let mut header_end = None;
    loop {
        let n = tokio::io::AsyncReadExt::read(sock, &mut tmp).await.unwrap();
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
    serde_json::from_slice(&raw[header_end.unwrap_or(0)..]).unwrap_or(serde_json::Value::Null)
}

#[tokio::test]
async fn workspace_root_inheritance_and_legacy_sqlite_schema_migration() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("legacy_sudex.sqlite3");

    // Pre-Battle-2 SQLite threads table lacking workspace_root, compaction_summary, compaction_cutoff_seq
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                scope_label TEXT,
                active_provider_id TEXT NOT NULL,
                active_model_id TEXT NOT NULL,
                pending_switch_json TEXT,
                has_local_history INTEGER NOT NULL DEFAULT 0,
                active_segment_id TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );
            INSERT INTO threads (
                id, title, scope_label, active_provider_id, active_model_id,
                pending_switch_json, has_local_history, active_segment_id, updated_at, created_at
            ) VALUES (
                'legacy-th-1', '历史旧会话', '@旧项目', 'openai', 'gpt-5.4',
                NULL, 0, 'seg-old', 2000, 1000
            );",
        )
        .unwrap();
    }

    struct FixedWorkspaceToolProvider(String);
    impl ToolProvider for FixedWorkspaceToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            Vec::new()
        }
        fn workspace_info(&self) -> WorkspaceInfo {
            WorkspaceInfo {
                root_path: Some(self.0.clone()),
                display_name: Some("DemoRepo".into()),
                is_git_repo: true,
                git_branch: Some("main".into()),
                has_sukit_skill: false,
                has_sukit_checker: false,
                recent_workspaces: vec![self.0.clone()],
            }
        }
        fn prepare<'a>(&'a self, _: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            Box::pin(async { Err("unused".into()) })
        }
        fn execute<'a>(
            &'a self,
            _: &'a ToolCallRequest,
            _: ExecutionPermit,
            _: &'a mut tokio::sync::watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            Box::pin(async { Err("unused".into()) })
        }
        fn query<'a>(&'a self, _: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Unknown) })
        }
        fn cancel<'a>(&'a self, _: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    let ws_path = tmp.path().join("DemoRepo").to_string_lossy().to_string();
    let rt = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        Arc::new(FixedWorkspaceToolProvider(ws_path.clone())),
    )
    .expect("migrate legacy SQLite DB cleanly");

    let legacy_snap = rt.open_thread("legacy-th-1").unwrap();
    assert_eq!(legacy_snap.workspace_root, None);
    assert!(legacy_snap.context_usage.is_some());

    // Creating a new thread without explicit workspace_root inherits bound workspace automatically
    let created = rt.create_thread(CreateThreadInput::default()).unwrap();
    assert_eq!(created.workspace_root.as_deref(), Some(ws_path.as_str()));

    // Explicitly passing empty workspace_root creates an unbound general thread
    let general = rt
        .create_thread(CreateThreadInput {
            workspace_root: Some(String::new()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(general.workspace_root, None);
}

#[tokio::test]
async fn context_usage_and_lossless_compaction_with_model_and_local_fallback() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured_bodies: Arc<Mutex<Vec<serde_json::Value>>> = Arc::new(Mutex::new(Vec::new()));
    let cap_clone = Arc::clone(&captured_bodies);

    let server = tokio::spawn(async move {
        let responses = [
            ("第一轮回复：已定位端口冲突", "resp_c1"),
            ("第二轮回复：保留最新一轮尾部上下文", "resp_c2"),
            (
                "目标：定位端口冲突\n已完成：第一轮已核对端口绑定记录",
                "resp_summary",
            ),
            ("第三轮回复：已读取压缩摘要并衔接最新上下文", "resp_c3"),
        ];
        for (text, resp_id) in responses {
            let (mut sock, _) = listener.accept().await.unwrap();
            let body = read_req_json(&mut sock).await;
            cap_clone.lock().unwrap().push(body);
            let sse = format!(
                "data: {}\n\ndata: {}\n\n",
                serde_json::json!({"type": "response.output_text.delta", "delta": text}),
                serde_json::json!({"type": "response.completed", "response": {"id": resp_id}})
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("compact-oai".into()),
            name: "Compact OAI".into(),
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

    // Turn 1 (old content that will be compacted)
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "c-t1".into(),
            text: "UNIQUE_OLD_KEYWORD_ALPHA 请排查 443 端口冲突".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

    // Turn 2 (latest tail turn retained uncompacted)
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "c-t2".into(),
            text: "RECENT_TAIL_BETA 确认最新一轮保留在尾部".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

    // Trigger /compact (uses model summary via loopback server)
    let compact_res = rt
        .compact_thread(CompactThreadInput {
            thread_id: th.id.clone(),
            focus_note: Some("保留端口排查结论".into()),
        })
        .await
        .expect("compact_thread succeeds");
    assert!(compact_res.used_model_summary);
    assert!(compact_res.compacted_count >= 2);
    assert!(compact_res
        .snapshot
        .context_usage
        .as_ref()
        .unwrap()
        .has_compaction_summary);

    // Lossless history invariant: old messages are STILL in snapshot and searchable!
    assert!(compact_res.snapshot.items.iter().any(|it| matches!(
        it,
        ConversationItem::UserMessage { text, .. } if text.contains("UNIQUE_OLD_KEYWORD_ALPHA")
    )));
    let search = rt.search_history("UNIQUE_OLD_KEYWORD_ALPHA").unwrap();
    assert!(!search.hits.is_empty(), "lossless history must remain searchable");

    // Turn 3 after compaction: verifies segment rotated (no previous_response_id), summary injected, Turn 1 omitted, Turn 2 retained!
    let StartTurnOutcome::Started { turn: t3, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "c-t3".into(),
            text: "继续处理下一步".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };
    assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

    let bodies = captured_bodies.lock().unwrap().clone();
    assert_eq!(bodies.len(), 4);
    for key in ["instructions", "tools", "reasoning", "prompt_cache_key"] {
        assert_eq!(bodies[2].get(key), bodies[1].get(key), "{key}");
    }
    // Request 4 (index 3) was Turn 3 post-compaction:
    assert!(
        bodies[3].get("previous_response_id").is_none(),
        "compaction must rotate segment and drop stale previous_response_id"
    );
    let req4_str = bodies[3].to_string();
    assert!(
        req4_str.contains("此前对话摘要"),
        "compaction summary must be injected into leading context: {req4_str}"
    );
    assert!(
        !req4_str.contains("UNIQUE_OLD_KEYWORD_ALPHA"),
        "compacted old turn must NOT be re-sent verbatim: {req4_str}"
    );
    assert!(
        req4_str.contains("RECENT_TAIL_BETA"),
        "retained recent tail turn must still be sent: {req4_str}"
    );

    // Deterministic local fallback when provider is consented public cloud with NO API key
    rt.grant_external_destination("openai").unwrap();
    let _ = rt.select_model(SelectModelInput {
        thread_id: th.id.clone(),
        provider_id: "openai".into(),
        model_id: "gpt-5.4".into(),
        reasoning_effort: None,
        approval_mode: None,
    });
    let fallback_res = rt
        .compact_thread(CompactThreadInput {
            thread_id: th.id.clone(),
            focus_note: None,
        })
        .await
        .expect("local fallback compaction must not error");
    assert!(!fallback_res.used_model_summary);
    assert!(fallback_res.compacted_count >= 2);
    assert!(fallback_res.note.contains("本地结构化摘要"));

    server.await.unwrap();
}

#[tokio::test]
async fn multimodal_image_turn_zero_base64_in_sqlite_and_reopen_hydration() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("mm_sudex.sqlite3");

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let captured_body: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));
    let cap_clone = Arc::clone(&captured_body);

    let server = tokio::spawn(async move {
        let (mut sock, _) = listener.accept().await.unwrap();
        let body = read_req_json(&mut sock).await;
        *cap_clone.lock().unwrap() = Some(body);
        let sse = concat!(
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"已看到上传的截图\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_mm_1\"}}\n\n"
        );
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
        );
        tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
            .await
            .unwrap();
    });

    let sample_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    let thread_id = {
        let rt = SuDexRuntime::open(
            &db_path,
            Arc::new(MemorySecretStore::new()),
            Arc::new(NoopToolProvider),
        )
        .unwrap();
        let prov = rt
            .save_provider(SaveProviderInput {
                id: Some("mm-oai".into()),
                name: "MM OAI".into(),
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

        // 1) Spoofed MIME/magic bytes MUST be rejected
        let spoof_err = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "mm-bad-magic".into(),
                text: "坏图片".into(),
                attachments: vec![ImageAttachmentInput {
                    name: "fake.png".into(),
                    mime_type: "image/png".into(),
                    base64_data: base64::Engine::encode(
                        &base64::engine::general_purpose::STANDARD,
                        b"NOT_A_PNG_PAYLOAD",
                    ),
                }],
                ..Default::default()
            })
            .unwrap_err();
        assert!(spoof_err.contains("魔数") || spoof_err.contains("匹配"));

        // 2) > 4 attachments MUST be rejected
        let too_many_err = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "mm-too-many".into(),
                text: "太多图片".into(),
                attachments: (0..5)
                    .map(|i| ImageAttachmentInput {
                        name: format!("img-{i}.png"),
                        mime_type: "image/png".into(),
                        base64_data: sample_png_b64.into(),
                    })
                    .collect(),
                ..Default::default()
            })
            .unwrap_err();
        assert!(too_many_err.contains("4"));

        // 3) Valid PNG succeeds
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "mm-ok".into(),
                text: "请分析这张界面截图".into(),
                attachments: vec![ImageAttachmentInput {
                    name: "ui-shot.png".into(),
                    mime_type: "image/png".into(),
                    base64_data: sample_png_b64.into(),
                }],
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        assert_eq!(rt.wait_for_turn(&turn.id).await.unwrap().status, TurnStatus::Completed);
        th.id
    };

    server.await.unwrap();

    // Verify outgoing request carried OpenAI Responses input_image data URL
    let req_body = captured_body.lock().unwrap().clone().expect("captured body");
    let req_str = req_body.to_string();
    assert!(req_str.contains("\"type\":\"input_image\""));
    assert!(req_str.contains(&format!("data:image/png;base64,{sample_png_b64}")));

    // Verify ZERO base64 persisted in SQLite items.payload_json or history_fts!
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let payloads: Vec<String> = conn
            .prepare("SELECT payload_json FROM items")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        for pj in &payloads {
            assert!(
                !pj.contains(sample_png_b64),
                "SQLite items.payload_json must NEVER store base64 image data"
            );
        }
        let fts_bodies: Vec<String> = conn
            .prepare("SELECT body FROM history_fts")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        for body in &fts_bodies {
            assert!(
                !body.contains(sample_png_b64),
                "SQLite history_fts must NEVER index base64 image data"
            );
        }
    }

    // Reopen fresh runtime from disk and verify preview_data_url is hydrated from attachments/<sha256>.png
    let rt2 = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        Arc::new(NoopToolProvider),
    )
    .unwrap();
    let reopened = rt2.open_thread(&thread_id).unwrap();
    let att_meta = reopened
        .items
        .iter()
        .find_map(|it| match it {
            ConversationItem::UserMessage { attachments, .. } if !attachments.is_empty() => {
                Some(attachments[0].clone())
            }
            _ => None,
        })
        .expect("reopened thread must contain attachment meta");
    assert_eq!(att_meta.name, "ui-shot.png");
    assert_eq!(
        att_meta.preview_data_url.as_deref(),
        Some(format!("data:image/png;base64,{sample_png_b64}").as_str())
    );
}

#[cfg(windows)]
#[test]
fn shared_providers_transient_lock_skips_quarantine_while_corrupt_json_quarantines() {
    use std::os::windows::fs::OpenOptionsExt;

    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("sp_sudex.sqlite3");
    let shared_path = tmp.path().join("providers-v1.json");

    // Bootstrap valid shared providers-v1.json
    let rt = SuDexRuntime::open_with_shared_providers(
        &db_path,
        Some(&shared_path),
        Arc::new(MemorySecretStore::new()),
        Arc::new(NoopToolProvider),
    )
    .unwrap();
    assert!(shared_path.exists());
    let original_json = std::fs::read_to_string(&shared_path).unwrap();

    // Hold an exclusive lock on providers-v1.json so reading hits ERROR_SHARING_VIOLATION
    {
        let _exclusive_lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&shared_path)
            .expect("acquire exclusive file lock");

        // list_providers triggers sync_shared_providers_from_disk -> TransientIoOrLock must NOT quarantine!
        let list = rt.list_providers().unwrap();
        assert!(!list.is_empty());

        let corrupt_files: Vec<_> = std::fs::read_dir(tmp.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".corrupt."))
            .collect();
        assert!(
            corrupt_files.is_empty(),
            "transient sharing lock MUST NOT quarantine valid providers-v1.json: {corrupt_files:?}"
        );
    }
    assert_eq!(std::fs::read_to_string(&shared_path).unwrap(), original_json);

    // Now write genuinely corrupt JSON -> MUST trigger quarantine_corrupt_file and clean rewrite
    std::fs::write(&shared_path, "{not valid json!!!").unwrap();
    let _ = rt.list_providers().unwrap();

    let corrupt_files: Vec<_> = std::fs::read_dir(tmp.path())
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_name().to_string_lossy().contains(".corrupt."))
        .collect();
    assert_eq!(
        corrupt_files.len(),
        1,
        "corrupt JSON must be quarantined exactly once"
    );
    assert!(
        !shared_path.exists(),
        "corrupt file must be moved aside without blocking runtime"
    );
    // Subsequent save recovers clean valid JSON on disk
    let _ = rt
        .save_provider(SaveProviderInput {
            id: Some("recovered-after-corrupt".into()),
            name: "恢复节点".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "http://127.0.0.1:11434/v1".into(),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "qwen2.5".into(),
                label: "Qwen 2.5".into(),
            }],
            default_model: "qwen2.5".into(),
            capabilities: None,
        })
        .unwrap();
    let recovered = std::fs::read_to_string(&shared_path).unwrap();
    assert!(serde_json::from_str::<serde_json::Value>(&recovered).is_ok());
}

#[tokio::test]
async fn compact_thread_blocks_outbound_request_when_local_history_lacks_external_consent() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        for (text, id) in [
            ("本地模型第一轮回答：包含内部源码细节", "resp_loc_1"),
            ("本地模型第二轮回答：确认继续", "resp_loc_2"),
        ] {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_req_json(&mut sock).await;
            let sse = format!(
                "data: {}\n\ndata: {}\n\n",
                serde_json::json!({"type": "response.output_text.delta", "delta": text}),
                serde_json::json!({"type": "response.completed", "response": {"id": id}})
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let local_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("local-p0".into()),
            name: "Local P0".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "local-coder".into(),
                label: "Local Coder".into(),
            }],
            default_model: "local-coder".into(),
            capabilities: None,
        })
        .unwrap();
    assert!(local_prov.is_local_loopback);

    // Public HTTPS provider WITH an API key, but external_consent_granted == false!
    let public_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("unconsented-cloud".into()),
            name: "Unconsented Cloud".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://unconsented-test.invalid/v1".into(),
            api_key: Some("sk-has-key-but-no-consent".into()),
            clear_api_key: false,
            models: vec![ModelOption {
                id: "gpt-5.4".into(),
                label: "GPT-5.4".into(),
            }],
            default_model: "gpt-5.4".into(),
            capabilities: None,
        })
        .unwrap();
    assert!(!public_prov.is_local_loopback);
    assert!(public_prov.has_api_key);
    assert!(!public_prov.external_consent_granted);

    let th = rt
        .create_thread(CreateThreadInput {
            provider_id: Some(local_prov.id.clone()),
            model_id: Some("local-coder".into()),
            ..Default::default()
        })
        .unwrap();

    for (cmd_id, txt) in [
        ("p0-t1", "本地私密提问一：核对内部密钥轮转方案"),
        ("p0-t2", "本地私密提问二：保留最新一轮尾部"),
    ] {
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: cmd_id.into(),
                text: txt.into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        assert_eq!(rt.wait_for_turn(&turn.id).await.unwrap().status, TurnStatus::Completed);
    }

    // Switch thread to unconsented public provider while has_local_history == true
    let switched = rt
        .select_model(SelectModelInput {
            thread_id: th.id.clone(),
            provider_id: public_prov.id.clone(),
            model_id: "gpt-5.4".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();
    assert!(switched.snapshot.has_local_history);

    // P0 redline: compact_thread MUST NOT perform ANY outbound request and MUST report consent-blocked local fallback
    let started = std::time::Instant::now();
    let res = rt
        .compact_thread(CompactThreadInput {
            thread_id: th.id.clone(),
            focus_note: None,
        })
        .await
        .expect("compact_thread must degrade locally without error");
    assert!(!res.used_model_summary);
    assert!(res.compacted_count >= 2);
    assert!(
        res.note
            .contains("因会话包含本地模型历史且目标公网服务商尚未获外发授权，已仅在本地生成结构化摘要"),
        "expected explicit consent-blocked note, got: {}",
        res.note
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(2),
        "must short-circuit locally without network attempt"
    );

    server.await.unwrap();
}

#[tokio::test]
async fn compact_thread_busy_guard_blocks_concurrent_mutations_until_release() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (in_compact_tx, in_compact_rx) = tokio::sync::oneshot::channel::<()>();
    let (release_tx, release_rx) = tokio::sync::oneshot::channel::<()>();

    let server = tokio::spawn(async move {
        // Turn 1 & Turn 2
        for (text, id) in [("第一轮结果", "r1"), ("第二轮结果", "r2")] {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_req_json(&mut sock).await;
            let sse = format!(
                "data: {}\n\ndata: {}\n\n",
                serde_json::json!({"type": "response.output_text.delta", "delta": text}),
                serde_json::json!({"type": "response.completed", "response": {"id": id}})
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
        // Compaction summary request: hold open until test verifies all concurrent mutations are rejected!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_req_json(&mut sock).await;
            let _ = in_compact_tx.send(());
            let _ = release_rx.await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"并发安全摘要\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r_sum\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
        // Post-compaction Turn 3
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_req_json(&mut sock).await;
            let sse = concat!(
                "data: {\"type\":\"response.output_text.delta\",\"delta\":\"释放后正常发送\"}\n\n",
                "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"r3\"}}\n\n"
            );
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{sse}"
            );
            tokio::io::AsyncWriteExt::write_all(&mut sock, resp.as_bytes())
                .await
                .unwrap();
        }
    });

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("busy-oai".into()),
            name: "Busy OAI".into(),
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

    for (cmd_id, txt) in [("b-1", "第一轮"), ("b-2", "第二轮")] {
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: cmd_id.into(),
                text: txt.into(),
                ..Default::default()
            })
            .unwrap()
        else {
            panic!("expected Started");
        };
        assert_eq!(rt.wait_for_turn(&turn.id).await.unwrap().status, TurnStatus::Completed);
    }

    let rt_bg = Arc::clone(&rt);
    let tid_bg = th.id.clone();
    let compact_task = tokio::spawn(async move {
        rt_bg
            .compact_thread(CompactThreadInput {
                thread_id: tid_bg,
                focus_note: None,
            })
            .await
    });

    // Wait until compact_thread is actively awaiting HTTP response (inside busy_threads guard)
    in_compact_rx.await.unwrap();

    // Every conflicting mutation on the same thread MUST be cleanly rejected while compacting!
    assert!(rt
        .compact_thread(CompactThreadInput {
            thread_id: th.id.clone(),
            focus_note: None,
        })
        .await
        .is_err());
    assert!(rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "b-during-compact".into(),
            text: "并发冲突消息".into(),
            ..Default::default()
        })
        .is_err());
    assert!(rt
        .select_model(SelectModelInput {
            thread_id: th.id.clone(),
            provider_id: "openai".into(),
            model_id: "gpt-5.4".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .is_err());
    assert!(rt.delete_thread(&th.id).is_err());
    assert!(rt
        .set_workspace(sudex_protocol::SetWorkspaceInput { root_path: None })
        .is_err());

    // Release compaction -> RAII guard drops -> subsequent start_turn succeeds cleanly
    let _ = release_tx.send(());
    let compact_res = compact_task.await.unwrap().expect("compact succeeds");
    assert!(compact_res.used_model_summary);

    let StartTurnOutcome::Started { turn: t3, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "b-after-compact".into(),
            text: "压缩释放后继续".into(),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started after busy guard release");
    };
    assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

    server.await.unwrap();
}

#[test]
fn workspace_path_normalization_unifies_verbatim_slashes_case_and_preserves_drive_root() {
    use sudex_runtime::history::{normalize_workspace_path_display, normalize_workspace_path_key};

    assert_eq!(normalize_workspace_path_display(r"\\?\D:\Repo\"), r"D:\Repo");
    assert_eq!(normalize_workspace_path_display("D:/Repo/"), r"D:\Repo");
    assert_eq!(normalize_workspace_path_display(r"D:\Repo\\"), r"D:\Repo");
    assert_eq!(normalize_workspace_path_display(r"\\?\D:\"), r"D:\");
    assert_eq!(normalize_workspace_path_display("D:/"), r"D:\");
    assert_eq!(
        normalize_workspace_path_display(r"\\?\UNC\filesrv\share\proj\"),
        r"\\filesrv\share\proj"
    );
    assert_eq!(
        normalize_workspace_path_display("//filesrv/share//proj/"),
        r"\\filesrv\share\proj"
    );

    let k1 = normalize_workspace_path_key(r"\\?\D:\Repo\");
    let k2 = normalize_workspace_path_key("D:/Repo/");
    let k3 = normalize_workspace_path_key(r"d:\repo");
    assert_eq!(k1, r"d:\repo");
    assert_eq!(k1, k2);
    assert_eq!(k2, k3);

    let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
    let th = rt
        .create_thread(CreateThreadInput {
            workspace_root: Some(r"\\?\D:\Repo\".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(th.workspace_root.as_deref(), Some(r"D:\Repo"));
}

#[test]
fn stale_undo_token_is_stripped_from_snapshot_and_missing_images_emit_placeholders() {
    let tmp = tempfile::tempdir().unwrap();
    let db_path = tmp.path().join("stale_undo.sqlite3");

    // Seed a thread with an Action carrying an undo_token in SQLite
    let (tid, act_id) = {
        let rt = SuDexRuntime::open(
            &db_path,
            Arc::new(MemorySecretStore::new()),
            Arc::new(NoopToolProvider),
        )
        .unwrap();
        let th = rt.create_thread(CreateThreadInput::default()).unwrap();
        drop(rt);

        let conn = rusqlite::Connection::open(&db_path).unwrap();
        let act_id = "act-stale-1".to_string();
        let act = ConversationItem::Action {
            id: act_id.clone(),
            turn_id: "turn-1".into(),
            assistant_item_id: None,
            tool_call_id: "call-1".into(),
            tool_name: Some("file_edit".into()),
            arguments_json: None,
            verb: "修改文件".into(),
            target_label: "src/app.ts".into(),
            detail: None,
            output_text: None,
            diff_preview: None,
            exit_code: Some(0),
            state: sudex_protocol::ActionState::Succeeded,
            operation_id: None,
            artifact_ref: None,
            undo_token: Some("undo-token-from-previous-process".into()),
            undone: false,
            created_at: 1000,
        };
        let payload = serde_json::to_string(&act).unwrap();
        conn.execute(
            "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
             VALUES (?1, ?2, 'turn-1', 1, 'action', ?3, '', 0, 0, 1000)",
            rusqlite::params![act_id, th.id, payload],
        )
        .unwrap();
        (th.id, act_id)
    };

    // Reopen runtime: NoopToolProvider::has_undo_token returns false -> snapshot strips undo_token!
    let rt2 = SuDexRuntime::open(
        &db_path,
        Arc::new(MemorySecretStore::new()),
        Arc::new(NoopToolProvider),
    )
    .unwrap();
    let snap = rt2.open_thread(&tid).unwrap();
    let found = snap.items.iter().find(|it| it.id() == act_id).unwrap();
    match found {
        ConversationItem::Action { undo_token, .. } => {
            assert!(
                undo_token.is_none(),
                "stale undo_token must be stripped from returned snapshot"
            );
        }
        _ => panic!("expected Action"),
    }

    // Raw SQLite payload remains unmutated
    let conn = rusqlite::Connection::open(&db_path).unwrap();
    let raw_payload: String = conn
        .query_row(
            "SELECT payload_json FROM items WHERE id = ?1",
            rusqlite::params![act_id],
            |r| r.get(0),
        )
        .unwrap();
    assert!(raw_payload.contains("undo-token-from-previous-process"));

    // Verify P2-4: pure-image UserMessage produces readable placeholder when loader is None or returns None
    let img_only_msg = ConversationItem::UserMessage {
        id: "u-img".into(),
        turn_id: "t-img".into(),
        text: String::new(),
        context_label: None,
        referenced_files: Vec::new(),
        attachments: vec![sudex_protocol::ImageAttachmentMeta {
            id: "a".repeat(64) + ".png",
            name: "ui-bug.png".into(),
            mime_type: "image/png".into(),
            byte_len: 128,
            preview_data_url: None,
        }],
        text_attachments: Vec::new(),
        created_at: 2000,
    };
    let dummy_provider = sudex_protocol::ProviderProfile {
        id: "oai".into(),
        name: "OAI".into(),
        protocol: WireProtocol::OpenAiResponses,
        endpoint: "https://api.openai.com/v1".into(),
        has_api_key: true,
        is_local_loopback: false,
        models: vec![ModelOption {
            id: "gpt-5.4".into(),
            label: "GPT-5.4".into(),
        }],
        default_model: "gpt-5.4".into(),
        external_consent_granted: true,
        verified_at: None,
        capabilities: sudex_protocol::ModelCapabilities::default(),
    };

    let compiled_no_loader = sudex_runtime::context::compile_provider_request_full(
        &dummy_provider,
        "gpt-5.4",
        "seg-1",
        &[],
        std::slice::from_ref(&img_only_msg),
        &[],
        &[],
        None,
        None,
        None,
        sudex_protocol::ReasoningEffort::Auto,
        None,
        None,
    );
    assert!(compiled_no_loader.body.to_string().contains("[附图片: ui-bug.png]"));

    let missing_loader = |_id: &str| -> Option<(String, String)> { None };
    let compiled_missing_disk = sudex_runtime::context::compile_provider_request_full(
        &dummy_provider,
        "gpt-5.4",
        "seg-1",
        &[],
        std::slice::from_ref(&img_only_msg),
        &[],
        &[],
        None,
        None,
        None,
        sudex_protocol::ReasoningEffort::Auto,
        None,
        Some(&missing_loader),
    );
    assert!(compiled_missing_disk
        .body
        .to_string()
        .contains("[图片附件已缺失: ui-bug.png]"));
}
