pub mod diff;
pub mod path_guard;
pub mod process;
pub mod sukit;

use crate::diff::generate_unified_diff;
use crate::path_guard::{
    check_command_cwd_safety, resolve_workspace_path, strip_verbatim_prefix, AccessMode,
};
use crate::process::run_managed_process_streaming;
use crate::sukit::{
    build_sukit_context_output, execute_sukit_check, locate_sukit_checker, locate_sukit_skill,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sudex_protocol::{OperationState, WorkspaceInfo};
use sudex_runtime::tools::{
    BoxToolFuture, ExecutionPermit, OutputChunkSink, PreparedAction, ToolCallRequest,
    ToolExecutionOutput, ToolProvider, ToolSpec, UndoEditResult,
};
use tokio::sync::watch;

const MAX_LIST_ITEMS: usize = 200;
const MAX_SEARCH_FILES_SCANNED: usize = 2000;
const MAX_SEARCH_FILE_BYTES: u64 = 512 * 1024;
const MAX_READ_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_READ_LINES: usize = 400;
const MAX_STAGED_EDITS_CACHE: usize = 128;
const MAX_UNDO_RECORDS: usize = 64;
const MAX_REFERENCED_FILE_EXCERPT_BYTES: usize = 16 * 1024;
const MAX_FILE_INDEX_SCAN: usize = 2500;

const SKIPPED_HEAVY_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "releases",
    "vendor",
    ".local",
    ".ui-history",
    "playwright-report",
    "test-results",
    "bin",
    "obj",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileEditBlock {
    #[serde(alias = "old_text")]
    old_text: String,
    #[serde(alias = "new_text")]
    new_text: String,
}

#[derive(Debug, Clone)]
struct StagedFileEdit {
    prepared_workspace_root: PathBuf,
    full_path: PathBuf,
    rel_posix: String,
    existed_at_prepare: bool,
    old_sha256: String,
    new_sha256: String,
    old_bytes: Vec<u8>,
    final_bytes: Vec<u8>,
    unified_diff: String,
    added_lines: usize,
    removed_lines: usize,
}

#[derive(Debug, Clone)]
struct UndoFileEditRecord {
    prepared_workspace_root: PathBuf,
    full_path: PathBuf,
    rel_posix: String,
    existed_before: bool,
    old_sha256: String,
    new_sha256: String,
    old_bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
struct StagedCommandRun {
    prepared_workspace_root: PathBuf,
    resolved_cwd: PathBuf,
    command: String,
    timeout_ms: u64,
}

pub struct LocalCodingToolProvider {
    workspace_root: RwLock<Option<PathBuf>>,
    staged_edits: Mutex<(VecDeque<(String, String)>, HashMap<(String, String), StagedFileEdit>)>,
    staged_commands:
        Mutex<(VecDeque<(String, String)>, HashMap<(String, String), StagedCommandRun>)>,
    undo_records: Mutex<(VecDeque<String>, HashMap<String, UndoFileEditRecord>)>,
    call_undo_tokens: Mutex<(VecDeque<(String, String)>, HashMap<(String, String), String>)>,
    undo_exec_lock: Mutex<()>,
    undo_seq: AtomicU64,
}

impl Default for LocalCodingToolProvider {
    fn default() -> Self {
        Self::new(None)
    }
}

impl LocalCodingToolProvider {
    pub fn new(initial_workspace: Option<PathBuf>) -> Self {
        let provider = Self {
            workspace_root: RwLock::new(None),
            staged_edits: Mutex::new((VecDeque::new(), HashMap::new())),
            staged_commands: Mutex::new((VecDeque::new(), HashMap::new())),
            undo_records: Mutex::new((VecDeque::new(), HashMap::new())),
            call_undo_tokens: Mutex::new((VecDeque::new(), HashMap::new())),
            undo_exec_lock: Mutex::new(()),
            undo_seq: AtomicU64::new(1),
        };
        if let Some(ws) = initial_workspace {
            let _ = provider.set_workspace_path(Some(ws));
        }
        provider
    }

    pub fn set_workspace_path(&self, root: Option<PathBuf>) -> Result<WorkspaceInfo, String> {
        let mut guard = self
            .workspace_root
            .write()
            .map_err(|_| "工作区配置读写锁异常".to_string())?;
        match root {
            Some(raw) => {
                if !raw.exists() {
                    return Err(format!("指定的工作区目录不存在：{}", raw.display()));
                }
                if !raw.is_dir() {
                    return Err(format!("指定路径不是文件夹：{}", raw.display()));
                }
                let canonical = std::fs::canonicalize(&raw)
                    .map_err(|e| format!("无法解析工作区真实目录 {}：{e}", raw.display()))?;
                *guard = Some(canonical.clone());
                drop(guard);
                Ok(build_workspace_info(Some(&canonical)))
            }
            None => {
                *guard = None;
                drop(guard);
                Ok(WorkspaceInfo::default())
            }
        }
    }

    fn require_workspace_root(&self) -> Result<PathBuf, String> {
        let guard = self
            .workspace_root
            .read()
            .map_err(|_| "工作区配置读取锁异常".to_string())?;
        guard
            .clone()
            .ok_or_else(|| "尚未绑定本地工作区目录，请先在顶部工作区栏选择或输入本地工程目录".into())
    }

    fn resolve_call_workspace_root(&self, override_root: Option<&str>) -> Result<PathBuf, String> {
        match override_root.map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw_str) => {
                let raw = PathBuf::from(raw_str);
                if !raw.exists() {
                    return Err(format!("会话绑定的工作区目录不存在：{}", raw.display()));
                }
                if !raw.is_dir() {
                    return Err(format!("会话绑定的工作区路径不是文件夹：{}", raw.display()));
                }
                std::fs::canonicalize(&raw)
                    .map_err(|e| format!("无法解析会话工作区真实目录 {}：{e}", raw.display()))
            }
            None => self.require_workspace_root(),
        }
    }

    fn cache_staged_edit(&self, key: (String, String), plan: StagedFileEdit) {
        if let Ok(mut guard) = self.staged_edits.lock() {
            let (order, map) = &mut *guard;
            if !map.contains_key(&key) {
                if order.len() >= MAX_STAGED_EDITS_CACHE {
                    if let Some(oldest) = order.pop_front() {
                        map.remove(&oldest);
                    }
                }
                order.push_back(key.clone());
            }
            map.insert(key, plan);
        }
    }

    fn take_staged_edit(&self, key: &(String, String)) -> Option<StagedFileEdit> {
        let mut guard = self.staged_edits.lock().ok()?;
        let (order, map) = &mut *guard;
        order.retain(|k| k != key);
        map.remove(key)
    }

    fn cache_staged_command(&self, key: (String, String), plan: StagedCommandRun) {
        if let Ok(mut guard) = self.staged_commands.lock() {
            let (order, map) = &mut *guard;
            if !map.contains_key(&key) {
                if order.len() >= MAX_STAGED_EDITS_CACHE {
                    if let Some(oldest) = order.pop_front() {
                        map.remove(&oldest);
                    }
                }
                order.push_back(key.clone());
            }
            map.insert(key, plan);
        }
    }

    fn take_staged_command(&self, key: &(String, String)) -> Option<StagedCommandRun> {
        let mut guard = self.staged_commands.lock().ok()?;
        let (order, map) = &mut *guard;
        order.retain(|k| k != key);
        map.remove(key)
    }

    fn record_undo_entry(
        &self,
        call_key: (String, String),
        entry: UndoFileEditRecord,
    ) -> String {
        let seq = self.undo_seq.fetch_add(1, Ordering::Relaxed);
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let token = format!("undo-{ts}-{seq}");

        if let Ok(mut guard) = self.undo_records.lock() {
            let (order, map) = &mut *guard;
            if order.len() >= MAX_UNDO_RECORDS {
                if let Some(oldest) = order.pop_front() {
                    map.remove(&oldest);
                }
            }
            order.push_back(token.clone());
            map.insert(token.clone(), entry);
        }

        if let Ok(mut guard) = self.call_undo_tokens.lock() {
            let (order, map) = &mut *guard;
            if !map.contains_key(&call_key) {
                if order.len() >= MAX_UNDO_RECORDS {
                    if let Some(oldest) = order.pop_front() {
                        map.remove(&oldest);
                    }
                }
                order.push_back(call_key.clone());
            }
            map.insert(call_key, token.clone());
        }

        token
    }

    fn prepare_file_edit(
        &self,
        root: &Path,
        call: &ToolCallRequest,
    ) -> Result<PreparedAction, String> {
        let raw_path = call
            .arguments
            .get("path")
            .and_then(Value::as_str)
            .ok_or_else(|| "file_edit 缺少必填参数 path".to_string())?;

        let resolved = resolve_workspace_path(root, Some(raw_path), false, AccessMode::Write)?;

        let create_if_missing = call
            .arguments
            .get("create_if_missing")
            .or_else(|| call.arguments.get("createIfMissing"))
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let expected_sha256 = call
            .arguments
            .get("expected_sha256")
            .or_else(|| call.arguments.get("expectedSha256"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let edits_val = call
            .arguments
            .get("edits")
            .ok_or_else(|| "file_edit 缺少必填参数 edits 数组".to_string())?;
        let edits: Vec<FileEditBlock> = serde_json::from_value(edits_val.clone())
            .map_err(|e| format!("解析 edits 参数失败（需包含 old_text 与 new_text）：{e}"))?;
        if edits.is_empty() {
            return Err("file_edit 的 edits 数组不能为空".into());
        }

        let existed = resolved.full_path.exists();
        let (old_text_for_diff, old_sha256, old_bytes, new_text_for_diff, final_text_with_bom) =
            if existed {
                if !resolved.full_path.is_file() {
                    return Err(format!("目标路径不是普通文件：{}", resolved.rel_posix));
                }
                let raw_bytes = std::fs::read(&resolved.full_path)
                    .map_err(|e| format!("读取目标文件失败 ({})：{e}", resolved.rel_posix))?;
                if is_probably_binary(&raw_bytes) {
                    return Err(format!("安全拒绝：目标文件为二进制文件 ({})", resolved.rel_posix));
                }
                let disk_text = std::str::from_utf8(&raw_bytes)
                    .map_err(|_| format!("目标文件不是有效 UTF-8 文本 ({})", resolved.rel_posix))?;
                let actual_sha = sha256_hex(&raw_bytes);

                let Some(exp) = expected_sha256 else {
                    return Err(format!(
                        "修改已存在文件必须提供 expected_sha256（当前文件真实 sha256 为 {actual_sha}，请先调用 file_read）"
                    ));
                };
                if !exp.eq_ignore_ascii_case(&actual_sha) {
                    return Err(format!(
                        "乐观锁冲突：expected_sha256 ({exp}) 与磁盘当前最新 sha256 ({actual_sha}) 不一致，文件可能已被修改，请先重新调用 file_read 获取最新内容"
                    ));
                }

                // Preserve leading UTF-8 BOM (`\u{FEFF}`) transparently while matching clean lines
                let (has_bom, clean_disk_text) = match disk_text.strip_prefix('\u{FEFF}') {
                    Some(stripped) => (true, stripped),
                    None => (false, disk_text),
                };
                let uses_crlf = clean_disk_text.contains("\r\n");
                let mut working = clean_disk_text.replace("\r\n", "\n");

                for (idx, edit) in edits.iter().enumerate() {
                    let raw_old = edit.old_text.strip_prefix('\u{FEFF}').unwrap_or(&edit.old_text);
                    let raw_new = edit.new_text.strip_prefix('\u{FEFF}').unwrap_or(&edit.new_text);
                    if raw_old.is_empty() {
                        return Err(format!(
                            "第 {} 处编辑的 old_text 不能为空（修改现有文件需提供唯一定位上下文）",
                            idx + 1
                        ));
                    }
                    let norm_old = raw_old.replace("\r\n", "\n");
                    let norm_new = raw_new.replace("\r\n", "\n");
                    let match_count = working.matches(&norm_old).count();
                    if match_count == 0 {
                        return Err(format!(
                            "第 {} 处编辑的 old_text 在 {} 中未找到匹配（0 次命中），请先 file_read 核对精确源码缩进与内容",
                            idx + 1,
                            resolved.rel_posix
                        ));
                    }
                    if match_count > 1 {
                        return Err(format!(
                            "第 {} 处编辑的 old_text 在 {} 中命中了 {} 处（非唯一），请增加前后上下文行以确保精确替换",
                            idx + 1,
                            resolved.rel_posix,
                            match_count
                        ));
                    }
                    working = working.replacen(&norm_old, &norm_new, 1);
                }

                let restored_clean = if uses_crlf {
                    working.replace('\n', "\r\n")
                } else {
                    working
                };
                let restored_with_bom = if has_bom {
                    format!("\u{FEFF}{restored_clean}")
                } else {
                    restored_clean.clone()
                };
                (
                    clean_disk_text.to_string(),
                    actual_sha,
                    raw_bytes,
                    restored_clean,
                    restored_with_bom,
                )
            } else {
                if !create_if_missing {
                    return Err(format!(
                        "目标文件不存在：{}（如需创建新文件请设置 create_if_missing: true）",
                        resolved.rel_posix
                    ));
                }
                if edits.len() != 1 || !edits[0].old_text.is_empty() {
                    return Err(
                        "创建新文件时 edits 必须仅包含 1 条记录且 old_text 为空字符串 \"\"".into(),
                    );
                }
                let norm_new = edits[0].new_text.replace("\r\n", "\n");
                #[cfg(windows)]
                let restored = norm_new.replace('\n', "\r\n");
                #[cfg(not(windows))]
                let restored = norm_new;

                (
                    String::new(),
                    "0000000000000000000000000000000000000000000000000000000000000000".to_string(),
                    Vec::new(),
                    restored.clone(),
                    restored,
                )
            };

        let final_bytes = final_text_with_bom.as_bytes().to_vec();
        let new_sha256 = sha256_hex(&final_bytes);
        let diff_summary =
            generate_unified_diff(&resolved.rel_posix, &old_text_for_diff, &new_text_for_diff, 3);

        let plan_digest = sha256_hex(
            format!(
                "{}\n{}\n{}",
                resolved.full_path.to_string_lossy(),
                old_sha256,
                new_sha256
            )
            .as_bytes(),
        );

        let verb = if existed { "修改文件" } else { "新建文件" };
        let detail = format!(
            "+{} / -{} 行 · 原摘要 {}",
            diff_summary.added_lines,
            diff_summary.removed_lines,
            safe_char_prefix(&old_sha256, 12)
        );
        let steps = vec![
            format!(
                "{}工作区文件 `{}`（+{} / -{} 行）",
                verb, resolved.rel_posix, diff_summary.added_lines, diff_summary.removed_lines
            ),
            format!(
                "写入前二次校验磁盘 SHA-256 仍为 `{}`",
                safe_char_prefix(&old_sha256, 16)
            ),
        ];

        let staged = StagedFileEdit {
            prepared_workspace_root: root.to_path_buf(),
            full_path: resolved.full_path,
            rel_posix: resolved.rel_posix.clone(),
            existed_at_prepare: existed,
            old_sha256,
            new_sha256,
            old_bytes,
            final_bytes,
            unified_diff: diff_summary.unified_diff.clone(),
            added_lines: diff_summary.added_lines,
            removed_lines: diff_summary.removed_lines,
        };
        self.cache_staged_edit(
            (call.turn_id.clone(), call.tool_call_id.clone()),
            staged,
        );

        Ok(PreparedAction {
            verb: verb.to_string(),
            target_label: resolved.rel_posix.clone(),
            detail: Some(detail),
            requires_approval: true,
            approval_category: Some("file_edit".into()),
            approval_title: Some(format!("确认{} {}", verb, resolved.rel_posix)),
            approval_steps: steps,
            plan_digest: Some(plan_digest),
            diff_preview: Some(diff_summary.unified_diff),
        })
    }

    fn execute_file_edit(
        &self,
        root: &Path,
        call: &ToolCallRequest,
        permit: &ExecutionPermit,
    ) -> Result<ToolExecutionOutput, String> {
        if permit.turn_id() != call.turn_id || permit.tool_call_id() != call.tool_call_id {
            return Err("安全拦截：ExecutionPermit 令牌与当前工具调用不匹配".into());
        }

        let staged = match self.take_staged_edit(&(call.turn_id.clone(), call.tool_call_id.clone()))
        {
            Some(s) => s,
            None => {
                // Re-prepare if cache was evicted, then take
                let _ = self.prepare_file_edit(root, call)?;
                self.take_staged_edit(&(call.turn_id.clone(), call.tool_call_id.clone()))
                    .ok_or_else(|| "读取已准备的编辑计划失败".to_string())?
            }
        };

        if root != staged.prepared_workspace_root {
            return Err(
                "TOCTOU 工作区越界拦截：审批期间绑定的工作区根目录已切换，已中止写入".into(),
            );
        }

        // Re-verify path boundary & sensitive path guard right before touching disk
        let rechecked =
            resolve_workspace_path(root, Some(&staged.rel_posix), false, AccessMode::Write)?;
        if rechecked.full_path != staged.full_path {
            return Err(format!(
                "TOCTOU 路径漂移拦截：目标文件真实物理路径已变化 ({})",
                staged.rel_posix
            ));
        }

        // Mandatory TOCTOU verification against concurrent external modifications during approval wait
        if staged.existed_at_prepare {
            if !rechecked.full_path.is_file() {
                return Err(format!(
                    "TOCTOU 冲突拦截：等待审批期间目标文件 `{}` 已被外部移除，已中止写入",
                    staged.rel_posix
                ));
            }
            let current_bytes = std::fs::read(&rechecked.full_path)
                .map_err(|e| format!("写入前重读文件失败：{e}"))?;
            let current_sha = sha256_hex(&current_bytes);
            if current_sha != staged.old_sha256 {
                return Err(format!(
                    "TOCTOU 冲突拦截：审批等待期间文件 `{}` 已在外部被修改（准备阶段 sha256={}，当前磁盘 sha256={}），已中止写入以防覆盖外部改动",
                    staged.rel_posix, staged.old_sha256, current_sha
                ));
            }
        } else if rechecked.full_path.exists() {
            return Err(format!(
                "TOCTOU 冲突拦截：审批等待期间目标路径 `{}` 已被外部新建，已中止覆盖",
                staged.rel_posix
            ));
        }

        if let Some(parent) = rechecked.full_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建父目录失败 ({})：{e}", staged.rel_posix))?;
        }

        std::fs::write(&rechecked.full_path, &staged.final_bytes)
            .map_err(|e| format!("写入文件失败 ({})：{e}", staged.rel_posix))?;

        let verify_bytes = std::fs::read(&rechecked.full_path)
            .map_err(|e| format!("写入后核对文件失败：{e}"))?;
        let disk_new_sha = sha256_hex(&verify_bytes);
        if disk_new_sha != staged.new_sha256 {
            return Err("写入后 SHA-256 校验与预期新摘要不一致".into());
        }

        let _undo_token = self.record_undo_entry(
            (call.turn_id.clone(), call.tool_call_id.clone()),
            UndoFileEditRecord {
                prepared_workspace_root: staged.prepared_workspace_root,
                full_path: rechecked.full_path,
                rel_posix: staged.rel_posix.clone(),
                existed_before: staged.existed_at_prepare,
                old_sha256: staged.old_sha256.clone(),
                new_sha256: disk_new_sha.clone(),
                old_bytes: staged.old_bytes,
            },
        );

        let output_json = serde_json::to_string_pretty(&json!({
            "ok": true,
            "path": staged.rel_posix,
            "oldSha256": staged.old_sha256,
            "newSha256": disk_new_sha,
            "addedLines": staged.added_lines,
            "removedLines": staged.removed_lines,
        }))
        .unwrap_or_default();

        Ok(ToolExecutionOutput {
            operation_id: None,
            state: OperationState::Succeeded,
            output_text: output_json,
            detail: Some(format!(
                "+{} / -{} 行 · 新 sha256 {}",
                staged.added_lines,
                staged.removed_lines,
                safe_char_prefix(&disk_new_sha, 12)
            )),
            diff_preview: Some(staged.unified_diff),
            exit_code: Some(0),
            artifact_ref: Some(staged.rel_posix),
        })
    }

    fn execute_inner<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
        on_output_chunk: Option<OutputChunkSink>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        Box::pin(async move {
            if permit.turn_id() != call.turn_id || permit.tool_call_id() != call.tool_call_id {
                return Err("安全拦截：ExecutionPermit 令牌无效".into());
            }
            let root = self.resolve_call_workspace_root(call.workspace_root.as_deref())?;

            match call.name.as_str() {
                "workspace_list" => {
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let max_depth = call
                        .arguments
                        .get("max_depth")
                        .and_then(Value::as_u64)
                        .unwrap_or(2)
                        .clamp(1, 3) as usize;
                    let resolved =
                        resolve_workspace_path(&root, raw_path, true, AccessMode::Read)?;
                    let root_bg = root.clone();
                    let full_bg = resolved.full_path.clone();
                    let (listing, count) = tokio::task::spawn_blocking(move || {
                        execute_workspace_list(&root_bg, &full_bg, max_depth)
                    })
                    .await
                    .map_err(|e| format!("目录列举任务异常：{e}"))??;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: listing,
                        detail: Some(format!("共列出 {count} 项（深度 <= {max_depth}）")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: Some(resolved.rel_posix),
                    })
                }
                "workspace_search" => {
                    let query = call
                        .arguments
                        .get("query")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "搜索关键词不能为空".to_string())?
                        .to_string();
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let case_sensitive = call
                        .arguments
                        .get("case_sensitive")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let max_results = call
                        .arguments
                        .get("max_results")
                        .and_then(Value::as_u64)
                        .unwrap_or(40)
                        .clamp(1, 100) as usize;
                    let extensions: Vec<String> = call
                        .arguments
                        .get("extensions")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
                                .filter(|s| !s.is_empty())
                                .collect()
                        })
                        .unwrap_or_default();

                    let resolved =
                        resolve_workspace_path(&root, raw_path, true, AccessMode::Read)?;
                    let root_bg = root.clone();
                    let full_bg = resolved.full_path.clone();
                    let (output, scanned, hits) = tokio::task::spawn_blocking(move || {
                        execute_workspace_search(
                            &root_bg,
                            &full_bg,
                            &query,
                            &extensions,
                            case_sensitive,
                            max_results,
                        )
                    })
                    .await
                    .map_err(|e| format!("代码搜索任务异常：{e}"))??;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: output,
                        detail: Some(format!("扫描 {scanned} 个文本文件，命中 {hits} 处")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
                "file_read" => {
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let start_line = call
                        .arguments
                        .get("start_line")
                        .and_then(Value::as_u64)
                        .unwrap_or(1)
                        .max(1) as usize;
                    let end_line = call
                        .arguments
                        .get("end_line")
                        .and_then(Value::as_u64)
                        .map(|n| n.max(1) as usize);

                    let resolved =
                        resolve_workspace_path(&root, raw_path, false, AccessMode::Read)?;
                    let full_bg = resolved.full_path.clone();
                    let rel_bg = resolved.rel_posix.clone();
                    let (output, total_lines, sha_prefix) = tokio::task::spawn_blocking(move || {
                        execute_file_read(&full_bg, &rel_bg, start_line, end_line)
                    })
                    .await
                    .map_err(|e| format!("文件读取任务异常：{e}"))??;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: output,
                        detail: Some(format!("共 {total_lines} 行 · sha256 {sha_prefix}")),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: Some(resolved.rel_posix),
                    })
                }
                "sukit_context" => {
                    let topic = call
                        .arguments
                        .get("topic")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let filter = call
                        .arguments
                        .get("component_filter")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    let root_bg = root.clone();
                    let content = tokio::task::spawn_blocking(move || {
                        build_sukit_context_output(
                            &root_bg,
                            topic.as_deref(),
                            filter.as_deref(),
                        )
                    })
                    .await
                    .map_err(|e| format!("SuKit 规范读取任务异常：{e}"))??;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: content,
                        detail: Some("已加载 @sukit/core 公开组件合同与所有权规范".into()),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
                "file_edit" => self.execute_file_edit(&root, call, &permit),
                "sukit_check" => {
                    let project_path = call.arguments.get("project_path").and_then(Value::as_str);
                    let files: Vec<String> = call
                        .arguments
                        .get("files")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();

                    let check_run =
                        execute_sukit_check(&root, project_path, &files, cancel_rx).await?;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text: check_run.output_json,
                        detail: Some(check_run.detail),
                        diff_preview: None,
                        exit_code: Some(check_run.exit_code),
                        artifact_ref: Some(check_run.target_label),
                    })
                }
                "command_run" => {
                    let command = call
                        .arguments
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "命令不能为空".to_string())?;

                    let raw_cwd = call.arguments.get("cwd").and_then(Value::as_str);
                    let resolved_cwd =
                        resolve_workspace_path(&root, raw_cwd, true, AccessMode::Read)?;
                    check_command_cwd_safety(&resolved_cwd.full_path)?;
                    validate_command_safety(command, &resolved_cwd.full_path, &root)?;

                    let timeout_ms = call
                        .arguments
                        .get("timeout_ms")
                        .and_then(Value::as_u64)
                        .unwrap_or(60_000)
                        .clamp(1_000, 180_000);

                    if let Some(staged_cmd) =
                        self.take_staged_command(&(call.turn_id.clone(), call.tool_call_id.clone()))
                    {
                        if staged_cmd.prepared_workspace_root != root {
                            return Err(
                                "TOCTOU 工作区越界拦截：审批期间绑定的工作区根目录已切换，已拒绝执行命令"
                                    .into(),
                            );
                        }
                        if staged_cmd.resolved_cwd != resolved_cwd.full_path
                            || staged_cmd.command != command
                            || staged_cmd.timeout_ms != timeout_ms
                        {
                            return Err("TOCTOU 参数漂移拦截：待执行命令参数与准备阶段不一致".into());
                        }
                    }

                    let wrapped_ps = format!(
                        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n{command}"
                    );
                    let ps_args = vec![
                        "-NoLogo".to_string(),
                        "-NoProfile".to_string(),
                        "-NonInteractive".to_string(),
                        "-Command".to_string(),
                        wrapped_ps,
                    ];

                    let proc_res = run_managed_process_streaming(
                        "powershell.exe",
                        &ps_args,
                        &resolved_cwd.full_path,
                        Duration::from_millis(timeout_ms),
                        cancel_rx,
                        on_output_chunk,
                    )
                    .await?;

                    if proc_res.cancelled {
                        return Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Cancelled,
                            output_text: "命令已被用户手动停止，受管子进程树已清理。".into(),
                            detail: Some("用户已停止，子进程树已终止".into()),
                            diff_preview: None,
                            exit_code: None,
                            artifact_ref: None,
                        });
                    }

                    if proc_res.timed_out {
                        let combined = format_process_streams(&proc_res.stdout, &proc_res.stderr);
                        return Ok(ToolExecutionOutput {
                            operation_id: None,
                            state: OperationState::Failed,
                            output_text: format!(
                                "命令执行超时（> {} ms），已终止子进程树。\n{}",
                                timeout_ms, combined
                            ),
                            detail: Some(format!("执行超时（> {}s）", timeout_ms / 1000)),
                            diff_preview: None,
                            exit_code: None,
                            artifact_ref: None,
                        });
                    }

                    let code = proc_res.exit_code.unwrap_or(-1);
                    let combined = format_process_streams(&proc_res.stdout, &proc_res.stderr);
                    let state = if code == 0 {
                        OperationState::Succeeded
                    } else {
                        OperationState::Failed
                    };
                    let detail = if code == 0 {
                        "退出码 0".to_string()
                    } else {
                        format!("退出码 {code}")
                    };

                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state,
                        output_text: format!("exit_code: {code}\n{combined}"),
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code: Some(code),
                        artifact_ref: None,
                    })
                }
                other => Err(format!("未知工具名称：{other}")),
            }
        })
    }
}

