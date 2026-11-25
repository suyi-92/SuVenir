use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use sudex_local_tools::process::CREATE_NO_WINDOW_FLAG;
use sudex_local_tools::LocalCodingToolProvider;
use sudex_protocol::{
    ActionState, ApprovalChoice, ConversationItem, CreateThreadInput, ModelOption,
    RespondApprovalInput, RuntimeEventPayload, SaveProviderInput, SelectModelInput,
    SetWorkspaceInput, StartTurnInput, StartTurnOutcome, TurnStatus, WireProtocol,
};
use sudex_runtime::credentials::MemorySecretStore;
use sudex_runtime::tools::ToolProvider;
use sudex_runtime::SuDexRuntime;
use tempfile::TempDir;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

fn suvenir_root() -> PathBuf {
    // CARGO_MANIFEST_DIR is D:\SuMeshing\SuVenir\SuDex\crates\local-tools
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("locate SuVenir root")
        .to_path_buf()
}

fn copy_dir_bounded(src: &Path, dst: &Path) {
    std::fs::create_dir_all(dst).expect("create target dir");
    for entry in std::fs::read_dir(src).expect("read source dir") {
        let entry = entry.expect("dir entry");
        let ft = entry.file_type().expect("file type");
        if ft.is_symlink() {
            continue;
        }
        let target = dst.join(entry.file_name());
        if ft.is_dir() {
            copy_dir_bounded(&entry.path(), &target);
        } else if ft.is_file() {
            std::fs::copy(entry.path(), target).expect("copy file");
        }
    }
}