impl ToolProvider for LocalCodingToolProvider {
    fn system_instructions(&self) -> Option<String> {
        self.system_instructions_for(None)
    }

    fn system_instructions_for(&self, workspace_root: Option<&str>) -> Option<String> {
        let info = match workspace_root.map(str::trim).filter(|s| !s.is_empty()) {
            Some(override_root) => {
                let p = PathBuf::from(override_root);
                let canon = std::fs::canonicalize(&p).unwrap_or(p);
                build_workspace_info(Some(&canon))
            }
            None => self.workspace_info(),
        };
        match info.root_path.as_deref() {
            Some(root) => {
                let name = info.display_name.as_deref().unwrap_or(root);
                let git_note = if info.is_git_repo { "Git 仓库" } else { "普通目录" };
                let sukit_note = if info.has_sukit_skill || info.has_sukit_checker {
                    "\n- 当前工程接入了 SuKit UI 体系：改动前端界面前请先调用 `sukit_context` 核对组件契约，完工后调用 `sukit_check` 确保 0 违例。"
                } else {
                    ""
                };
                Some(format!(
                    "你是 SuDex，安静、准确、务实的桌面工程与编码助手。\n\
                     [当前工作区环境]\n\
                     - 项目名称：{name}（{git_note}）\n\
                     - 工作区根目录：{root}\n\
                     - 运行系统：Windows（命令工具默认在 PowerShell 下执行）\n\
                     [工具与协作准则]\n\
                     - 浏览或定位代码优先使用最小范围的 `workspace_list` 与 `workspace_search`，避免无差别全量遍历。\n\
                     - 修改现有文件前必须先调用 `file_read` 获取最新内容与精确 `sha256`，再通过 `file_edit` 提交补丁。\n\
                     - 严禁基于猜测编造文件内容、行号或命令输出；回答保持精炼清晰。{sukit_note}"
                ))
            }
            None => Some(
                "你是 SuDex，安静、准确、务实的桌面智能编码与工程助手。\n\
                 当前会话尚未关联本地项目目录，未挂载本地工作区文件读写与命令工具；请直接基于用户提问清晰作答，不要声称可以直接读取当前未关联的本地项目文件（如用户需要操作本地仓库，可提示其在左侧「项目」添加或选择项目目录）。"
                    .to_string(),
            ),
        }
    }