fn create_ntfs_junction(link: &Path, target: &Path) {
    let link_win = link.to_string_lossy().replace('/', "\\");
    let target_win = target.to_string_lossy().replace('/', "\\");
    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/C", "mklink", "/J", &link_win, &target_win]);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
    let out = cmd.output().expect("run mklink /J");
    assert!(
        out.status.success(),
        "mklink /J failed ({link_win} -> {target_win}): {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

struct IsolatedWorkspace {
    junctions: Vec<PathBuf>,
    tmp: TempDir,
}

impl IsolatedWorkspace {
    fn path(&self) -> &Path {
        self.tmp.path()
    }
}

impl Drop for IsolatedWorkspace {
    fn drop(&mut self) {
        // Explicitly detach NTFS directory junctions via RemoveDirectoryW before TempDir cleanup
        for j in self.junctions.drain(..) {
            let _ = std::fs::remove_dir(&j);
        }
    }
}

fn build_isolated_suterm_bootstrap_workspace() -> IsolatedWorkspace {
    let tmp = tempfile::tempdir().expect("create TempDir");
    let ws = tmp.path();
    let repo_root = suvenir_root();
    let mut junctions = Vec::new();

    // 1. Copy SuKit skill & real check-ui.mjs scripts into TempDir/SuKit
    let sukit_src = repo_root.join("SuKit");
    let sukit_dst = ws.join("SuKit");
    std::fs::create_dir_all(sukit_dst.join("skills/sukit-ui")).unwrap();
    std::fs::create_dir_all(sukit_dst.join("scripts")).unwrap();
    std::fs::create_dir_all(sukit_dst.join("node_modules")).unwrap();
    std::fs::write(
        sukit_dst.join("package.json"),
        "{\n  \"name\": \"sukit-isolated-checker\",\n  \"private\": true,\n  \"type\": \"module\"\n}\n",
    )
    .unwrap();
    std::fs::copy(
        sukit_src.join("skills/sukit-ui/SKILL.md"),
        sukit_dst.join("skills/sukit-ui/SKILL.md"),
    )
    .unwrap();
    for script_name in ["check-ui.mjs", "ui-ownership.mjs", "lib.mjs"] {
        std::fs::copy(
            sukit_src.join("scripts").join(script_name),
            sukit_dst.join("scripts").join(script_name),
        )
        .unwrap();
    }

    // Mount read-only junction solely for `typescript` so check-ui.mjs resolves `import ts from 'typescript'`
    let ts_pkg_src = repo_root.join("SuDex/node_modules/typescript");
    let ts_pkg_link = sukit_dst.join("node_modules/typescript");
    create_ntfs_junction(&ts_pkg_link, &ts_pkg_src);
    junctions.push(ts_pkg_link);

    // 2. Construct isolated SuTerm consumer slice with real verified @sukit/core@0.4.30 package
    let suterm_src = repo_root.join("SuTerm");
    let suterm_dst = ws.join("SuTerm");
    std::fs::create_dir_all(suterm_dst.join("vendor")).unwrap();
    std::fs::create_dir_all(suterm_dst.join("node_modules/@sukit")).unwrap();
    std::fs::create_dir_all(suterm_dst.join("src")).unwrap();
    std::fs::create_dir_all(suterm_dst.join("src-tauri/target/stable")).unwrap();

    for meta_file in ["ui-system.json", "package.json", "package-lock.json"] {
        std::fs::copy(suterm_src.join(meta_file), suterm_dst.join(meta_file)).unwrap();
    }
    for vendor_file in ["sukit-core-0.4.30.tgz", "sukit-core-0.4.30.tgz.json"] {
        std::fs::copy(
            suterm_src.join("vendor").join(vendor_file),
            suterm_dst.join("vendor").join(vendor_file),
        )
        .unwrap();
    }
    // Copy only @sukit/core (~35 tiny dist/docs files) as real regular files so installedVerified === true
    copy_dir_bounded(
        &suterm_src.join("node_modules/@sukit/core"),
        &suterm_dst.join("node_modules/@sukit/core"),
    );

    // Seed SuTerm component slice under development
    std::fs::write(
        suterm_dst.join("src/SessionLatencyHint.tsx"),
        concat!(
            "import React from 'react';\r\n",
            "import { Text } from '@sukit/core';\r\n",
            "\r\n",
            "export interface SessionLatencyHintProps {\r\n",
            "  latencyMs: number;\r\n",
            "  onRefresh: () => void;\r\n",
            "}\r\n",
            "\r\n",
            "export function SessionLatencyHint({ latencyMs }: SessionLatencyHintProps) {\r\n",
            "  return <Text size=\"small\">SSH 延迟: {latencyMs} ms</Text>;\r\n",
            "}\r\n",
        ),
    )
    .unwrap();

    std::fs::write(
        suterm_dst.join("src/App.tsx"),
        concat!(
            "import React from 'react';\r\n",
            "import { ThemeProvider } from '@sukit/core';\r\n",
            "import { SessionLatencyHint } from './SessionLatencyHint';\r\n",
            "\r\n",
            "export function App() {\r\n",
            "  return (\r\n",
            "    <ThemeProvider>\r\n",
            "      <SessionLatencyHint latencyMs={24} onRefresh={() => {}} />\r\n",
            "    </ThemeProvider>\r\n",
            "  );\r\n",
            "}\r\n",
        ),
    )
    .unwrap();

    // Seed simulated sealed stable binary inside TempDir (real SuTerm stable is never touched!)
    std::fs::write(
        suterm_dst.join("src-tauri/target/stable/suterm.exe"),
        b"SEALED-STABLE-SUTERM-DO-NOT-TOUCH",
    )
    .unwrap();

    IsolatedWorkspace { junctions, tmp }
}

async fn read_http_json_body(stream: &mut TcpStream) -> Value {
    let mut buf = Vec::with_capacity(8192);
    let mut header_end = None;
    let mut chunk = [0u8; 4096];

    loop {
        let n = stream.read(&mut chunk).await.expect("read socket");
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if header_end.is_none() {
            header_end = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| p + 4);
        }
        if let Some(hend) = header_end {
            let headers = String::from_utf8_lossy(&buf[..hend]);
            let content_len = headers
                .lines()
                .find_map(|line| {
                    let (k, v) = line.split_once(':')?;
                    if k.trim().eq_ignore_ascii_case("content-length") {
                        v.trim().parse::<usize>().ok()
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            if buf.len() >= hend + content_len {
                let body_slice = &buf[hend..hend + content_len];
                return serde_json::from_slice(body_slice).expect("parse request JSON");
            }
        }
    }
    panic!("incomplete HTTP request");
}

async fn write_sse_response(stream: &mut TcpStream, sse_body: &str) {
    stream
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        )
        .await
        .unwrap();
    stream.write_all(sse_body.as_bytes()).await.unwrap();
    stream.flush().await.unwrap();
}

fn anthropic_tool_sse(
    msg_id: &str,
    thinking_pair: Option<(&str, &str)>,
    text: &str,
    tool_calls: &[(&str, &str, Value)],
) -> String {
    let mut out = format!(
        "event: message_start\ndata: {}\n\n",
        json!({"type": "message_start", "message": {"id": msg_id}})
    );
    let mut block_idx = 0usize;

    if let Some((thinking, sig)) = thinking_pair {
        out.push_str(&format!(
            "event: content_block_start\ndata: {}\n\n",
            json!({"type": "content_block_start", "index": block_idx, "content_block": {"type": "thinking", "thinking": "", "signature": ""}})
        ));
        out.push_str(&format!(
            "event: content_block_delta\ndata: {}\n\n",
            json!({"type": "content_block_delta", "index": block_idx, "delta": {"type": "thinking_delta", "thinking": thinking}})
        ));
        out.push_str(&format!(
            "event: content_block_delta\ndata: {}\n\n",
            json!({"type": "content_block_delta", "index": block_idx, "delta": {"type": "signature_delta", "signature": sig}})
        ));
        out.push_str(&format!(
            "event: content_block_stop\ndata: {}\n\n",
            json!({"type": "content_block_stop", "index": block_idx})
        ));
        block_idx += 1;
    }

    if !text.is_empty() {
        out.push_str(&format!(
            "event: content_block_start\ndata: {}\n\n",
            json!({"type": "content_block_start", "index": block_idx, "content_block": {"type": "text", "text": ""}})
        ));
        out.push_str(&format!(
            "event: content_block_delta\ndata: {}\n\n",
            json!({"type": "content_block_delta", "index": block_idx, "delta": {"type": "text_delta", "text": text}})
        ));
        out.push_str(&format!(
            "event: content_block_stop\ndata: {}\n\n",
            json!({"type": "content_block_stop", "index": block_idx})
        ));
        block_idx += 1;
    }

    for (call_id, name, args) in tool_calls {
        let args_str = serde_json::to_string(args).unwrap();
        out.push_str(&format!(
            "event: content_block_start\ndata: {}\n\n",
            json!({"type": "content_block_start", "index": block_idx, "content_block": {"type": "tool_use", "id": call_id, "name": name, "input": {}}})
        ));
        out.push_str(&format!(
            "event: content_block_delta\ndata: {}\n\n",
            json!({"type": "content_block_delta", "index": block_idx, "delta": {"type": "input_json_delta", "partial_json": args_str}})
        ));
        out.push_str(&format!(
            "event: content_block_stop\ndata: {}\n\n",
            json!({"type": "content_block_stop", "index": block_idx})
        ));
        block_idx += 1;
    }

    let stop_reason = if tool_calls.is_empty() {
        "end_turn"
    } else {
        "tool_use"
    };
    out.push_str(&format!(
        "event: message_delta\ndata: {}\n\n",
        json!({"type": "message_delta", "delta": {"stop_reason": stop_reason}})
    ));
    out.push_str("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
    out
}

fn extract_sha256_from_text(text: &str) -> Option<String> {
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("sha256: ") {
            let trimmed = rest.trim();
            if trimmed.len() == 64 {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn find_latest_anthropic_tool_result(req_body: &Value, tool_use_id: &str) -> String {
    let msgs = req_body["messages"].as_array().expect("anthropic messages");
    for msg in msgs.iter().rev() {
        if msg["role"] == "user" {
            if let Some(arr) = msg["content"].as_array() {
                for block in arr {
                    if block["type"] == "tool_result" && block["tool_use_id"] == tool_use_id {
                        return block["content"].as_str().unwrap_or("").to_string();
                    }
                }
            }
        }
    }
    panic!("tool_result for {tool_use_id} not found in request: {req_body}");
}

#[tokio::test]
async fn test_sudex_bootstraps_suterm_component_with_sukit_gate_self_healing_and_protocol_switch() {
    let ws_tmp = build_isolated_suterm_bootstrap_workspace();
    let ws_path = ws_tmp.path().to_path_buf();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let recorded_requests = Arc::new(Mutex::new(Vec::<Value>::new()));
    let recorded_clone = Arc::clone(&recorded_requests);

    let server = tokio::spawn(async move {
        // --- TURN 1 (Anthropic Claude multi-step coding + SuKit gate self-healing) ---
        // Round 1: Model calls `sukit_context` + `workspace_search` in parallel
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            recorded_clone.lock().unwrap().push(req);
            let sse = anthropic_tool_sse(
                "msg_r1",
                Some(("先查阅 SuKit 组件规范并搜索目标组件。", "sig_claude_step1")),
                "我先查阅 SuKit 规范并定位 SessionLatencyHint 组件。",
                &[
                    (
                        "toolu_ctx_1",
                        "sukit_context",
                        json!({ "topic": "components", "component_filter": "Button,Badge" }),
                    ),
                    (
                        "toolu_search_1",
                        "workspace_search",
                        json!({ "query": "SessionLatencyHint", "path": "SuTerm/src" }),
                    ),
                ],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 2: Verify parallel tool_use + tool_result grouping & signed thinking preservation, then call `file_read`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let ctx_res = find_latest_anthropic_tool_result(&req, "toolu_ctx_1");
            assert!(ctx_res.contains("@sukit/core@0.4.30"));
            assert!(ctx_res.contains("Button"));
            let search_res = find_latest_anthropic_tool_result(&req, "toolu_search_1");
            assert!(search_res.contains("SuTerm/src/SessionLatencyHint.tsx"));

            // Verify Anthropic strict grouping: 1 assistant message with thinking + text + 2 tool_use, followed by 1 user message with 2 tool_result
            let msgs = req["messages"].as_array().unwrap();
            assert_eq!(msgs[1]["role"], "assistant");
            assert_eq!(msgs[1]["content"][0]["type"], "thinking");
            assert_eq!(msgs[1]["content"][0]["signature"], "sig_claude_step1");
            assert_eq!(msgs[1]["content"][2]["type"], "tool_use");
            assert_eq!(msgs[1]["content"][3]["type"], "tool_use");
            assert_eq!(msgs[2]["role"], "user");
            assert_eq!(msgs[2]["content"].as_array().unwrap().len(), 2);

            recorded_clone.lock().unwrap().push(req);
            let sse = anthropic_tool_sse(
                "msg_r2",
                None,
                "",
                &[(
                    "toolu_read_1",
                    "file_read",
                    json!({ "path": "SuTerm/src/SessionLatencyHint.tsx" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 3: Extract sha256 v0 -> intentionally write raw `<button className="raw-btn">` to trigger gate failure
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let read_out = find_latest_anthropic_tool_result(&req, "toolu_read_1");
            let sha_v0 = extract_sha256_from_text(&read_out).expect("extract sha256 v0");
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r3",
                None,
                "",
                &[(
                    "toolu_edit_bad",
                    "file_edit",
                    json!({
                        "path": "SuTerm/src/SessionLatencyHint.tsx",
                        "expected_sha256": sha_v0,
                        "edits": [{
                            "old_text": "export function SessionLatencyHint({ latencyMs }: SessionLatencyHintProps) {\n  return <Text size=\"small\">SSH 延迟: {latencyMs} ms</Text>;\n}",
                            "new_text": "export function SessionLatencyHint({ latencyMs, onRefresh }: SessionLatencyHintProps) {\n  return (\n    <div>\n      <Text size=\"small\">SSH 延迟: {latencyMs} ms</Text>\n      <button className=\"raw-btn\" onClick={onRefresh}>刷新延迟</button>\n    </div>\n  );\n}"
                        }]
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 4: After user ApproveOnce, run `sukit_check` -> real check-ui.mjs catches `raw-button`!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let edit_res_str = find_latest_anthropic_tool_result(&req, "toolu_edit_bad");
            let edit_json: Value = serde_json::from_str(&edit_res_str).unwrap();
            assert_eq!(edit_json["ok"], true);
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r4",
                None,
                "",
                &[(
                    "toolu_check_1",
                    "sukit_check",
                    json!({ "project_path": "SuTerm" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 5: Inspect `raw-button` JSON diagnostic, read latest sha256 via `file_read`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let check1_str = find_latest_anthropic_tool_result(&req, "toolu_check_1");
            let check1_json: Value = serde_json::from_str(&check1_str).unwrap();
            assert_eq!(check1_json["installedVerified"], true);
            assert_eq!(check1_json["exitCode"], 1);
            assert_eq!(check1_json["activeFindingsCount"], 1);
            assert_eq!(check1_json["findings"][0]["ruleId"], "raw-button");
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r5",
                None,
                "门禁检出 raw-button 违例，我立即读取最新摘要并改用 @sukit/core 的 Button 与 Badge。",
                &[(
                    "toolu_read_2",
                    "file_read",
                    json!({ "path": "SuTerm/src/SessionLatencyHint.tsx" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 6: Second `file_edit` replacing `<button>` with `@sukit/core` `<Button variant="ghost" size="sm">` + `<Badge tone="neutral">`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let read2_out = find_latest_anthropic_tool_result(&req, "toolu_read_2");
            let sha_v1 = extract_sha256_from_text(&read2_out).expect("extract sha256 v1");
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r6",
                None,
                "",
                &[(
                    "toolu_edit_good",
                    "file_edit",
                    json!({
                        "path": "SuTerm/src/SessionLatencyHint.tsx",
                        "expected_sha256": sha_v1,
                        "edits": [
                            {
                                "old_text": "import { Text } from '@sukit/core';",
                                "new_text": "import { Badge, Button, Inline } from '@sukit/core';"
                            },
                            {
                                "old_text": "    <div>\n      <Text size=\"small\">SSH 延迟: {latencyMs} ms</Text>\n      <button className=\"raw-btn\" onClick={onRefresh}>刷新延迟</button>\n    </div>",
                                "new_text": "    <Inline gap={2} wrap>\n      <Badge tone=\"neutral\">SSH 延迟 {latencyMs} ms</Badge>\n      <Button variant=\"ghost\" size=\"sm\" onClick={onRefresh}>刷新延迟</Button>\n    </Inline>"
                            }
                        ]
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 7: Re-run `sukit_check` -> verify `activeFindingsCount == 0` & `exitCode == 0`!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r7",
                None,
                "",
                &[(
                    "toolu_check_2",
                    "sukit_check",
                    json!({ "project_path": "SuTerm" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Round 8: Assert `activeFindingsCount == 0` & `exitCode == 0`, return Chinese delivery summary
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let check2_str = find_latest_anthropic_tool_result(&req, "toolu_check_2");
            let check2_json: Value = serde_json::from_str(&check2_str).unwrap();
            assert_eq!(check2_json["installedVerified"], true);
            assert_eq!(check2_json["activeFindingsCount"], 0);
            assert_eq!(check2_json["exitCode"], 0);
            recorded_clone.lock().unwrap().push(req);

            let sse = anthropic_tool_sse(
                "msg_r8",
                None,
                "已完成 SuTerm 的 SessionLatencyHint 组件自举开发，使用 @sukit/core 的 Badge 与 Button，并通过 check-ui.mjs 严格门禁（0 违例）。",
                &[],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // --- TURN 2 (Switched to OpenAI Responses `/v1/responses` in the SAME thread!) ---
        // Step 1: Verify zero leaked Anthropic `toolu_*` or `sig_claude_step1`, emit `command_run`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let raw_req = serde_json::to_string(&req).unwrap();
            assert!(
                !raw_req.contains("toolu_"),
                "must never leak Anthropic tool_use IDs across model switch"
            );
            assert!(
                !raw_req.contains("sig_claude_step1"),
                "must never leak Anthropic thinking signature across model switch"
            );
            assert!(raw_req.contains("[动作 Succeeded] 修改文件 SuTerm/src/SessionLatencyHint.tsx"));
            recorded_clone.lock().unwrap().push(req);

            let cmd_args = json!({
                "cwd": "SuTerm",
                "command": "node -e \"const fs=require('fs'); const s=fs.readFileSync('src/SessionLatencyHint.tsx','utf8'); if(!s.includes('<Button')||s.includes('<button')) process.exit(2); console.log('SUTERM_COMPONENT_VERIFIED');\""
            });
            let cmd_args_str = serde_json::to_string(&cmd_args).unwrap();
            let sse = format!(
                concat!(
                    "event: response.created\ndata: {{\"type\":\"response.created\",\"response\":{{\"id\":\"resp_oai_1\",\"status\":\"in_progress\"}}}}\n\n",
                    "event: response.output_item.added\ndata: {{\"type\":\"response.output_item.added\",\"item\":{{\"id\":\"fc_cmd\",\"call_id\":\"call_cmd_1\",\"type\":\"function_call\",\"name\":\"command_run\",\"arguments\":\"\"}}}}\n\n",
                    "event: response.output_item.done\ndata: {}\n\n",
                    "event: response.completed\ndata: {{\"type\":\"response.completed\",\"response\":{{\"id\":\"resp_oai_1\",\"status\":\"completed\"}}}}\n\n"
                ),
                json!({
                    "type": "response.output_item.done",
                    "item": {
                        "id": "fc_cmd",
                        "call_id": "call_cmd_1",
                        "type": "function_call",
                        "name": "command_run",
                        "arguments": cmd_args_str,
                    }
                })
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Step 2: Verify `function_call_output` contains `SUTERM_COMPONENT_VERIFIED`, finish Turn 2
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let raw_req = serde_json::to_string(&req["input"]).unwrap();
            assert!(raw_req.contains("function_call_output"));
            assert!(raw_req.contains("SUTERM_COMPONENT_VERIFIED"));
            recorded_clone.lock().unwrap().push(req);

            let sse = concat!(
                "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_oai_2\",\"status\":\"in_progress\"}}\n\n",
                "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"跨协议切换审查与命令验证全部通过（退出码 0）。\"}\n\n",
                "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_oai_2\",\"status\":\"completed\"}}\n\n"
            );
            write_sse_response(&mut sock, sse).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let tools = Arc::new(LocalCodingToolProvider::default());
    let rt = SuDexRuntime::open_in_memory(secrets, Some(tools as Arc<dyn ToolProvider>)).unwrap();

    // Bind isolated TempDir workspace
    let ws_info = rt
        .set_workspace(SetWorkspaceInput {
            root_path: Some(ws_path.to_string_lossy().into_owned()),
        })
        .unwrap();
    assert!(ws_info.has_sukit_skill);
    assert!(ws_info.has_sukit_checker);

    let claude_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("claude-bootstrap".into()),
            name: "Claude Bootstrap".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{addr}/v1/messages"),
            api_key: None,
            clear_api_key: false,
            models: vec![ModelOption {
                id: "claude-sonnet-4-5".into(),
                label: "Claude Sonnet 4.5".into(),
            }],
            default_model: "claude-sonnet-4-5".into(),
            capabilities: None,
        })
        .unwrap();

    let oai_prov = rt
        .save_provider(SaveProviderInput {
            id: Some("openai-bootstrap".into()),
            name: "OpenAI Bootstrap".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: format!("http://{addr}/v1/responses"),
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
            title: None,
            scope_label: Some("@SuTerm".into()),
            provider_id: Some(claude_prov.id.clone()),
            model_id: Some("claude-sonnet-4-5".into()),
            ..Default::default()
        })
        .unwrap();

    // Auto-responder task watching live Approval events:
    // 1st file_edit -> ApproveOnce; 2nd file_edit -> ApproveForThread; command_run -> ApproveOnce
    let mut rx = rt.subscribe();
    let rt_approver = Arc::clone(&rt);
    let approval_counter = Arc::new(Mutex::new(0usize));
    let approval_counter_clone = Arc::clone(&approval_counter);
    let approver_task = tokio::spawn(async move {
        while let Ok(ev) = rx.recv().await {
            if let RuntimeEventPayload::ItemUpserted {
                item:
                    ConversationItem::Approval {
                        approval_id,
                        plan_digest,
                        diff_preview,
                        decision: None,
                        ..
                    },
            } = ev.payload
            {
                assert!(
                    diff_preview.as_deref().is_some_and(|d| !d.is_empty()),
                    "Approval item must include diff_preview"
                );
                let idx = {
                    let mut c = approval_counter_clone.lock().unwrap();
                    *c += 1;
                    *c
                };
                let choice = if idx == 2 {
                    ApprovalChoice::ApproveForThread
                } else {
                    ApprovalChoice::ApproveOnce
                };
                rt_approver
                    .respond_approval(RespondApprovalInput {
                        thread_id: ev.thread_id,
                        approval_id,
                        decision: choice,
                        expected_plan_digest: Some(plan_digest),
                    })
                    .expect("respond approval");
            }
        }
    });

    // Run Turn 1 on Anthropic Claude
    let StartTurnOutcome::Started { turn: turn1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "boot-turn-1".into(),
            text: "请为 SuTerm 重构 SessionLatencyHint 延迟提示组件并通过 SuKit 门禁".into(),
            context_label: Some("@SuTerm".into()),
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    let done1 = rt.wait_for_turn(&turn1.id).await.unwrap();
    assert_eq!(done1.status, TurnStatus::Completed);

    // Verify final disk state of SessionLatencyHint.tsx uses @sukit/core Button + Badge, zero raw <button>
    let final_tsx =
        std::fs::read_to_string(ws_path.join("SuTerm/src/SessionLatencyHint.tsx")).unwrap();
    assert!(final_tsx.contains("<Button variant=\"ghost\" size=\"sm\""));
    assert!(final_tsx.contains("<Badge tone=\"neutral\""));
    assert!(!final_tsx.contains("<button"));

    // Switch same thread to OpenAI Responses and run Turn 2 (`command_run`)
    let switched = rt
        .select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: oai_prov.id,
            model_id: "gpt-5.4".into(),
            reasoning_effort: None,
            approval_mode: None,
        })
        .unwrap();
    assert!(switched.applied_immediately);

    let StartTurnOutcome::Started { turn: turn2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: thread.id.clone(),
            client_command_id: "boot-turn-2".into(),
            text: "运行脚本验证组件代码".into(),
            context_label: Some("@SuTerm".into()),
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    let done2 = rt.wait_for_turn(&turn2.id).await.unwrap();
    assert_eq!(done2.status, TurnStatus::Completed);

    approver_task.abort();
    server.await.unwrap();

    // Verify 3 approvals occurred (1st file_edit, 2nd file_edit, and command_run)
    assert_eq!(*approval_counter.lock().unwrap(), 3);

    // Verify Chinese short-word & identifier history search hits both messages and actions
    let search_cn = rt.search_history("延迟").unwrap();
    assert!(!search_cn.hits.is_empty());
    assert_eq!(search_cn.hits[0].thread_id, thread.id);

    let search_file = rt.search_history("SessionLatencyHint").unwrap();
    assert!(!search_file.hits.is_empty());
}

#[tokio::test]
async fn test_security_boundaries_toctou_rejection_and_process_tree_interrupt() {
    let mut ws_tmp = build_isolated_suterm_bootstrap_workspace();
    let ws_path = ws_tmp.path().to_path_buf();
    let outside_tmp = tempfile::tempdir().unwrap();
    std::fs::write(outside_tmp.path().join("secret.txt"), "OUTSIDE_SECRET").unwrap();

    // Create an NTFS junction inside workspace pointing to outside_tmp to test junction escape prevention
    let escape_link = ws_path.join("escape_junction");
    create_ntfs_junction(&escape_link, outside_tmp.path());
    ws_tmp.junctions.push(escape_link);

    let tools = Arc::new(LocalCodingToolProvider::new(Some(ws_path.clone())));

    // 1. Direct unit-level negative security checks on `prepare`
    let make_call = |name: &str, args: Value| sudex_runtime::tools::ToolCallRequest {
        thread_id: "th-sec".into(),
        turn_id: "turn-sec".into(),
        tool_call_id: "call-sec".into(),
        name: name.into(),
        arguments: args,
    };

    // 1a) `..` path traversal escape
    let escape_err = tools
        .prepare(&make_call(
            "file_edit",
            json!({
                "path": "../outside_pwn.txt",
                "create_if_missing": true,
                "edits": [{ "old_text": "", "new_text": "pwned" }]
            }),
        ))
        .await
        .unwrap_err();
    assert!(escape_err.contains("越界") || escape_err.contains("逃逸"));
    assert!(!ws_path.parent().unwrap().join("outside_pwn.txt").exists());

    // 1b) NTFS Junction escape read & write
    let junction_err = tools
        .prepare(&make_call(
            "file_read",
            json!({ "path": "escape_junction/secret.txt" }),
        ))
        .await
        .unwrap_err();
    assert!(junction_err.contains("逃逸") || junction_err.contains("安全拦截"));

    // 1c) Hard seal protection on `SuTerm/src-tauri/target/stable/suterm.exe` (both file_edit and command_run!)
    let sealed_path = ws_path.join("SuTerm/src-tauri/target/stable/suterm.exe");
    let sealed_before = std::fs::read(&sealed_path).unwrap();

    let stable_edit_err = tools
        .prepare(&make_call(
            "file_edit",
            json!({
                "path": "SuTerm/src-tauri/target/stable/suterm.exe",
                "create_if_missing": true,
                "edits": [{ "old_text": "", "new_text": "overwrite" }]
            }),
        ))
        .await
        .unwrap_err();
    assert!(stable_edit_err.contains("target/stable"));
    assert_eq!(std::fs::read(&sealed_path).unwrap(), sealed_before);

    let stable_cmd_err = tools
        .prepare(&make_call(
            "command_run",
            json!({
                "command": "Remove-Item SuTerm/src-tauri/target/stable/suterm.exe"
            }),
        ))
        .await
        .unwrap_err();
    assert!(stable_cmd_err.contains("target/stable"));

    // 1d) `.git` and `.env` protection
    assert!(tools
        .prepare(&make_call(
            "file_edit",
            json!({
                "path": ".git/config",
                "create_if_missing": true,
                "edits": [{ "old_text": "", "new_text": "bad" }]
            }),
        ))
        .await
        .is_err());
    assert!(tools
        .prepare(&make_call(
            "file_edit",
            json!({
                "path": "SuTerm/.env.local",
                "create_if_missing": true,
                "edits": [{ "old_text": "", "new_text": "API_KEY=leak" }]
            }),
        ))
        .await
        .is_err());

    // 1e) Stale `expected_sha256` at `prepare` stage
    let stale_prep_err = tools
        .prepare(&make_call(
            "file_edit",
            json!({
                "path": "SuTerm/src/App.tsx",
                "expected_sha256": "deadbeef00000000000000000000000000000000000000000000000000000000",
                "edits": [{ "old_text": "latencyMs={24}", "new_text": "latencyMs={48}" }]
            }),
        ))
        .await
        .unwrap_err();
    assert!(stale_prep_err.contains("乐观锁冲突"));

    // 2. Full runtime tests for:
    //    - Approval-wait TOCTOU external file edit conflict
    //    - User Approval `Reject`
    //    - Long-running `command_run` child process tree killed immediately by `interrupt_turn`
    let app_tsx_path = ws_path.join("SuTerm/src/App.tsx");
    let orig_app_bytes = std::fs::read(&app_tsx_path).unwrap();
    let orig_app_sha: String = {
        let mut h = Sha256::new();
        h.update(&orig_app_bytes);
        h.finalize().iter().map(|b| format!("{b:02x}")).collect()
    };

    let pid_file = ws_path.join("SuTerm/spawned_child.pid");
    let pid_file_posix = pid_file.to_string_lossy().replace('\\', "/");

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let sha_for_server = orig_app_sha.clone();

    let server = tokio::spawn(async move {
        // Turn A (TOCTOU during Approval wait):
        // Step 1 proposes valid edit with `orig_app_sha` -> external edit mutates disk while awaiting approval ->
        // Step 2 receives TOCTOU failure in tool_result and finishes cleanly!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = anthropic_tool_sse(
                "msg_toctou_1",
                None,
                "",
                &[(
                    "toolu_toctou",
                    "file_edit",
                    json!({
                        "path": "SuTerm/src/App.tsx",
                        "expected_sha256": sha_for_server,
                        "edits": [{ "old_text": "latencyMs={24}", "new_text": "latencyMs={99}" }]
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let toctou_out = find_latest_anthropic_tool_result(&req, "toolu_toctou");
            assert!(toctou_out.contains("TOCTOU 冲突拦截"));
            let sse = anthropic_tool_sse(
                "msg_toctou_2",
                None,
                "检测到外部编辑器同时修改了该文件，已安全保留外部修改。",
                &[],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Turn B (User Rejects Approval):
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            // Read current sha from disk was changed externally; pass matching current sha via new file creation test
            let _ = req;
            let sse = anthropic_tool_sse(
                "msg_reject_1",
                None,
                "",
                &[(
                    "toolu_reject",
                    "file_edit",
                    json!({
                        "path": "SuTerm/src/ShouldNotExist.tsx",
                        "create_if_missing": true,
                        "edits": [{ "old_text": "", "new_text": "export const x = 1;\n" }]
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let rej_out = find_latest_anthropic_tool_result(&req, "toolu_reject");
            assert!(rej_out.contains("用户拒绝"));
            let sse = anthropic_tool_sse(
                "msg_reject_2",
                None,
                "已尊重你的选择，未创建该文件。",
                &[],
            );
            write_sse_response(&mut sock, &sse).await;
        }

        // Turn C (Long-running `command_run` spawning grandchild `node.exe` -> interrupted via `interrupt_turn`):
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let long_cmd = format!(
                "node -e \"const fs=require('fs'); fs.writeFileSync('{pid_file_posix}', String(process.pid)); setInterval(()=>{{}}, 1000);\""
            );
            let sse = anthropic_tool_sse(
                "msg_long_1",
                None,
                "",
                &[(
                    "toolu_long_cmd",
                    "command_run",
                    json!({
                        "cwd": "SuTerm",
                        "command": long_cmd,
                        "timeout_ms": 60000
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let rt = SuDexRuntime::open_in_memory(secrets, Some(tools as Arc<dyn ToolProvider>)).unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("sec-claude".into()),
            name: "Sec Claude".into(),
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
            provider_id: Some(prov.id),
            model_id: Some("claude".into()),
            ..Default::default()
        })
        .unwrap();

    // --- Execute Turn A: TOCTOU during approval wait ---
    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn: turn_a, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "sec-toctou".into(),
            text: "测试审批期间外部修改冲突".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let (toctou_approval_id, toctou_digest) = loop {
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
            break (approval_id, plan_digest);
        }
    };

    // External concurrent edit happens WHILE waiting for user approval!
    let external_content = "// EXTERNAL USER CONCURRENT EDIT\r\nexport function App() { return null; }\r\n";
    std::fs::write(&app_tsx_path, external_content).unwrap();

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: toctou_approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(toctou_digest),
    })
    .unwrap();

    assert_eq!(
        rt.wait_for_turn(&turn_a.id).await.unwrap().status,
        TurnStatus::Completed
    );
    // External edit MUST be 100% intact!
    assert_eq!(std::fs::read_to_string(&app_tsx_path).unwrap(), external_content);

    // --- Execute Turn B: User Rejects Approval ---
    let StartTurnOutcome::Started { turn: turn_b, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "sec-reject".into(),
            text: "测试拒绝新建文件".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let (rej_approval_id, rej_digest) = loop {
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
            break (approval_id, plan_digest);
        }
    };

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: rej_approval_id,
        decision: ApprovalChoice::Reject,
        expected_plan_digest: Some(rej_digest),
    })
    .unwrap();

    assert_eq!(
        rt.wait_for_turn(&turn_b.id).await.unwrap().status,
        TurnStatus::Completed
    );
    assert!(!ws_path.join("SuTerm/src/ShouldNotExist.tsx").exists());

    // --- Execute Turn C: Long-running grandchild process tree killed by `interrupt_turn` ---
    let StartTurnOutcome::Started { turn: turn_c, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "sec-kill-tree".into(),
            text: "运行长耗时子进程并测试中断".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let (cmd_approval_id, cmd_digest) = loop {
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
            break (approval_id, plan_digest);
        }
    };

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: cmd_approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(cmd_digest),
    })
    .unwrap();

    // Wait for grandchild `node.exe` to write its real OS PID to `spawned_child.pid`
    let grandchild_pid: u32 = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(raw) = std::fs::read_to_string(&pid_file) {
                if let Ok(pid) = raw.trim().parse::<u32>() {
                    return pid;
                }
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .await
    .expect("grandchild node.exe wrote PID");

    // Interrupt turn while command_run is running!
    rt.interrupt_turn(&th.id).unwrap();

    let cancelled_turn = tokio::time::timeout(Duration::from_secs(5), rt.wait_for_turn(&turn_c.id))
        .await
        .expect("turn cancelled promptly")
        .unwrap();
    assert_eq!(cancelled_turn.status, TurnStatus::Cancelled);

    // Verify action in snapshot is Cancelled
    let final_snap = rt.open_thread(&th.id).unwrap();
    assert!(final_snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            turn_id,
            state: ActionState::Cancelled,
            ..
        } if turn_id == &turn_c.id
    )));

    // Verify grandchild `node.exe` process was terminated by Windows Job Object
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(
        !is_pid_still_alive(grandchild_pid),
        "grandchild node.exe (PID {grandchild_pid}) must be terminated by Job Object"
    );

    server.await.unwrap();
}

#[tokio::test]
async fn test_round1_review_regressions_bom_unc_cwd_and_workspace_toctou() {
    let ws_a = tempfile::tempdir().expect("tempdir A");
    let ws_b = tempfile::tempdir().expect("tempdir B");

    std::fs::create_dir_all(ws_a.path().join("src-tauri/target/stable")).unwrap();
    std::fs::write(
        ws_a.path().join("src-tauri/target/stable/suterm.exe"),
        b"SEALED",
    )
    .unwrap();
    std::fs::create_dir_all(ws_a.path().join(".git")).unwrap();
    std::fs::write(ws_a.path().join(".env.production"), "SECRET=1\n").unwrap();
    std::fs::write(ws_a.path().join(".env.example"), "EXAMPLE=1\n").unwrap();

    // Write UTF-8 BOM file (`0xEF, 0xBB, 0xBF` + CRLF content)
    let bom_path = ws_a.path().join("bom_component.ts");
    let mut initial_bom_bytes = vec![0xEF, 0xBB, 0xBF];
    initial_bom_bytes.extend_from_slice(b"export const bomVersion = 1;\r\n");
    std::fs::write(&bom_path, &initial_bom_bytes).unwrap();

    let tools = Arc::new(LocalCodingToolProvider::new(Some(
        ws_a.path().to_path_buf(),
    )));
    let call_seq = std::sync::atomic::AtomicUsize::new(1);
    let make_call = |name: &str, args: Value| {
        let n = call_seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        sudex_runtime::tools::ToolCallRequest {
            thread_id: "th-reg".to_string(),
            turn_id: "turn-reg".to_string(),
            tool_call_id: format!("call-{name}-{n}"),
            name: name.to_string(),
            arguments: args,
        }
    };

    // 1) [P2-1] Pure lexical rejection of remote UNC paths in < 50ms (zero outbound SMB probe)
    for unc_path in [
        r"\\198.51.100.1\share\secret.txt",
        "//198.51.100.1/share/secret.txt",
    ] {
        let start = std::time::Instant::now();
        let err = tools
            .prepare(&make_call("file_read", json!({ "path": unc_path })))
            .await
            .unwrap_err();
        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_millis(50),
            "UNC path {unc_path} must be rejected lexically without network I/O, took {elapsed:?}"
        );
        assert!(
            err.contains("远程 UNC 网络路径"),
            "unexpected UNC rejection message: {err}"
        );
    }

    // 2) [P1-3] `command_run` blocks `cwd = "src-tauri/target"` + `stable/...`, `target/./stable`,
    //    `cwd = "src-tauri/target/stable"`, `.git`, `.ssh`, `.env.*`, and destructive git commands
    let sub_cwd_err = tools
        .prepare(&make_call(
            "command_run",
            json!({
                "cwd": "src-tauri/target",
                "command": "Remove-Item stable/suterm.exe"
            }),
        ))
        .await
        .unwrap_err();
    assert!(sub_cwd_err.contains("target/stable"), "got: {sub_cwd_err}");

    let dot_seg_err = tools
        .prepare(&make_call(
            "command_run",
            json!({
                "command": "Remove-Item src-tauri/target/./stable/suterm.exe"
            }),
        ))
        .await
        .unwrap_err();
    assert!(dot_seg_err.contains("target/stable"), "got: {dot_seg_err}");

    let direct_cwd_err = tools
        .prepare(&make_call(
            "command_run",
            json!({
                "cwd": "src-tauri/target/stable",
                "command": "Get-ChildItem"
            }),
        ))
        .await
        .unwrap_err();
    assert!(
        direct_cwd_err.contains("target/stable"),
        "got: {direct_cwd_err}"
    );

    for blocked_cmd in [
        "git checkout -- bom_component.ts",
        "git clean -fd",
        "Remove-Item .git/config",
        "Get-Content ~/.ssh/id_rsa",
        "Get-Content .env.production",
        "Get-Content .envrc",
        "Get-Content .env_local",
    ] {
        assert!(
            tools
                .prepare(&make_call("command_run", json!({ "command": blocked_cmd })))
                .await
                .is_err(),
            "expected command `{blocked_cmd}` to be blocked"
        );
    }

    // Safe `.env.example` and read-only `git status` remain allowed at `prepare`
    assert!(tools
        .prepare(&make_call(
            "command_run",
            json!({ "command": "Get-Content .env.example" })
        ))
        .await
        .is_ok());
    assert!(tools
        .prepare(&make_call(
            "command_run",
            json!({ "command": "git status --short" })
        ))
        .await
        .is_ok());

    // 3) [P3-1] UTF-8 BOM preservation + [P1-2] Cross-workspace TOCTOU protection via SuDexRuntime
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Turn 1 Step 1: `file_read` on UTF-8 BOM file
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = anthropic_tool_sse(
                "msg_bom_1",
                None,
                "",
                &[(
                    "toolu_bom_read",
                    "file_read",
                    json!({ "path": "bom_component.ts" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
        // Turn 1 Step 2: Verify `L1: export const bomVersion = 1;` has BOM stripped for clean display,
        // then `file_edit` using raw `expected_sha256`
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let read_out = find_latest_anthropic_tool_result(&req, "toolu_bom_read");
            assert!(
                read_out.contains("L1: export const bomVersion = 1;"),
                "file_read should strip leading BOM in display lines: {read_out}"
            );
            assert!(!read_out.contains("L1: \u{FEFF}"));
            let raw_sha = extract_sha256_from_text(&read_out).expect("sha256 from BOM file_read");

            let sse = anthropic_tool_sse(
                "msg_bom_2",
                None,
                "",
                &[(
                    "toolu_bom_edit",
                    "file_edit",
                    json!({
                        "path": "bom_component.ts",
                        "expected_sha256": raw_sha,
                        "edits": [{
                            "old_text": "export const bomVersion = 1;",
                            "new_text": "export const bomVersion = 2;"
                        }]
                    }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
        // Turn 1 Step 3: Finish Turn 1 after BOM-preserving edit succeeds
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let req = read_http_json_body(&mut sock).await;
            let edit_out = find_latest_anthropic_tool_result(&req, "toolu_bom_edit");
            let parsed: Value = serde_json::from_str(&edit_out).unwrap();
            assert_eq!(parsed["ok"], true);
            let sse = anthropic_tool_sse("msg_bom_3", None, "已更新带 BOM 文件。", &[]);
            write_sse_response(&mut sock, &sse).await;
        }

        // Turn 2 Step 1: Propose `command_run` -> test cross-workspace TOCTOU rejection!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = anthropic_tool_sse(
                "msg_ws_1",
                None,
                "",
                &[(
                    "toolu_ws_cmd",
                    "command_run",
                    json!({ "command": "Write-Output ok" }),
                )],
            );
            write_sse_response(&mut sock, &sse).await;
        }
    });

    let secrets = Arc::new(MemorySecretStore::new());
    let tools_trait: Arc<dyn ToolProvider> = tools.clone();
    let rt = SuDexRuntime::open_in_memory(secrets, Some(tools_trait)).unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("reg-claude".into()),
            name: "Reg Claude".into(),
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
            provider_id: Some(prov.id),
            model_id: Some("claude".into()),
            ..Default::default()
        })
        .unwrap();

    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn: t1, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "reg-bom-1".into(),
            text: "更新 BOM 文件".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let (bom_app_id, bom_digest) = loop {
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
            break (approval_id, plan_digest);
        }
    };

    // [P1-2] Calling `rt.set_workspace` while turn is awaiting approval MUST be blocked!
    let ws_switch_err = rt
        .set_workspace(sudex_protocol::SetWorkspaceInput {
            root_path: Some(ws_b.path().to_string_lossy().to_string()),
        })
        .unwrap_err();
    assert!(ws_switch_err.contains("当前有正在运行或等待审批的对话轮次"));

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: bom_app_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(bom_digest),
    })
    .unwrap();

    assert_eq!(
        rt.wait_for_turn(&t1.id).await.unwrap().status,
        TurnStatus::Completed
    );

    // Verify UTF-8 BOM `[0xEF, 0xBB, 0xBF]` and CRLF are 100% preserved on disk!
    let updated_bom_bytes = std::fs::read(&bom_path).unwrap();
    assert_eq!(
        &updated_bom_bytes[..3],
        &[0xEF, 0xBB, 0xBF],
        "UTF-8 BOM header must be preserved after file_edit"
    );
    assert_eq!(
        std::str::from_utf8(&updated_bom_bytes[3..]).unwrap(),
        "export const bomVersion = 2;\r\n"
    );

    // Turn 2: Simulate underlying workspace mutation behind runtime's back during pending approval
    let StartTurnOutcome::Started { turn: t2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "reg-ws-toctou".into(),
            text: "测试跨工作区审批失效".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: None,
            ..Default::default()
        })
        .unwrap()
    else {
        panic!()
    };

    let (ws_app_id, ws_digest) = loop {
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
            break (approval_id, plan_digest);
        }
    };

    // Mutate underlying tool provider workspace directly -> `respond_approval` catches mismatch!
    tools
        .set_workspace_path(Some(ws_b.path().to_path_buf()))
        .unwrap();
    let mismatch_err = rt
        .respond_approval(RespondApprovalInput {
            thread_id: th.id.clone(),
            approval_id: ws_app_id,
            decision: ApprovalChoice::ApproveOnce,
            expected_plan_digest: Some(ws_digest),
        })
        .unwrap_err();
    assert!(mismatch_err.contains("工作区目录已变更"));

    // Interrupt turn -> undecided Approval cleanly settles as `cancelled: true`
    let interrupted_snap = rt.interrupt_turn(&th.id).unwrap();
    let _ = interrupted_snap;
    assert_eq!(
        rt.wait_for_turn(&t2.id).await.unwrap().status,
        TurnStatus::Cancelled
    );
    let settled = rt.open_thread(&th.id).unwrap();
    assert!(settled.items.iter().any(|it| matches!(
        it,
        ConversationItem::Approval {
            turn_id,
            decision: None,
            cancelled: true,
            ..
        } if turn_id == &t2.id
    )));

    server.await.unwrap();
}

#[tokio::test]
async fn workspace_auto_mode_executes_safe_edit_without_prompt_but_still_hard_blocks_target_stable() {
    let ws_dir = tempfile::tempdir().unwrap();
    let src_dir = ws_dir.path().join("src");
    let stable_dir = ws_dir.path().join("target").join("stable");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&stable_dir).unwrap();
    let app_file = src_dir.join("hello.ts");
    let sealed_file = stable_dir.join("sealed.txt");
    let app_content = "export const v = 1;\n";
    let sealed_content = "SEALED_DO_NOT_TOUCH\n";
    std::fs::write(&app_file, app_content).unwrap();
    std::fs::write(&sealed_file, sealed_content).unwrap();
    let app_sha: String = Sha256::digest(app_content.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let sealed_sha: String = Sha256::digest(sealed_content.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let server = tokio::spawn(async move {
        // Step 1: emits 2 tool calls: one safe edit (src/hello.ts) + one forbidden edit (target/stable/sealed.txt)
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let safe_args = serde_json::to_string(&json!({
                "path": "src/hello.ts",
                "expected_sha256": app_sha,
                "edits": [{ "old_text": "v = 1", "new_text": "v = 2" }]
            }))
            .unwrap();
            let sealed_args = serde_json::to_string(&json!({
                "path": "target/stable/sealed.txt",
                "expected_sha256": sealed_sha,
                "edits": [{ "old_text": "SEALED_DO_NOT_TOUCH", "new_text": "TAMPERED" }]
            }))
            .unwrap();
            let sse = format!(
                concat!(
                    "event: message_start\ndata: {{\"type\":\"message_start\",\"message\":{{\"id\":\"m_auto_1\"}}}}\n\n",
                    "event: content_block_start\ndata: {{\"type\":\"content_block_start\",\"index\":0,\"content_block\":{{\"type\":\"tool_use\",\"id\":\"tu_safe\",\"name\":\"file_edit\",\"input\":{{}}}}}}\n\n",
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{}}}}}\n\n",
                    "event: content_block_stop\ndata: {{\"type\":\"content_block_stop\",\"index\":0}}\n\n",
                    "event: content_block_start\ndata: {{\"type\":\"content_block_start\",\"index\":1,\"content_block\":{{\"type\":\"tool_use\",\"id\":\"tu_sealed\",\"name\":\"file_edit\",\"input\":{{}}}}}}\n\n",
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":1,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{}}}}}\n\n",
                    "event: content_block_stop\ndata: {{\"type\":\"content_block_stop\",\"index\":1}}\n\n",
                    "event: message_delta\ndata: {{\"type\":\"message_delta\",\"delta\":{{\"stop_reason\":\"tool_use\"}}}}\n\n",
                    "event: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n"
                ),
                serde_json::to_string(&safe_args).unwrap(),
                serde_json::to_string(&sealed_args).unwrap(),
            );
            write_sse_response(&mut sock, &sse).await;
        }
        // Step 2: wrap up turn 1
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_auto_2\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"常规改动已自动完成，封存目录写入已被安全拦截。\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            write_sse_response(&mut sock, sse).await;
        }
        // Step 3 (Turn 2): emits a `command_run` tool call under WorkspaceAuto -> MUST still prompt Approval!
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let cmd_args = serde_json::to_string(&json!({
                "command": "Write-Output 'cmd-auto-guarded'"
            }))
            .unwrap();
            let sse = format!(
                concat!(
                    "event: message_start\ndata: {{\"type\":\"message_start\",\"message\":{{\"id\":\"m_auto_3\"}}}}\n\n",
                    "event: content_block_start\ndata: {{\"type\":\"content_block_start\",\"index\":0,\"content_block\":{{\"type\":\"tool_use\",\"id\":\"tu_cmd_guard\",\"name\":\"command_run\",\"input\":{{}}}}}}\n\n",
                    "event: content_block_delta\ndata: {{\"type\":\"content_block_delta\",\"index\":0,\"delta\":{{\"type\":\"input_json_delta\",\"partial_json\":{}}}}}\n\n",
                    "event: content_block_stop\ndata: {{\"type\":\"content_block_stop\",\"index\":0}}\n\n",
                    "event: message_delta\ndata: {{\"type\":\"message_delta\",\"delta\":{{\"stop_reason\":\"tool_use\"}}}}\n\n",
                    "event: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n"
                ),
                serde_json::to_string(&cmd_args).unwrap(),
            );
            write_sse_response(&mut sock, &sse).await;
        }
        // Step 4 (Turn 2): wrap up after user approves command_run
        {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_json_body(&mut sock).await;
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_auto_4\"}}\n\n",
                "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"命令经用户确认后已执行完成。\"}}\n\n",
                "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            write_sse_response(&mut sock, sse).await;
        }
    });

    let tools = Arc::new(LocalCodingToolProvider::new(Some(ws_dir.path().to_path_buf())));
    let rt = SuDexRuntime::open_in_memory(
        Arc::new(MemorySecretStore::new()),
        Some(tools as Arc<dyn sudex_runtime::tools::ToolProvider>),
    )
    .unwrap();
    let prov = rt
        .save_provider(SaveProviderInput {
            id: Some("auto-claude".into()),
            name: "Auto Claude".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: format!("http://{addr}/v1"),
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
            provider_id: Some(prov.id),
            model_id: Some("claude".into()),
            approval_mode: Some(sudex_protocol::ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(th.approval_mode, sudex_protocol::ApprovalMode::WorkspaceAuto);

    let StartTurnOutcome::Started { turn, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-auto-1".into(),
            text: "自动修改 hello.ts 并尝试触碰 target/stable".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: Some(sudex_protocol::ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    let done = rt.wait_for_turn(&turn.id).await.unwrap();
    assert_eq!(done.status, TurnStatus::Completed);

    // Safe edit applied automatically with zero Approval prompts
    assert_eq!(
        std::fs::read_to_string(&app_file).unwrap(),
        "export const v = 2;\n"
    );
    // Sealed directory MUST remain 100% untouched!
    assert_eq!(
        std::fs::read_to_string(&sealed_file).unwrap(),
        "SEALED_DO_NOT_TOUCH\n"
    );

    let snap = rt.open_thread(&th.id).unwrap();
    assert!(!snap
        .items
        .iter()
        .any(|it| matches!(it, ConversationItem::Approval { .. })));
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            tool_call_id,
            state: ActionState::Succeeded,
            ..
        } if tool_call_id == "tu_safe"
    )));
    assert!(snap.items.iter().any(|it| matches!(
        it,
        ConversationItem::Action {
            tool_call_id,
            state: ActionState::Failed,
            ..
        } if tool_call_id == "tu_sealed"
    )));

    // Turn 2: `command_run` MUST STILL trigger an inline Approval even under WorkspaceAuto!
    let mut rx = rt.subscribe();
    let StartTurnOutcome::Started { turn: turn2, .. } = rt
        .start_turn(StartTurnInput {
            thread_id: th.id.clone(),
            client_command_id: "cmd-auto-2-shell".into(),
            text: "运行一条工作区命令验证仍需审批".into(),
            context_label: None,
            reasoning_effort: None,
            approval_mode: Some(sudex_protocol::ApprovalMode::WorkspaceAuto),
            ..Default::default()
        })
        .unwrap()
    else {
        panic!("expected Started");
    };

    let (cmd_approval_id, cmd_plan_digest) = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(ev) = rx.recv().await {
                if let RuntimeEventPayload::ItemUpserted {
                    item:
                        ConversationItem::Approval {
                            approval_id,
                            plan_digest,
                            decision: None,
                            cancelled: false,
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
    .expect("command_run must trigger Approval card even under WorkspaceAuto");

    rt.respond_approval(RespondApprovalInput {
        thread_id: th.id.clone(),
        approval_id: cmd_approval_id,
        decision: ApprovalChoice::ApproveOnce,
        expected_plan_digest: Some(cmd_plan_digest),
    })
    .unwrap();

    let done2 = rt.wait_for_turn(&turn2.id).await.unwrap();
    assert_eq!(done2.status, TurnStatus::Completed);
    server.await.unwrap();

    let snap2 = rt.open_thread(&th.id).unwrap();
    assert!(snap2.items.iter().any(|it| matches!(
        it,
        ConversationItem::Approval {
            decision: Some(ApprovalChoice::ApproveOnce),
            ..
        }
    )));
}

#[cfg(windows)]
fn is_pid_still_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return false;
        };
        let mut exit_code = 0u32;
        let ok = GetExitCodeProcess(handle, &mut exit_code).is_ok();
        let _ = CloseHandle(handle);
        ok && exit_code == STILL_ACTIVE.0 as u32
    }
}

#[cfg(not(windows))]
fn is_pid_still_alive(_pid: u32) -> bool {
    false
}