    fn tools(&self) -> Vec<ToolSpec> {
        if self.workspace_info().root_path.is_none() {
            return Vec::new();
        }
        vec![
            ToolSpec {
                name: "workspace_list".into(),
                description: "列出绑定工作区内的目录与文件清单（只读免审批，自动跳过 node_modules/target/.git 等重目录）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对工作区根目录的子目录路径，默认 \".\"" },
                        "max_depth": { "type": "integer", "minimum": 1, "maximum": 3, "description": "遍历深度 (1..=3)，默认 2" }
                    }
                }),
            },
            ToolSpec {
                name: "workspace_search".into(),
                description: "在工作区文本源码中按关键词精确检索（只读免审批，最小范围扫描，最多返回行号与片段）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "要检索的关键字或代码片段" },
                        "path": { "type": "string", "description": "限定子目录或文件路径（可选）" },
                        "extensions": { "type": "array", "items": { "type": "string" }, "description": "限定文件扩展名，例如 [\"tsx\", \"ts\", \"css\"]" },
                        "case_sensitive": { "type": "boolean", "description": "是否区分大小写，默认 false" },
                        "max_results": { "type": "integer", "minimum": 1, "maximum": 100, "description": "最大返回条数，默认 40" }
                    },
                    "required": ["query"]
                }),
            },
            ToolSpec {
                name: "file_read".into(),
                description: "读取工作区内文本文件内容并返回全文精确 sha256、总行数、换行风格及带行号内容（只读免审批，编辑前必调）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对工作区根目录的文件路径" },
                        "start_line": { "type": "integer", "minimum": 1, "description": "起始行号（从 1 开始），默认 1" },
                        "end_line": { "type": "integer", "minimum": 1, "description": "结束行号（含），单次最多返回 400 行" }
                    },
                    "required": ["path"]
                }),
            },
            ToolSpec {
                name: "sukit_context".into(),
                description: "读取当前工作区 SuKit UI 组件库公开合同、所有权红线（禁止裸 <button>/<input> 与 className/style 覆盖）及 360px 窄栏布局规范（只读免审批）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "topic": {
                            "type": "string",
                            "enum": ["overview", "ownership-rules", "components", "layout-sidebar"],
                            "description": "查询主题，默认 overview"
                        },
                        "component_filter": {
                            "type": "string",
                            "description": "按组件名过滤公开 Props 签名，例如 \"Button,Badge\""
                        }
                    }
                }),
            },
            ToolSpec {
                name: "file_edit".into(),
                description: "通过 sha256 乐观锁与唯一上下文补丁安全修改或新建工作区文件，自动生成 Unified Diff 并在用户审批后原子写入。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "相对工作区根目录的目标文件路径" },
                        "expected_sha256": { "type": "string", "description": "修改现有文件时必填，必须等于最近一次 file_read 返回的 sha256" },
                        "create_if_missing": { "type": "boolean", "description": "目标不存在时是否允许新建，默认 false" },
                        "edits": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "old_text": { "type": "string", "description": "原文件中唯一精确命中的文本块（新建文件时传 \"\"）" },
                                    "new_text": { "type": "string", "description": "替换后的新文本块" }
                                },
                                "required": ["old_text", "new_text"]
                            }
                        }
                    },
                    "required": ["path", "edits"]
                }),
            },
            ToolSpec {
                name: "sukit_check".into(),
                description: "在后台无窗口运行真实 SuKit UI 所有权门禁脚本 check-ui.mjs --strict --format json，返回 installedVerified、activeFindingsCount 及具体违例诊断（只读免审批）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "project_path": { "type": "string", "description": "目标前端工程相对路径（可选，未传时自动定位含 ui-system.json 的工程）" },
                        "files": { "type": "array", "items": { "type": "string" }, "description": "可选，仅检查指定改动文件列表" }
                    }
                }),
            },
            ToolSpec {
                name: "command_run".into(),
                description: "在工作区内受管无窗口后台运行验证或测试命令（需用户审批，内置 Windows Job Object 子进程树清理与超时保护）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "要执行的 PowerShell 命令" },
                        "cwd": { "type": "string", "description": "相对工作区根目录的执行子目录（可选）" },
                        "timeout_ms": { "type": "integer", "minimum": 1000, "maximum": 180000, "description": "超时毫秒数，默认 60000" }
                    },
                    "required": ["command"]
                }),
            },
        ]
    }

    fn workspace_info(&self) -> WorkspaceInfo {
        let Ok(guard) = self.workspace_root.read() else {
            return WorkspaceInfo::default();
        };
        build_workspace_info(guard.as_deref())
    }

    fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
        let mapped = root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from);
        self.set_workspace_path(mapped)
    }

    fn list_workspace_files(&self, query: &str, limit: usize) -> Result<Vec<String>, String> {
        self.list_workspace_files_in(None, query, limit)
    }

    fn list_workspace_files_in(
        &self,
        workspace_root: Option<&str>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<String>, String> {
        let Ok(root) = self.resolve_call_workspace_root(workspace_root) else {
            return Ok(Vec::new());
        };
        let max_out = limit.clamp(1, 30);
        let needle = query.trim().to_ascii_lowercase();
        let mut candidates: Vec<(u8, String)> = Vec::new();
        let mut scanned = 0usize;

        fn walk_files(
            ws_root: &Path,
            dir: &Path,
            depth: usize,
            needle: &str,
            scanned: &mut usize,
            out: &mut Vec<(u8, String)>,
        ) {
            if depth > 8 || *scanned >= MAX_FILE_INDEX_SCAN {
                return;
            }
            let Ok(rd) = std::fs::read_dir(dir) else {
                return;
            };
            let mut entries: Vec<std::fs::DirEntry> = rd.filter_map(|e| e.ok()).collect();
            entries.sort_by_key(|e| e.file_name().to_string_lossy().to_ascii_lowercase());

            for entry in entries {
                if *scanned >= MAX_FILE_INDEX_SCAN {
                    return;
                }
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if ft.is_symlink() {
                    continue;
                }
                let name = entry.file_name().to_string_lossy().into_owned();
                let path = entry.path();
                if ft.is_dir() {
                    if !should_skip_dir_name(&name)
                        && !name.eq_ignore_ascii_case(".ssh")
                        && !name.eq_ignore_ascii_case(".gnupg")
                    {
                        walk_files(ws_root, &path, depth + 1, needle, scanned, out);
                    }
                    continue;
                }
                if !ft.is_file() {
                    continue;
                }
                *scanned += 1;
                let Ok(rel) = resolve_workspace_path(
                    ws_root,
                    Some(&path.to_string_lossy()),
                    false,
                    AccessMode::Read,
                ) else {
                    continue;
                };
                if is_forbidden_reference_path(&rel.rel_posix) {
                    continue;
                }
                let rel_lower = rel.rel_posix.to_ascii_lowercase();
                let file_name_lower = rel_lower.rsplit('/').next().unwrap_or(&rel_lower);
                if needle.is_empty() {
                    out.push((0, rel.rel_posix));
                } else if file_name_lower.starts_with(needle) {
                    out.push((0, rel.rel_posix));
                } else if file_name_lower.contains(needle) {
                    out.push((1, rel.rel_posix));
                } else if rel_lower.contains(needle) {
                    out.push((2, rel.rel_posix));
                }
            }
        }

        walk_files(&root, &root, 0, &needle, &mut scanned, &mut candidates);
        candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.len().cmp(&b.1.len())).then_with(|| a.1.cmp(&b.1)));
        Ok(candidates
            .into_iter()
            .take(max_out)
            .map(|(_, path)| path)
            .collect())
    }

    fn resolve_referenced_file(&self, rel_path: &str) -> Result<(String, String), String> {
        self.resolve_referenced_file_in(None, rel_path)
    }

    fn resolve_referenced_file_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
    ) -> Result<(String, String), String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&root, rel_path)?;
        let resolved = resolve_workspace_path(&root, Some(rel_path), false, AccessMode::Read)?;
        if is_forbidden_reference_path(&resolved.rel_posix) {
            return Err(format!(
                "安全拦截：禁止通过 @文件 引用敏感或封存路径 ({})",
                resolved.rel_posix
            ));
        }
        let meta = std::fs::metadata(&resolved.full_path)
            .map_err(|e| format!("无法读取引用文件元数据 ({})：{e}", resolved.rel_posix))?;
        if !meta.is_file() {
            return Err(format!("引用目标不是普通文件：{}", resolved.rel_posix));
        }
        if meta.len() > MAX_READ_FILE_BYTES {
            return Err(format!(
                "引用文件体积超出 2 MiB 安全读取上限：{}",
                resolved.rel_posix
            ));
        }
        let bytes = std::fs::read(&resolved.full_path)
            .map_err(|e| format!("读取引用文件失败 ({})：{e}", resolved.rel_posix))?;
        if is_probably_binary(&bytes) {
            return Err(format!(
                "安全拒绝：无法以文本引用二进制文件 ({})",
                resolved.rel_posix
            ));
        }
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| format!("引用文件不是有效 UTF-8 文本 ({})", resolved.rel_posix))?;
        let clean = text.strip_prefix('\u{FEFF}').unwrap_or(text);
        let excerpt = if clean.len() <= MAX_REFERENCED_FILE_EXCERPT_BYTES {
            clean.to_string()
        } else {
            let mut end = MAX_REFERENCED_FILE_EXCERPT_BYTES;
            while end > 0 && !clean.is_char_boundary(end) {
                end -= 1;
            }
            format!("{}\n...[文件超过 16 KiB 摘录上限，已截断]", &clean[..end])
        };
        Ok((resolved.rel_posix, excerpt))
    }

    fn supports_workspace_auto(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
    ) -> bool {
        // Only workspace-scoped `file_edit` that has already passed `prepare_file_edit`
        // (path confinement, protected-path hard rejection, and SHA-256 optimistic lock)
        // is eligible for WorkspaceAuto. PowerShell `command_run` ALWAYS requires user approval.
        call.name == "file_edit"
            && prepared.requires_approval
            && prepared.approval_category.as_deref() == Some("file_edit")
            && self
                .resolve_call_workspace_root(call.workspace_root.as_deref())
                .is_ok()
    }

    fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
        matches!(
            tool_name,
            "workspace_list" | "workspace_search" | "file_read" | "sukit_context"
        )
    }

    fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
        Box::pin(async move {
            let root = self.resolve_call_workspace_root(call.workspace_root.as_deref())?;
            match call.name.as_str() {
                "workspace_list" => {
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let resolved =
                        resolve_workspace_path(&root, raw_path, true, AccessMode::Read)?;
                    if !resolved.full_path.exists() {
                        return Err(format!("目录不存在：{}", resolved.rel_posix));
                    }
                    Ok(PreparedAction {
                        verb: "浏览目录".into(),
                        target_label: resolved.rel_posix,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "workspace_search" => {
                    let query = call
                        .arguments
                        .get("query")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "workspace_search 缺少非空查询词 query".to_string())?;
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let resolved =
                        resolve_workspace_path(&root, raw_path, true, AccessMode::Read)?;
                    Ok(PreparedAction {
                        verb: "搜索代码".into(),
                        target_label: format!("`{query}` ({})", resolved.rel_posix),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "file_read" => {
                    let raw_path = call.arguments.get("path").and_then(Value::as_str);
                    let resolved =
                        resolve_workspace_path(&root, raw_path, false, AccessMode::Read)?;
                    if !resolved.full_path.is_file() {
                        return Err(format!("目标文件不存在：{}", resolved.rel_posix));
                    }
                    Ok(PreparedAction {
                        verb: "读取文件".into(),
                        target_label: resolved.rel_posix,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "sukit_context" => {
                    let topic = call
                        .arguments
                        .get("topic")
                        .and_then(Value::as_str)
                        .unwrap_or("overview");
                    let filter = call
                        .arguments
                        .get("component_filter")
                        .and_then(Value::as_str);
                    let label = match filter {
                        Some(f) if !f.trim().is_empty() => format!("{topic} · {}", f.trim()),
                        _ => topic.to_string(),
                    };
                    Ok(PreparedAction {
                        verb: "查阅 SuKit 规范".into(),
                        target_label: label,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "file_edit" => self.prepare_file_edit(&root, call),
                "sukit_check" => {
                    let project_path = call.arguments.get("project_path").and_then(Value::as_str);
                    if let Some(p) = project_path {
                        let _ = resolve_workspace_path(&root, Some(p), true, AccessMode::Read)?;
                    }
                    let label = project_path
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .unwrap_or_else(|| {
                            root.file_name()
                                .and_then(|n| n.to_str())
                                .unwrap_or("工作区")
                                .to_string()
                        });
                    Ok(PreparedAction {
                        verb: "SuKit 门禁检查".into(),
                        target_label: label,
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "command_run" => {
                    let command = call
                        .arguments
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_run 缺少非空命令参数 command".to_string())?;

                    let raw_cwd = call.arguments.get("cwd").and_then(Value::as_str);
                    let resolved_cwd =
                        resolve_workspace_path(&root, raw_cwd, true, AccessMode::Read)?;
                    if !resolved_cwd.full_path.is_dir() {
                        return Err(format!("命令工作目录不存在：{}", resolved_cwd.rel_posix));
                    }
                    check_command_cwd_safety(&resolved_cwd.full_path)?;
                    validate_command_safety(command, &resolved_cwd.full_path, &root)?;

                    let timeout_ms = call
                        .arguments
                        .get("timeout_ms")
                        .and_then(Value::as_u64)
                        .unwrap_or(60_000)
                        .clamp(1_000, 180_000);

                    self.cache_staged_command(
                        (call.turn_id.clone(), call.tool_call_id.clone()),
                        StagedCommandRun {
                            prepared_workspace_root: root.clone(),
                            resolved_cwd: resolved_cwd.full_path.clone(),
                            command: command.to_string(),
                            timeout_ms,
                        },
                    );

                    let short_cmd: String = command.chars().take(56).collect();
                    let target_label = if command.chars().count() > 56 {
                        format!("{short_cmd}…")
                    } else {
                        short_cmd
                    };
                    let digest = sha256_hex(
                        format!(
                            "{}\n{}\n{}",
                            resolved_cwd.full_path.to_string_lossy(),
                            command,
                            timeout_ms
                        )
                        .as_bytes(),
                    );

                    let (cmd_approval_category, cmd_scope_desc) =
                        derive_command_approval_scope(command, &resolved_cwd.rel_posix);

                    Ok(PreparedAction {
                        verb: "运行命令".into(),
                        target_label,
                        detail: Some(format!(
                            "目录: {} · 超时: {}s",
                            resolved_cwd.rel_posix,
                            timeout_ms / 1000
                        )),
                        requires_approval: true,
                        approval_category: Some(cmd_approval_category),
                        approval_title: Some("确认在工作区内运行命令".into()),
                        approval_steps: vec![
                            format!("执行目录：{}", strip_verbatim_prefix(&resolved_cwd.full_path)),
                            format!("超时限制：{} 秒（后台无窗口受管进程树）", timeout_ms / 1000),
                            format!("会话放行范围：{cmd_scope_desc}"),
                        ],
                        plan_digest: Some(digest),
                        diff_preview: Some(format!(
                            "# cwd: {}\n$ {command}",
                            resolved_cwd.rel_posix
                        )),
                    })
                }
                other => Err(format!("未知工具名称：{other}")),
            }
        })
    }

    fn execute<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        self.execute_inner(call, permit, cancel_rx, None)
    }

    fn execute_streaming<'a>(
        &'a self,
        call: &'a ToolCallRequest,
        permit: ExecutionPermit,
        cancel_rx: &'a mut watch::Receiver<bool>,
        on_output_chunk: Option<OutputChunkSink>,
    ) -> BoxToolFuture<'a, ToolExecutionOutput> {
        self.execute_inner(call, permit, cancel_rx, on_output_chunk)
    }

    fn take_edit_undo_token(&self, turn_id: &str, tool_call_id: &str) -> Option<String> {
        let mut guard = self.call_undo_tokens.lock().ok()?;
        let key = (turn_id.to_string(), tool_call_id.to_string());
        let (order, map) = &mut *guard;
        order.retain(|k| k != &key);
        map.remove(&key)
    }

    fn has_undo_token(&self, undo_token: &str) -> bool {
        self.undo_records
            .lock()
            .map(|g| g.1.contains_key(undo_token))
            .unwrap_or(false)
    }

    fn undo_file_edit(&self, undo_token: &str) -> Result<UndoEditResult, String> {
        self.undo_file_edit_in(None, undo_token)
    }

    fn undo_file_edit_in(
        &self,
        workspace_root: Option<&str>,
        undo_token: &str,
    ) -> Result<UndoEditResult, String> {
        let _exec_guard = self
            .undo_exec_lock
            .lock()
            .map_err(|_| "撤销执行串行锁异常".to_string())?;
        let current_root = self.resolve_call_workspace_root(workspace_root)?;
        let record = {
            let guard = self
                .undo_records
                .lock()
                .map_err(|_| "撤销快照存储锁异常".to_string())?;
            guard
                .1
                .get(undo_token)
                .cloned()
                .ok_or_else(|| {
                    "未找到对应的撤销快照（可能已撤销、超出近期保留上限或应用已重启）".to_string()
                })?
        };

        if current_root != record.prepared_workspace_root {
            return Err(
                "安全拒绝撤销：当前绑定的工作区与执行修改时的工作区不一致，请切回原工作区后再试"
                    .into(),
            );
        }

        let rechecked =
            resolve_workspace_path(&current_root, Some(&record.rel_posix), false, AccessMode::Write)?;
        if rechecked.full_path != record.full_path {
            return Err(format!(
                "安全拒绝撤销：目标文件真实物理路径已变化 ({})",
                record.rel_posix
            ));
        }
        if !rechecked.full_path.is_file() {
            return Err(format!(
                "安全拒绝撤销：文件 `{}` 已不存在，无法校验当前内容状态",
                record.rel_posix
            ));
        }

        let current_bytes = std::fs::read(&rechecked.full_path)
            .map_err(|e| format!("撤销前读取文件失败 ({})：{e}", record.rel_posix))?;
        let current_sha = sha256_hex(&current_bytes);
        if current_sha != record.new_sha256 {
            return Err(format!(
                "安全拒绝撤销：文件 `{}` 已被你或后续操作修改（当前 sha256 {} 与该次修改结果 {} 不一致），为防覆盖最新改动已中止撤销",
                record.rel_posix,
                safe_char_prefix(&current_sha, 12),
                safe_char_prefix(&record.new_sha256, 12)
            ));
        }

        let detail = if record.existed_before {
            let parent = rechecked
                .full_path
                .parent()
                .ok_or_else(|| "无法解析目标文件父目录".to_string())?;
            let tmp_name = format!(
                ".sudex-undo-{}-{}.tmp",
                std::process::id(),
                self.undo_seq.fetch_add(1, Ordering::Relaxed)
            );
            let tmp_path = parent.join(tmp_name);
            std::fs::write(&tmp_path, &record.old_bytes)
                .map_err(|e| format!("写入撤销临时文件失败 ({})：{e}", record.rel_posix))?;

            let mut renamed = false;
            let mut last_err = None;
            for attempt in 0..3 {
                match std::fs::rename(&tmp_path, &rechecked.full_path) {
                    Ok(()) => {
                        renamed = true;
                        break;
                    }
                    Err(err) => {
                        last_err = Some(err);
                        if attempt < 2 {
                            std::thread::sleep(Duration::from_millis(15 * (attempt as u64 + 1)));
                        }
                    }
                }
            }
            if !renamed {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!(
                    "原子恢复原文件失败 ({})：{}",
                    record.rel_posix,
                    last_err
                        .map(|e| e.to_string())
                        .unwrap_or_else(|| "未知 I/O 错误".into())
                ));
            }

            let verify_bytes = std::fs::read(&rechecked.full_path)
                .map_err(|e| format!("撤销后校验文件失败 ({})：{e}", record.rel_posix))?;
            if sha256_hex(&verify_bytes) != record.old_sha256 {
                return Err("撤销写回后 SHA-256 与原始快照不一致".into());
            }
            format!(
                "已恢复至原内容 sha256 {}",
                safe_char_prefix(&record.old_sha256, 12)
            )
        } else {
            std::fs::remove_file(&rechecked.full_path)
                .map_err(|e| format!("删除新建文件失败 ({})：{e}", record.rel_posix))?;
            "已删除本次新建的文件".to_string()
        };

        if let Ok(mut guard) = self.undo_records.lock() {
            let (order, map) = &mut *guard;
            order.retain(|t| t != undo_token);
            map.remove(undo_token);
        }

        Ok(UndoEditResult {
            file_path: record.rel_posix,
            detail,
        })
    }

    fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
        Box::pin(async { Ok(OperationState::Unknown) })
    }

    fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}

fn derive_command_approval_scope(command: &str, rel_cwd: &str) -> (String, String) {
    let trimmed = command.trim();
    let has_chaining_or_redirection = trimmed.chars().any(|c| {
        matches!(
            c,
            ';' | '|' | '&' | '>' | '<' | '`' | '\n' | '\r'
        )
    }) || trimmed.contains("$(");

    if has_chaining_or_redirection {
        let exact_hash = sha256_hex(format!("{rel_cwd}\n{trimmed}").as_bytes());
        return (
            format!("command_run:exact:{}", safe_char_prefix(&exact_hash, 24)),
            format!("仅限目录 `{rel_cwd}` 下完全相同的当前命令文本"),
        );
    }

    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let Some(first_raw) = tokens.first().copied() else {
        let exact_hash = sha256_hex(format!("{rel_cwd}\n{trimmed}").as_bytes());
        return (
            format!("command_run:exact:{}", safe_char_prefix(&exact_hash, 24)),
            format!("仅限目录 `{rel_cwd}` 下完全相同的当前命令文本"),
        );
    };

    let unquoted = first_raw.trim_matches(|c| c == '"' || c == '\'');
    let base = unquoted
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(unquoted)
        .to_ascii_lowercase();
    let prog = base
        .strip_suffix(".exe")
        .or_else(|| base.strip_suffix(".cmd"))
        .or_else(|| base.strip_suffix(".bat"))
        .or_else(|| base.strip_suffix(".ps1"))
        .unwrap_or(base.as_str());

    if prog.is_empty() || !prog.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        let exact_hash = sha256_hex(format!("{rel_cwd}\n{trimmed}").as_bytes());
        return (
            format!("command_run:exact:{}", safe_char_prefix(&exact_hash, 24)),
            format!("仅限目录 `{rel_cwd}` 下完全相同的当前命令文本"),
        );
    }

    let subcommand_clis = [
        "git", "cargo", "npm", "npx", "pnpm", "yarn", "python", "python3", "py", "uv", "pip",
        "go", "dotnet", "node", "rustup", "tauri",
    ];
    let mut family = prog.to_string();
    if subcommand_clis.contains(&prog) {
        if let Some(sub) = tokens
            .iter()
            .skip(1)
            .copied()
            .find(|t| !t.starts_with('-'))
        {
            let clean_sub = sub.trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase();
            if !clean_sub.is_empty()
                && clean_sub
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':')
            {
                family = format!("{prog} {clean_sub}");
                if matches!(prog, "npm" | "pnpm" | "yarn") && clean_sub == "run" {
                    if let Some(script_tok) = tokens
                        .iter()
                        .skip(2)
                        .copied()
                        .find(|t| !t.starts_with('-'))
                    {
                        let clean_script = script_tok
                            .trim_matches(|c| c == '"' || c == '\'')
                            .to_ascii_lowercase();
                        if !clean_script.is_empty()
                            && clean_script.chars().all(|c| {
                                c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':'
                            })
                        {
                            family = format!("{prog} run {clean_script}");
                        }
                    }
                }
            }
        }
    }

    (
        format!("command_run:family:{rel_cwd}:{family}"),
        format!("仅限目录 `{rel_cwd}` 下的 `{family}` 命令族（不含管道/链式或其他子命令）"),
    )
}

fn reject_lexical_symlinks_under_root(root_canonical: &Path, raw_rel: &str) -> Result<(), String> {
    let trimmed = raw_rel.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Ok(());
    }
    let root_plain = PathBuf::from(strip_verbatim_prefix(root_canonical));
    let candidate = Path::new(trimmed);
    let joined = if candidate.is_absolute() {
        PathBuf::from(strip_verbatim_prefix(candidate))
    } else {
        root_plain.join(candidate)
    };
    let mut norm_lex = PathBuf::new();
    for comp in joined.components() {
        match comp {
            std::path::Component::Prefix(p) => norm_lex.push(p.as_os_str()),
            std::path::Component::RootDir => norm_lex.push(comp.as_os_str()),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if !norm_lex.pop() {
                    return Ok(());
                }
            }
            std::path::Component::Normal(seg) => norm_lex.push(seg),
        }
    }
    if !path_guard::is_within_canonical_root(&norm_lex, &root_plain) {
        return Ok(());
    }
    let root_comp_count = root_plain.components().count();
    let mut cur = root_plain;
    for comp in norm_lex.components().skip(root_comp_count) {
        cur.push(comp.as_os_str());
        if let Ok(meta) = std::fs::symlink_metadata(&cur) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "安全拦截：禁止通过符号链接或目录联接引用工作区文件 ({trimmed})"
                ));
            }
        }
    }
    Ok(())
}

fn is_forbidden_reference_path(rel_posix: &str) -> bool {
    let segs: Vec<String> = rel_posix
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(|s| s.to_ascii_lowercase())
        .collect();
    if segs
        .iter()
        .any(|s| s == ".git" || s == ".ssh" || s == ".gnupg")
    {
        return true;
    }
    for win in segs.windows(2) {
        if win[0] == "target" && win[1] == "stable" {
            return true;
        }
    }
    if let Some(last) = segs.last() {
        if last.starts_with(".env") {
            return true;
        }
    }
    false
}

fn build_workspace_info(root_opt: Option<&Path>) -> WorkspaceInfo {
    let Some(root) = root_opt else {
        return WorkspaceInfo::default();
    };
    let clean_root = strip_verbatim_prefix(root);
    let display_name = root
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_string)
        .or_else(|| Some(clean_root.clone()));
    let is_git_repo = root.join(".git").exists()
        || root
            .parent()
            .is_some_and(|parent| parent.join(".git").exists());
    let has_sukit_skill = locate_sukit_skill(root).is_some();
    let has_sukit_checker = locate_sukit_checker(root).is_some();

    WorkspaceInfo {
        root_path: Some(clean_root),
        display_name,
        is_git_repo,
        has_sukit_skill,
        has_sukit_checker,
        recent_workspaces: Vec::new(),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    let sample_len = bytes.len().min(8192);
    bytes[..sample_len].contains(&0)
}

fn should_skip_dir_name(name: &str) -> bool {
    SKIPPED_HEAVY_DIRS
        .iter()
        .any(|skip| name.eq_ignore_ascii_case(skip))
}

fn execute_workspace_list(
    workspace_root: &Path,
    start_dir: &Path,
    max_depth: usize,
) -> Result<(String, usize), String> {
    if start_dir.is_file() {
        let rel = resolve_workspace_path(
            workspace_root,
            Some(&start_dir.to_string_lossy()),
            false,
            AccessMode::Read,
        )?;
        let len = std::fs::metadata(start_dir).map(|m| m.len()).unwrap_or(0);
        return Ok((format!("[file] {} ({len} B)", rel.rel_posix), 1));
    }

    let mut lines = Vec::new();
    let mut truncated = false;

    fn walk_dir(
        ws_root: &Path,
        dir: &Path,
        current_depth: usize,
        max_depth: usize,
        lines: &mut Vec<String>,
        truncated: &mut bool,
    ) {
        if current_depth > max_depth || *truncated {
            return;
        }
        let Ok(read_dir) = std::fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<std::fs::DirEntry> = read_dir.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| {
            let is_dir = e.file_type().map(|ft| ft.is_dir()).unwrap_or(false);
            (!is_dir, e.file_name().to_string_lossy().to_ascii_lowercase())
        });

        for entry in entries {
            if lines.len() >= MAX_LIST_ITEMS {
                *truncated = true;
                return;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if ft.is_dir() && should_skip_dir_name(&name) {
                continue;
            }
            let path = entry.path();
            let Ok(rel) = resolve_workspace_path(
                ws_root,
                Some(&path.to_string_lossy()),
                false,
                AccessMode::Read,
            ) else {
                continue;
            };

            if ft.is_dir() {
                lines.push(format!("[dir]  {}/", rel.rel_posix));
                if current_depth < max_depth {
                    walk_dir(ws_root, &path, current_depth + 1, max_depth, lines, truncated);
                }
            } else if ft.is_file() {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                lines.push(format!("[file] {} ({size} B)", rel.rel_posix));
            }
        }
    }

    walk_dir(workspace_root, start_dir, 1, max_depth, &mut lines, &mut truncated);
    let count = lines.len();
    let mut out = if lines.is_empty() {
        "(空目录或仅包含已忽略的构建/依赖目录)".to_string()
    } else {
        lines.join("\n")
    };
    if truncated {
        out.push_str(&format!("\n...[已达单次 {MAX_LIST_ITEMS} 项上限，可通过 path 指定具体子目录继续浏览]"));
    }
    Ok((out, count))
}

fn execute_workspace_search(
    workspace_root: &Path,
    target_path: &Path,
    query: &str,
    extensions: &[String],
    case_sensitive: bool,
    max_results: usize,
) -> Result<(String, usize, usize), String> {
    let mut files_scanned = 0usize;
    let mut matches_out: Vec<String> = Vec::new();
    let query_lower = query.to_lowercase();

    #[allow(clippy::too_many_arguments)]
    fn search_file(
        ws_root: &Path,
        file_path: &Path,
        query: &str,
        query_lower: &str,
        extensions: &[String],
        case_sensitive: bool,
        max_results: usize,
        files_scanned: &mut usize,
        matches_out: &mut Vec<String>,
    ) {
        if *files_scanned >= MAX_SEARCH_FILES_SCANNED || matches_out.len() >= max_results {
            return;
        }
        if !extensions.is_empty() {
            let ext = file_path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if !extensions.contains(&ext) {
                return;
            }
        }
        let Ok(meta) = std::fs::metadata(file_path) else {
            return;
        };
        if !meta.is_file() || meta.len() > MAX_SEARCH_FILE_BYTES {
            return;
        }
        let Ok(rel) = resolve_workspace_path(
            ws_root,
            Some(&file_path.to_string_lossy()),
            false,
            AccessMode::Read,
        ) else {
            return;
        };
        let Ok(bytes) = std::fs::read(file_path) else {
            return;
        };
        if is_probably_binary(&bytes) {
            return;
        }
        let Ok(content) = std::str::from_utf8(&bytes) else {
            return;
        };
        *files_scanned += 1;

        for (idx, line) in content.lines().enumerate() {
            let matched = if case_sensitive {
                line.contains(query)
            } else {
                line.to_lowercase().contains(query_lower)
            };
            if matched {
                let snippet: String = line.trim().chars().take(200).collect();
                matches_out.push(format!("{}:{}: {}", rel.rel_posix, idx + 1, snippet));
                if matches_out.len() >= max_results {
                    break;
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn walk_search(
        ws_root: &Path,
        dir: &Path,
        query: &str,
        query_lower: &str,
        extensions: &[String],
        case_sensitive: bool,
        max_results: usize,
        files_scanned: &mut usize,
        matches_out: &mut Vec<String>,
    ) {
        if *files_scanned >= MAX_SEARCH_FILES_SCANNED || matches_out.len() >= max_results {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<std::fs::DirEntry> = rd.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name().to_string_lossy().to_ascii_lowercase());

        for entry in entries {
            if *files_scanned >= MAX_SEARCH_FILES_SCANNED || matches_out.len() >= max_results {
                return;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if ft.is_dir() {
                if !should_skip_dir_name(&name) {
                    walk_search(
                        ws_root,
                        &path,
                        query,
                        query_lower,
                        extensions,
                        case_sensitive,
                        max_results,
                        files_scanned,
                        matches_out,
                    );
                }
            } else if ft.is_file() {
                search_file(
                    ws_root,
                    &path,
                    query,
                    query_lower,
                    extensions,
                    case_sensitive,
                    max_results,
                    files_scanned,
                    matches_out,
                );
            }
        }
    }

    if target_path.is_file() {
        search_file(
            workspace_root,
            target_path,
            query,
            &query_lower,
            extensions,
            case_sensitive,
            max_results,
            &mut files_scanned,
            &mut matches_out,
        );
    } else {
        walk_search(
            workspace_root,
            target_path,
            query,
            &query_lower,
            extensions,
            case_sensitive,
            max_results,
            &mut files_scanned,
            &mut matches_out,
        );
    }

    let hit_count = matches_out.len();
    let mut output = if matches_out.is_empty() {
        format!("未找到匹配 `{query}` 的结果（共扫描 {files_scanned} 个文件）")
    } else {
        matches_out.join("\n")
    };
    output.push_str(&format!(
        "\n---\n共扫描 {files_scanned} 个文本文件，返回 {hit_count} 条匹配"
    ));
    Ok((output, files_scanned, hit_count))
}

fn execute_file_read(
    full_path: &Path,
    rel_posix: &str,
    start_line: usize,
    end_line: Option<usize>,
) -> Result<(String, usize, String), String> {
    let meta =
        std::fs::metadata(full_path).map_err(|e| format!("读取文件元数据失败 ({rel_posix})：{e}"))?;
    if !meta.is_file() {
        return Err(format!("目标不是普通文件：{rel_posix}"));
    }
    if meta.len() > MAX_READ_FILE_BYTES {
        return Err(format!(
            "文件体积超出 2 MiB 安全读取上限 ({} bytes)：{rel_posix}",
            meta.len()
        ));
    }

    let bytes =
        std::fs::read(full_path).map_err(|e| format!("读取文件失败 ({rel_posix})：{e}"))?;
    if is_probably_binary(&bytes) {
        return Err(format!("安全拒绝：无法以文本模式读取二进制文件 ({rel_posix})"));
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| format!("文件编码非有效 UTF-8 ({rel_posix})"))?;

    let sha256 = sha256_hex(&bytes);
    let (has_bom, clean_text) = match text.strip_prefix('\u{FEFF}') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let line_ending = match (clean_text.contains("\r\n"), has_bom) {
        (true, true) => "CRLF (UTF-8 BOM)",
        (true, false) => "CRLF",
        (false, true) => "LF (UTF-8 BOM)",
        (false, false) => "LF",
    };

    let norm = clean_text.replace("\r\n", "\n");
    let raw_lines: Vec<&str> = if norm.is_empty() {
        Vec::new()
    } else {
        let mut v: Vec<&str> = norm.split('\n').collect();
        if norm.ends_with('\n') && !v.is_empty() {
            v.pop();
        }
        v
    };

    let total_lines = raw_lines.len();
    let effective_start = start_line.clamp(1, total_lines.max(1));
    let requested_end = end_line.unwrap_or(effective_start + MAX_READ_LINES - 1);
    let effective_end = requested_end
        .min(effective_start + MAX_READ_LINES - 1)
        .min(total_lines);

    let mut body_lines = Vec::new();
    if total_lines > 0 && effective_start <= effective_end {
        for line_no in effective_start..=effective_end {
            body_lines.push(format!("L{line_no}: {}", raw_lines[line_no - 1]));
        }
    }

    let header = format!(
        "path: {rel_posix}\nsha256: {sha256}\ntotal_lines: {total_lines}\nline_ending: {line_ending}\nshowing: L{effective_start}-L{effective_end}\n---\n"
    );
    let sha_prefix = safe_char_prefix(&sha256, 12);
    Ok((format!("{header}{}", body_lines.join("\n")), total_lines, sha_prefix))
}

fn safe_char_prefix(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

fn validate_command_safety(
    command: &str,
    resolved_cwd: &Path,
    _workspace_root: &Path,
) -> Result<(), String> {
    let lower = command.to_ascii_lowercase();
    let normalized_slashes = lower.replace('\\', "/");

    if normalized_slashes.contains("target/stable") {
        return Err(
            "安全拦截：严禁通过命令行覆盖、修改、删除或触碰封存目录 target/stable".into(),
        );
    }
    if lower.contains("git push --force")
        || lower.contains("git push -f")
        || lower.contains("git reset --hard")
        || lower.contains("git checkout --")
        || lower.contains("git clean -f")
    {
        return Err(
            "安全拦截：禁止通过工具执行破坏性 Git 历史改写或强制丢弃工作区改动命令".into(),
        );
    }
    for forbidden in [
        "format-volume",
        "diskpart",
        "stop-computer",
        "restart-computer",
        "cipher /w",
        "cmdkey",
    ] {
        if lower.contains(forbidden) {
            return Err(format!("安全拦截：禁止执行高危系统命令 `{forbidden}`"));
        }
    }

    let cwd_plain = PathBuf::from(strip_verbatim_prefix(resolved_cwd));

    // Tokenize command across shell delimiters, quotes, redirects, and assignments to inspect candidate path operands
    for raw_token in command.split(|ch: char| {
        ch.is_whitespace()
            || matches!(
                ch,
                '\'' | '"' | '`' | ';' | '|' | '&' | '(' | ')' | '{' | '}' | '<' | '>' | ',' | '='
            )
    }) {
        let tok = raw_token.trim();
        if tok.is_empty()
            || tok.starts_with("http://")
            || tok.starts_with("https://")
            || (tok.starts_with('-') && !tok.contains(['/', '\\']))
        {
            continue;
        }

        if tok.starts_with(r"\\") || tok.starts_with("//") {
            return Err(format!(
                "安全拦截：禁止在命令中引用外部 UNC 网络共享路径 ({tok})"
            ));
        }

        let tok_win = tok.replace('/', "\\");
        let tok_path = Path::new(&tok_win);
        let joined = if tok_path.is_absolute() {
            tok_path.to_path_buf()
        } else {
            cwd_plain.join(tok_path)
        };

        let mut norm_segments: Vec<String> = Vec::new();
        for comp in joined.components() {
            match comp {
                std::path::Component::CurDir => {}
                std::path::Component::ParentDir => {
                    let _ = norm_segments.pop();
                }
                std::path::Component::Normal(os) => {
                    norm_segments.push(os.to_string_lossy().to_ascii_lowercase());
                }
                _ => {}
            }
        }

        for win in norm_segments.windows(2) {
            if win[0] == "target" && win[1] == "stable" {
                return Err(format!(
                    "安全拦截：严禁通过命令行触碰封存目录 target/stable (命中路径段 `{tok}`)"
                ));
            }
        }
        if norm_segments
            .iter()
            .any(|seg| seg == ".ssh" || seg == ".gnupg")
        {
            return Err(format!(
                "安全拦截：严禁通过命令行访问 .ssh / .gnupg 敏感密钥目录 (`{tok}`)"
            ));
        }
        if norm_segments.iter().any(|seg| seg == ".git") {
            return Err(format!(
                "安全拦截：禁止通过命令行直接操作 .git 内部元数据目录 (`{tok}`)"
            ));
        }
        if let Some(last_seg) = norm_segments.last() {
            if last_seg.starts_with(".env") && last_seg != ".env.example" {
                return Err(format!(
                    "安全拦截：禁止通过命令行直接读写 .env 敏感环境变量文件 (`{tok}`)"
                ));
            }
        }
    }

    Ok(())
}

fn format_process_streams(stdout: &str, stderr: &str) -> String {
    let out_trim = stdout.trim_end();
    let err_trim = stderr.trim_end();
    match (!out_trim.is_empty(), !err_trim.is_empty()) {
        (true, true) => format!("--- stdout ---\n{out_trim}\n--- stderr ---\n{err_trim}"),
        (true, false) => out_trim.to_string(),
        (false, true) => format!("--- stderr ---\n{err_trim}"),
        (false, false) => "(无标准输出)".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_approval_scope_distinguishes_subcommands_cwds_and_compound_chains() {
        let (cat_test_a, desc_a) = derive_command_approval_scope("cargo test --workspace", ".");
        let (cat_test_b, _) = derive_command_approval_scope("cargo.exe test -p sudex-runtime", ".");
        let (cat_clean, _) = derive_command_approval_scope("cargo clean", ".");
        let (cat_other_cwd, _) = derive_command_approval_scope("cargo test", "packages/ui");
        let (cat_chained_1, desc_chain) =
            derive_command_approval_scope("cargo test; Remove-Item foo", ".");
        let (cat_chained_2, _) =
            derive_command_approval_scope("cargo test; Remove-Item bar", ".");
        let (cat_npm_build, _) = derive_command_approval_scope("npm.cmd run build", ".");
        let (cat_npm_verify, _) = derive_command_approval_scope("npm run verify", ".");

        assert_eq!(cat_test_a, "command_run:family:.:cargo test");
        assert_eq!(cat_test_a, cat_test_b);
        assert!(desc_a.contains("cargo test"));
        assert_ne!(cat_test_a, cat_clean, "cargo clean must not match cargo test approval");
        assert_ne!(cat_test_a, cat_other_cwd, "different cwd must require separate approval");
        assert!(cat_chained_1.starts_with("command_run:exact:"));
        assert!(desc_chain.contains("完全相同"));
        assert_ne!(cat_chained_1, cat_test_a);
        assert_ne!(cat_chained_1, cat_chained_2);
        assert_eq!(cat_npm_build, "command_run:family:.:npm run build");
        assert_ne!(cat_npm_build, cat_npm_verify);
    }
}
