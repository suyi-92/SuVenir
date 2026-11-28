pub mod bg_process;
pub mod diff;
pub mod execpolicy;
pub mod patch;
pub mod path_guard;
pub mod process;
pub mod sukit;
pub mod worktree;

use crate::bg_process::BackgroundProcessRegistry;
use crate::diff::generate_unified_diff;
use crate::execpolicy::{
    command_matches_allowed_prefix, extract_safe_command_prefix, normalize_prefix_rule,
};
use crate::patch::{stage_multi_patch, StagedMultiPatch, EMPTY_FILE_SHA256};
use crate::path_guard::{
    check_command_cwd_safety, resolve_workspace_path, strip_verbatim_prefix, AccessMode,
};
use crate::process::run_managed_process_streaming;
use crate::sukit::{
    build_sukit_context_output, execute_sukit_check, locate_sukit_checker, locate_sukit_skill,
};
use crate::worktree::{
    build_git_review_context as build_git_review_context_impl,
    cleanup_managed_worktree as cleanup_managed_worktree_impl,
    commit_git_changes as commit_git_changes_impl,
    create_managed_worktree as create_managed_worktree_impl, detect_git_repo_and_branch,
    inspect_git_working_tree as inspect_git_working_tree_impl,
    merge_managed_worktree as merge_managed_worktree_impl,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sudex_protocol::{
    BackgroundProcessInfo, FilePreviewLine, FilePreviewResult, GitCommitResult,
    GitWorkingTreeOverview, OperationState, PreviewFileApplyResult, WorkspaceInfo,
    WorktreeMergeOutcome,
};
use sudex_runtime::tools::{
    BoxToolFuture, ExecutionPermit, OutputChunkSink, PreparedAction, RecordedFileEdit,
    ToolCallRequest, ToolExecutionOutput, ToolProvider, ToolSpec, UndoEditResult,
    WorkspaceFileDigest,
};
use tokio::sync::watch;

const MAX_LIST_ITEMS: usize = 200;
const MAX_SEARCH_FILES_SCANNED: usize = 50_000;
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
    existed_after: bool,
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
    staged_patches:
        Mutex<(VecDeque<(String, String)>, HashMap<(String, String), StagedMultiPatch>)>,
    staged_commands:
        Mutex<(VecDeque<(String, String)>, HashMap<(String, String), StagedCommandRun>)>,
    bg_processes: BackgroundProcessRegistry,
    undo_records: Mutex<(VecDeque<String>, HashMap<String, Vec<UndoFileEditRecord>>)>,
    call_undo_tokens: Mutex<(VecDeque<(String, String)>, HashMap<(String, String), String>)>,
    call_ledger_entries:
        Mutex<(VecDeque<(String, String)>, HashMap<(String, String), Vec<RecordedFileEdit>>)>,
    path_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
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
            staged_patches: Mutex::new((VecDeque::new(), HashMap::new())),
            staged_commands: Mutex::new((VecDeque::new(), HashMap::new())),
            bg_processes: BackgroundProcessRegistry::new(),
            undo_records: Mutex::new((VecDeque::new(), HashMap::new())),
            call_undo_tokens: Mutex::new((VecDeque::new(), HashMap::new())),
            call_ledger_entries: Mutex::new((VecDeque::new(), HashMap::new())),
            path_locks: Mutex::new(HashMap::new()),
            undo_exec_lock: Mutex::new(()),
            undo_seq: AtomicU64::new(1),
        };
        if let Some(ws) = initial_workspace {
            let _ = provider.set_workspace_path(Some(ws));
        }
        provider
    }

    fn lock_for_path(&self, full_path: &Path) -> Arc<Mutex<()>> {
        let mut guard = self
            .path_locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.len() > 256 {
            guard.retain(|_, arc| Arc::strong_count(arc) > 1);
        }
        guard
            .entry(full_path.to_path_buf())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn atomic_write_bytes(&self, target: &Path, rel_posix: &str, bytes: &[u8]) -> Result<(), String> {
        let parent = target
            .parent()
            .ok_or_else(|| format!("无法解析目标文件父目录 ({rel_posix})"))?;
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("创建父目录失败 ({rel_posix})：{e}"))?;
        let tmp_name = format!(
            ".sudex-atomic-{}-{}.tmp",
            std::process::id(),
            self.undo_seq.fetch_add(1, Ordering::Relaxed)
        );
        let tmp_path = parent.join(tmp_name);
        {
            use std::io::Write;
            let mut file = std::fs::File::create(&tmp_path)
                .map_err(|e| format!("创建原子写临时文件失败 ({rel_posix})：{e}"))?;
            file.write_all(bytes)
                .map_err(|e| {
                    let _ = std::fs::remove_file(&tmp_path);
                    format!("写入原子写临时文件失败 ({rel_posix})：{e}")
                })?;
            let _ = file.sync_all();
        }
        let mut renamed = false;
        let mut last_err = None;
        for attempt in 0..3 {
            match std::fs::rename(&tmp_path, target) {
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
                "原子替换目标文件失败 ({rel_posix})：{}",
                last_err
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "未知 I/O 错误".into())
            ));
        }
        Ok(())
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

    fn cache_staged_patch(&self, key: (String, String), plan: StagedMultiPatch) {
        if let Ok(mut guard) = self.staged_patches.lock() {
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

    fn take_staged_patch(&self, key: &(String, String)) -> Option<StagedMultiPatch> {
        let mut guard = self.staged_patches.lock().ok()?;
        let (order, map) = &mut *guard;
        order.retain(|k| k != key);
        map.remove(key)
    }

    fn mint_undo_token(&self) -> String {
        let seq = self.undo_seq.fetch_add(1, Ordering::Relaxed);
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("undo-{ts}-{seq}")
    }

    fn record_undo_entries(
        &self,
        call_key: (String, String),
        items: Vec<(UndoFileEditRecord, Vec<u8>)>,
    ) -> String {
        let token = self.mint_undo_token();
        let mut undo_batch = Vec::with_capacity(items.len());
        let mut ledger_batch = Vec::with_capacity(items.len());

        for (entry, new_bytes) in items {
            ledger_batch.push(RecordedFileEdit {
                undo_token: token.clone(),
                file_path: entry.rel_posix.clone(),
                existed_before: entry.existed_before,
                existed_after: entry.existed_after,
                old_sha256: entry.old_sha256.clone(),
                new_sha256: entry.new_sha256.clone(),
                old_bytes: entry.old_bytes.clone(),
                new_bytes,
            });
            undo_batch.push(entry);
        }

        if let Ok(mut guard) = self.undo_records.lock() {
            let (order, map) = &mut *guard;
            if order.len() >= MAX_UNDO_RECORDS {
                if let Some(oldest) = order.pop_front() {
                    map.remove(&oldest);
                }
            }
            order.push_back(token.clone());
            map.insert(token.clone(), undo_batch);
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
            map.insert(call_key.clone(), token.clone());
        }

        if let Ok(mut guard) = self.call_ledger_entries.lock() {
            let (order, map) = &mut *guard;
            if !map.contains_key(&call_key) {
                if order.len() >= MAX_UNDO_RECORDS {
                    if let Some(oldest) = order.pop_front() {
                        map.remove(&oldest);
                    }
                }
                order.push_back(call_key.clone());
            }
            map.insert(call_key, ledger_batch);
        }

        token
    }

    fn record_undo_entry(
        &self,
        call_key: (String, String),
        entry: UndoFileEditRecord,
        new_bytes: Vec<u8>,
    ) -> String {
        self.record_undo_entries(call_key, vec![(entry, new_bytes)])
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
                    working = apply_edit_block_tiered(
                        &working,
                        &norm_old,
                        &norm_new,
                        idx + 1,
                        &resolved.rel_posix,
                    )?;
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

        let path_lock = self.lock_for_path(&rechecked.full_path);
        let _file_guard = path_lock
            .lock()
            .map_err(|_| format!("获取文件写入串行锁失败 ({})", staged.rel_posix))?;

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

        self.atomic_write_bytes(&rechecked.full_path, &staged.rel_posix, &staged.final_bytes)?;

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
                existed_after: true,
                old_sha256: staged.old_sha256.clone(),
                new_sha256: disk_new_sha.clone(),
                old_bytes: staged.old_bytes,
            },
            verify_bytes,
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

    fn prepare_apply_patch(
        &self,
        root: &Path,
        call: &ToolCallRequest,
    ) -> Result<PreparedAction, String> {
        let staged = stage_multi_patch(root, &call.arguments)?;
        let detail = format!(
            "涉及 {} 项路径变更 · +{} / -{} 行",
            staged.mutations.len(),
            staged.total_added,
            staged.total_removed
        );
        let mut steps = staged.summary_steps.clone();
        steps.push("提交前统一锁定全部目标路径并二次校验磁盘 SHA-256（All-or-Nothing 原子回滚保护）".into());
        let verb = staged.verb.clone();
        let target_label = staged.target_label.clone();
        let plan_digest = staged.plan_digest.clone();
        let diff_preview = staged.combined_diff.clone();

        self.cache_staged_patch((call.turn_id.clone(), call.tool_call_id.clone()), staged);

        Ok(PreparedAction {
            verb: verb.clone(),
            target_label: target_label.clone(),
            detail: Some(detail),
            requires_approval: true,
            approval_category: Some("file_edit".into()),
            approval_title: Some(format!("确认{} {}", verb, target_label)),
            approval_steps: steps,
            plan_digest: Some(plan_digest),
            diff_preview: Some(diff_preview),
        })
    }

    fn execute_apply_patch(
        &self,
        root: &Path,
        call: &ToolCallRequest,
        permit: &ExecutionPermit,
    ) -> Result<ToolExecutionOutput, String> {
        if permit.turn_id() != call.turn_id || permit.tool_call_id() != call.tool_call_id {
            return Err("安全拦截：ExecutionPermit 令牌与当前工具调用不匹配".into());
        }

        let staged = match self.take_staged_patch(&(call.turn_id.clone(), call.tool_call_id.clone()))
        {
            Some(s) => s,
            None => stage_multi_patch(root, &call.arguments)?,
        };

        if root != staged.prepared_workspace_root {
            return Err(
                "TOCTOU 工作区越界拦截：审批期间绑定的工作区根目录已切换，已中止批量补丁".into(),
            );
        }

        for m in &staged.mutations {
            reject_lexical_symlinks_under_root(root, &m.rel_posix)?;
            let rechecked =
                resolve_workspace_path(root, Some(&m.rel_posix), false, AccessMode::Write)?;
            if rechecked.full_path != m.full_path {
                return Err(format!(
                    "TOCTOU 路径漂移拦截：目标文件真实物理路径已变化 ({})",
                    m.rel_posix
                ));
            }
        }

        // Lock all involved paths in deterministic sorted order to prevent deadlocks
        let sorted_paths: BTreeSet<PathBuf> =
            staged.mutations.iter().map(|m| m.full_path.clone()).collect();
        let lock_arcs: Vec<Arc<Mutex<()>>> =
            sorted_paths.iter().map(|p| self.lock_for_path(p)).collect();
        let mut guards = Vec::with_capacity(lock_arcs.len());
        for arc in &lock_arcs {
            guards.push(
                arc.lock()
                    .map_err(|_| "获取多文件补丁串行写入锁失败".to_string())?,
            );
        }

        // Phase 1: Pre-flight TOCTOU verification across ALL files BEFORE touching disk
        for m in &staged.mutations {
            if m.existed_before {
                if !m.full_path.is_file() {
                    return Err(format!(
                        "TOCTOU 冲突拦截：等待审批期间目标文件 `{}` 已被外部移除，整批补丁未执行",
                        m.rel_posix
                    ));
                }
                let cur_bytes = std::fs::read(&m.full_path)
                    .map_err(|e| format!("补丁写入前重读 `{}` 失败：{e}", m.rel_posix))?;
                let cur_sha = sha256_hex(&cur_bytes);
                if !cur_sha.eq_ignore_ascii_case(&m.old_sha256) {
                    return Err(format!(
                        "TOCTOU 冲突拦截：文件 `{}` 已在外部被修改（准备阶段 sha256={}，当前 sha256={}），整批补丁已中止",
                        m.rel_posix,
                        safe_char_prefix(&m.old_sha256, 12),
                        safe_char_prefix(&cur_sha, 12)
                    ));
                }
            } else if m.full_path.exists() {
                return Err(format!(
                    "TOCTOU 冲突拦截：目标路径 `{}` 在审批期间已被新建，整批补丁已中止",
                    m.rel_posix
                ));
            }
        }

        // Phase 2: Execute mutations with automatic rollback on any mid-batch I/O failure
        let mut completed_count = 0usize;
        let mut batch_err: Option<String> = None;

        for (idx, m) in staged.mutations.iter().enumerate() {
            let step_res: Result<(), String> = if m.existed_after {
                self.atomic_write_bytes(&m.full_path, &m.rel_posix, &m.final_bytes)
                    .and_then(|()| {
                        let verify = std::fs::read(&m.full_path)
                            .map_err(|e| format!("写入后核对 `{}` 失败：{e}", m.rel_posix))?;
                        if !sha256_hex(&verify).eq_ignore_ascii_case(&m.new_sha256) {
                            Err(format!("`{}` 写入后 SHA-256 校验不一致", m.rel_posix))
                        } else {
                            Ok(())
                        }
                    })
            } else {
                std::fs::remove_file(&m.full_path)
                    .map_err(|e| format!("删除 `{}` 失败：{e}", m.rel_posix))
            };

            match step_res {
                Ok(()) => {
                    completed_count = idx + 1;
                }
                Err(e) => {
                    batch_err = Some(e);
                    break;
                }
            }
        }

        if let Some(err_msg) = batch_err {
            for prev in staged.mutations[..completed_count].iter().rev() {
                if prev.existed_before {
                    let _ = self.atomic_write_bytes(
                        &prev.full_path,
                        &prev.rel_posix,
                        &prev.old_bytes,
                    );
                } else if prev.full_path.is_file() {
                    let _ = std::fs::remove_file(&prev.full_path);
                }
            }
            return Err(format!(
                "批量补丁写入异常，已自动回滚前 {completed_count} 项修改：{err_msg}"
            ));
        }

        drop(guards);

        let mut undo_items = Vec::with_capacity(staged.mutations.len());
        let mut touched_paths = Vec::with_capacity(staged.mutations.len());
        for m in staged.mutations {
            touched_paths.push(json!({
                "path": m.rel_posix,
                "existedBefore": m.existed_before,
                "existedAfter": m.existed_after,
                "oldSha256": m.old_sha256,
                "newSha256": m.new_sha256,
            }));
            undo_items.push((
                UndoFileEditRecord {
                    prepared_workspace_root: staged.prepared_workspace_root.clone(),
                    full_path: m.full_path,
                    rel_posix: m.rel_posix,
                    existed_before: m.existed_before,
                    existed_after: m.existed_after,
                    old_sha256: m.old_sha256,
                    new_sha256: m.new_sha256,
                    old_bytes: m.old_bytes,
                },
                m.final_bytes,
            ));
        }

        let _undo_token = self.record_undo_entries(
            (call.turn_id.clone(), call.tool_call_id.clone()),
            undo_items,
        );

        let output_json = serde_json::to_string_pretty(&json!({
            "ok": true,
            "filesChanged": touched_paths.len(),
            "addedLines": staged.total_added,
            "removedLines": staged.total_removed,
            "changes": touched_paths,
        }))
        .unwrap_or_default();

        Ok(ToolExecutionOutput {
            operation_id: None,
            state: OperationState::Succeeded,
            output_text: output_json,
            detail: Some(format!(
                "已原子应用 {} 项变更（+{} / -{} 行）",
                touched_paths.len(),
                staged.total_added,
                staged.total_removed
            )),
            diff_preview: Some(staged.combined_diff),
            exit_code: Some(0),
            artifact_ref: Some(staged.target_label),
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
                        .or_else(|| call.arguments.get("caseSensitive"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let is_regex = call
                        .arguments
                        .get("is_regex")
                        .or_else(|| call.arguments.get("isRegex"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let glob_pattern = call
                        .arguments
                        .get("glob")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let context_lines = call
                        .arguments
                        .get("context_lines")
                        .or_else(|| call.arguments.get("contextLines"))
                        .and_then(Value::as_u64)
                        .unwrap_or(0)
                        .min(5) as usize;
                    let include_ignored = call
                        .arguments
                        .get("include_ignored")
                        .or_else(|| call.arguments.get("includeIgnored"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let max_results = call
                        .arguments
                        .get("max_results")
                        .or_else(|| call.arguments.get("maxResults"))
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
                            WorkspaceSearchOptions {
                                query: &query,
                                extensions: &extensions,
                                glob_pattern: glob_pattern.as_deref(),
                                case_sensitive,
                                is_regex,
                                context_lines,
                                include_ignored,
                                max_results,
                            },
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
                "apply_patch" => self.execute_apply_patch(&root, call, &permit),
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
                        "$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n{command}"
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
                "command_bg_start" => {
                    let command = call
                        .arguments
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_bg_start 缺少非空命令参数 command".to_string())?;
                    let label = call
                        .arguments
                        .get("label")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let raw_cwd = call.arguments.get("cwd").and_then(Value::as_str);
                    let resolved_cwd =
                        resolve_workspace_path(&root, raw_cwd, true, AccessMode::Read)?;
                    check_command_cwd_safety(&resolved_cwd.full_path)?;
                    validate_command_safety(command, &resolved_cwd.full_path, &root)?;

                    if let Some(staged_cmd) =
                        self.take_staged_command(&(call.turn_id.clone(), call.tool_call_id.clone()))
                    {
                        if staged_cmd.prepared_workspace_root != root {
                            return Err(
                                "TOCTOU 工作区越界拦截：审批期间绑定的工作区根目录已切换，已拒绝启动后台进程"
                                    .into(),
                            );
                        }
                        if staged_cmd.resolved_cwd != resolved_cwd.full_path
                            || staged_cmd.command != command
                        {
                            return Err(
                                "TOCTOU 参数漂移拦截：待启动后台进程参数与准备阶段不一致".into(),
                            );
                        }
                    }

                    let (output_text, exit_code, detail) = self
                        .bg_processes
                        .start_process(
                            &root,
                            &resolved_cwd.full_path,
                            &resolved_cwd.rel_posix,
                            command,
                            label,
                        )
                        .await?;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text,
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code: Some(exit_code),
                        artifact_ref: None,
                    })
                }
                "command_bg_poll" => {
                    let handle_id = call
                        .arguments
                        .get("handle_id")
                        .or_else(|| call.arguments.get("handleId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_bg_poll 缺少参数 handle_id".to_string())?;
                    let wait_ms = call
                        .arguments
                        .get("wait_ms")
                        .or_else(|| call.arguments.get("waitMs"))
                        .and_then(Value::as_u64)
                        .unwrap_or(200)
                        .min(5_000);
                    let (output_text, exit_code, detail) = self
                        .bg_processes
                        .poll_process(&root, handle_id, wait_ms, cancel_rx)
                        .await?;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text,
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code,
                        artifact_ref: None,
                    })
                }
                "command_bg_stop" => {
                    let handle_id = call
                        .arguments
                        .get("handle_id")
                        .or_else(|| call.arguments.get("handleId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_bg_stop 缺少参数 handle_id".to_string())?;
                    let (output_text, detail) =
                        self.bg_processes.stop_process(&root, handle_id).await?;
                    Ok(ToolExecutionOutput {
                        operation_id: None,
                        state: OperationState::Succeeded,
                        output_text,
                        detail: Some(detail),
                        diff_preview: None,
                        exit_code: Some(0),
                        artifact_ref: None,
                    })
                }
                other => Err(format!("未知工具名称：{other}")),
            }
        })
    }
}

fn build_referenced_directory_summary(
    ws_root: &Path,
    dir_full_path: &Path,
    norm_dir_with_slash: &str,
) -> Result<String, String> {
    const MAX_DIR_SUMMARY_ENTRIES: usize = 60;
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!(
        "[目录结构摘要: {norm_dir_with_slash}（遍历深度 ≤ 2，自动跳过构建缓存与敏感路径）]"
    ));

    let mut total_files = 0usize;
    let mut total_subdirs = 0usize;
    let mut truncated = false;

    let rd = std::fs::read_dir(dir_full_path)
        .map_err(|e| format!("读取引用目录失败 ({norm_dir_with_slash})：{e}"))?;
    let mut top_entries: Vec<std::fs::DirEntry> = rd.filter_map(|e| e.ok()).collect();
    top_entries.sort_by_key(|e| {
        let is_file = e.file_type().map(|ft| !ft.is_dir()).unwrap_or(true);
        (is_file, e.file_name().to_string_lossy().to_ascii_lowercase())
    });

    'outer: for entry in top_entries {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let entry_path = entry.path();
        if ft.is_dir() {
            if should_skip_dir_name(&name)
                || name.eq_ignore_ascii_case(".ssh")
                || name.eq_ignore_ascii_case(".gnupg")
            {
                continue;
            }
            let Ok(rel_sub) = resolve_workspace_path(
                ws_root,
                Some(&entry_path.to_string_lossy()),
                false,
                AccessMode::Read,
            ) else {
                continue;
            };
            if is_forbidden_reference_path(&rel_sub.rel_posix) {
                continue;
            }
            if lines.len() >= MAX_DIR_SUMMARY_ENTRIES + 1 {
                truncated = true;
                break;
            }
            total_subdirs += 1;
            lines.push(format!("- {name}/"));

            if let Ok(sub_rd) = std::fs::read_dir(&entry_path) {
                let mut child_entries: Vec<std::fs::DirEntry> =
                    sub_rd.filter_map(|e| e.ok()).collect();
                child_entries.sort_by_key(|e| {
                    let is_file = e.file_type().map(|t| !t.is_dir()).unwrap_or(true);
                    (is_file, e.file_name().to_string_lossy().to_ascii_lowercase())
                });
                for child in child_entries {
                    let Ok(cft) = child.file_type() else {
                        continue;
                    };
                    if cft.is_symlink() {
                        continue;
                    }
                    let cname = child.file_name().to_string_lossy().into_owned();
                    let cpath = child.path();
                    if cft.is_dir() {
                        if should_skip_dir_name(&cname)
                            || cname.eq_ignore_ascii_case(".ssh")
                            || cname.eq_ignore_ascii_case(".gnupg")
                        {
                            continue;
                        }
                        if lines.len() >= MAX_DIR_SUMMARY_ENTRIES + 1 {
                            truncated = true;
                            break 'outer;
                        }
                        total_subdirs += 1;
                        lines.push(format!("  - {cname}/"));
                    } else if cft.is_file() {
                        let Ok(rel_c) = resolve_workspace_path(
                            ws_root,
                            Some(&cpath.to_string_lossy()),
                            false,
                            AccessMode::Read,
                        ) else {
                            continue;
                        };
                        if is_forbidden_reference_path(&rel_c.rel_posix) {
                            continue;
                        }
                        if lines.len() >= MAX_DIR_SUMMARY_ENTRIES + 1 {
                            truncated = true;
                            break 'outer;
                        }
                        let sz = std::fs::metadata(&cpath).map(|m| m.len()).unwrap_or(0);
                        total_files += 1;
                        lines.push(format!("  - {cname} ({sz} B)"));
                    }
                }
            }
        } else if ft.is_file() {
            let Ok(rel_f) = resolve_workspace_path(
                ws_root,
                Some(&entry_path.to_string_lossy()),
                false,
                AccessMode::Read,
            ) else {
                continue;
            };
            if is_forbidden_reference_path(&rel_f.rel_posix) {
                continue;
            }
            if lines.len() >= MAX_DIR_SUMMARY_ENTRIES + 1 {
                truncated = true;
                break;
            }
            let sz = std::fs::metadata(&entry_path).map(|m| m.len()).unwrap_or(0);
            total_files += 1;
            lines.push(format!("- {name} ({sz} B)"));
        }
    }

    if total_files == 0 && total_subdirs == 0 {
        lines.push("（目录为空或无可展示普通源码条目）".into());
    } else {
        lines.push(format!(
            "[汇总：已列出 {total_subdirs} 个子目录、{total_files} 个文件{}；如需读取具体源码请调用 file_read]",
            if truncated { "（超出 60 项上限已截断）" } else { "" }
        ));
    }
    Ok(lines.join("\n"))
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
                let git_note = match (info.is_git_repo, info.git_branch.as_deref()) {
                    (true, Some(b)) => format!("Git 仓库 · 分支 {b}"),
                    (true, None) => "Git 仓库".to_string(),
                    (false, _) => "普通目录".to_string(),
                };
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
                     - 单文件精确编辑可先调用 `file_read` 获取 `sha256` 后调用 `file_edit`；涉及多文件同时增、删、改、重命名时优先使用单次原子工具 `apply_patch`（`*** Begin Patch` ... `*** End Patch`）。\n\
                     - 常规测试或构建使用 `command_run`；需持续驻留的本地服务或监听进程使用 `command_bg_start` / `command_bg_poll` / `command_bg_stop`，用毕及时停止。\n\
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
                description: "在工作区文本源码中按字面量或正则表达式检索（只读免审批，默认遵循 .gitignore，支持 glob 文件过滤、前后上下文行与截断原因回执）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "要检索的关键字、代码片段或正则表达式" },
                        "path": { "type": "string", "description": "限定子目录或文件路径（可选）" },
                        "glob": { "type": "string", "description": "可选 glob 文件路径过滤，如 \"*.tsx\" 或 \"packages/ui/**/*.ts\"" },
                        "extensions": { "type": "array", "items": { "type": "string" }, "description": "限定文件扩展名，例如 [\"tsx\", \"ts\", \"css\"]" },
                        "is_regex": { "type": "boolean", "description": "是否按正则表达式匹配，默认 false" },
                        "case_sensitive": { "type": "boolean", "description": "是否区分大小写，默认 false" },
                        "context_lines": { "type": "integer", "minimum": 0, "maximum": 5, "description": "每处命中附带的前后上下文行数 (0..=5)，默认 0" },
                        "include_ignored": { "type": "boolean", "description": "是否包含 .gitignore 忽略的普通文本文件，默认 false" },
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
                name: "apply_patch".into(),
                description: "在一个原子事务内对工作区多个文件执行新建、上下文局部修改、移动/重命名或删除（支持 `*** Begin Patch` ... `*** End Patch` V4A 补丁语法或结构化 `operations` 数组，含 4 级渐进模糊上下文匹配、自动回滚与全量可撤销账本）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "patch": {
                            "type": "string",
                            "description": "V4A 格式多文件补丁文本，以 `*** Begin Patch` 开头、`*** End Patch` 结尾，支持 `*** Add File: <path>`、`*** Update File: <path>`（可选 `*** Move to: <new_path>` 与 `@@` 上下文块）及 `*** Delete File: <path>`。"
                        },
                        "operations": {
                            "type": "array",
                            "description": "可选的结构化文件补丁操作数组（未传 `patch` 时使用）",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "op": { "type": "string", "enum": ["add", "update", "delete", "move"] },
                                    "path": { "type": "string" },
                                    "move_to": { "type": "string" },
                                    "content": { "type": "string" },
                                    "edits": {
                                        "type": "array",
                                        "items": {
                                            "type": "object",
                                            "properties": {
                                                "old_text": { "type": "string" },
                                                "new_text": { "type": "string" }
                                            },
                                            "required": ["old_text", "new_text"]
                                        }
                                    }
                                },
                                "required": ["op", "path"]
                            }
                        }
                    }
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
            ToolSpec {
                name: "command_bg_start".into(),
                description: "在工作区内启动受管无窗口后台驻留进程（如本地预览服务或 watcher），返回句柄 handleId（需用户审批，挂载 Windows Job Object 并在退出时自动清理）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "command": { "type": "string", "description": "要后台启动的 PowerShell 命令" },
                        "cwd": { "type": "string", "description": "相对工作区根目录的执行子目录（可选）" },
                        "label": { "type": "string", "description": "句柄简短说明标签（可选）" }
                    },
                    "required": ["command"]
                }),
            },
            ToolSpec {
                name: "command_bg_poll".into(),
                description: "只读轮询受管后台进程句柄状态与自上次读取以来的增量输出（免审批）。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "handle_id": { "type": "string", "description": "command_bg_start 返回的 handleId（如 bg-1）" },
                        "wait_ms": { "type": "integer", "minimum": 0, "maximum": 5000, "description": "无新输出时最长等待毫秒数 (0..=5000)，默认 200" }
                    },
                    "required": ["handle_id"]
                }),
            },
            ToolSpec {
                name: "command_bg_stop".into(),
                description: "终止当前工作区下的受管后台进程句柄并回收整棵子进程树。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "handle_id": { "type": "string", "description": "要停止的后台进程 handleId（如 bg-1）" }
                    },
                    "required": ["handle_id"]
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
                        if depth <= 4 {
                            if let Ok(rel_dir) = resolve_workspace_path(
                                ws_root,
                                Some(&path.to_string_lossy()),
                                false,
                                AccessMode::Read,
                            ) {
                                if !is_forbidden_reference_path(&rel_dir.rel_posix) {
                                    let dir_with_slash =
                                        format!("{}/", rel_dir.rel_posix.trim_end_matches('/'));
                                    let dir_lower = dir_with_slash.to_ascii_lowercase();
                                    let dir_name_lower = name.to_ascii_lowercase();
                                    let clean_needle = needle.trim_end_matches('/');
                                    if needle.is_empty() {
                                        if depth <= 1 {
                                            out.push((1, dir_with_slash));
                                        }
                                    } else if needle.ends_with('/') && dir_lower.starts_with(needle) {
                                        out.push((0, dir_with_slash));
                                    } else if !clean_needle.is_empty()
                                        && dir_name_lower == clean_needle
                                    {
                                        out.push((0, dir_with_slash));
                                    } else if !clean_needle.is_empty()
                                        && dir_name_lower.starts_with(clean_needle)
                                    {
                                        out.push((1, dir_with_slash));
                                    } else if dir_lower.contains(needle) {
                                        out.push((2, dir_with_slash));
                                    }
                                }
                            }
                        }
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
        let trimmed_rel = rel_path.trim().trim_end_matches(['/', '\\']);
        if trimmed_rel.is_empty() || trimmed_rel == "." {
            return Err("安全拦截：请指定工作区内的具体文件或子目录路径".into());
        }
        reject_lexical_symlinks_under_root(&root, trimmed_rel)?;
        let resolved = resolve_workspace_path(&root, Some(trimmed_rel), false, AccessMode::Read)?;
        if is_forbidden_reference_path(&resolved.rel_posix) {
            return Err(format!(
                "安全拦截：禁止通过 @文件 引用敏感或封存路径 ({})",
                resolved.rel_posix
            ));
        }
        let meta = std::fs::metadata(&resolved.full_path)
            .map_err(|e| format!("无法读取引用路径元数据 ({})：{e}", resolved.rel_posix))?;
        if meta.is_dir() {
            let norm_dir = format!("{}/", resolved.rel_posix.trim_end_matches('/'));
            let summary = build_referenced_directory_summary(&root, &resolved.full_path, &norm_dir)?;
            return Ok((norm_dir, summary));
        }
        if !meta.is_file() {
            return Err(format!("引用目标不是普通文件或子目录：{}", resolved.rel_posix));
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
        // Only workspace-scoped `file_edit` or `apply_patch` that has already passed prepare
        // (path confinement, protected-path hard rejection, and SHA-256 optimistic / TOCTOU lock)
        // is eligible for WorkspaceAuto. PowerShell `command_run` ALWAYS requires user approval.
        matches!(call.name.as_str(), "file_edit" | "apply_patch")
            && prepared.requires_approval
            && prepared.approval_category.as_deref() == Some("file_edit")
            && self
                .resolve_call_workspace_root(call.workspace_root.as_deref())
                .is_ok()
    }

    fn supports_full_access(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
    ) -> bool {
        if self.supports_workspace_auto(call, prepared) {
            return true;
        }
        // In FullAccess mode, workspace-confined `command_run` that has already passed
        // `validate_command_safety` (which hard-blocks `.git`, `.ssh`, `.env`, `target/stable`,
        // `git push --force`, `git reset --hard`, destructive `rm -rf`, UNC paths, etc.)
        // may execute automatically.
        matches!(call.name.as_str(), "command_run" | "command_bg_start")
            && prepared.requires_approval
            && self
                .resolve_call_workspace_root(call.workspace_root.as_deref())
                .is_ok()
    }

    fn is_read_only_tool_name(&self, tool_name: &str) -> bool {
        matches!(
            tool_name,
            "workspace_list"
                | "workspace_search"
                | "file_read"
                | "sukit_context"
                | "command_bg_poll"
        )
    }

    fn suggest_command_prefix(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
    ) -> Option<String> {
        if !matches!(call.name.as_str(), "command_run" | "command_bg_start")
            || !prepared.requires_approval
        {
            return None;
        }
        let cmd = call.arguments.get("command").and_then(Value::as_str)?;
        extract_safe_command_prefix(cmd)
    }

    fn matches_allowed_command_prefix(
        &self,
        call: &ToolCallRequest,
        prepared: &PreparedAction,
        allowed_prefixes: &[String],
    ) -> Option<String> {
        if !matches!(call.name.as_str(), "command_run" | "command_bg_start")
            || !prepared.requires_approval
            || allowed_prefixes.is_empty()
        {
            return None;
        }
        if self
            .resolve_call_workspace_root(call.workspace_root.as_deref())
            .is_err()
        {
            return None;
        }
        let cmd = call.arguments.get("command").and_then(Value::as_str)?;
        command_matches_allowed_prefix(cmd, allowed_prefixes)
    }

    fn create_managed_worktree(
        &self,
        repo_root: &str,
        worktree_parent_dir: &Path,
        slug: &str,
    ) -> Result<(String, String), String> {
        create_managed_worktree_impl(repo_root, worktree_parent_dir, slug)
    }

    fn cleanup_managed_worktree(
        &self,
        base_root: &str,
        worktree_path: &str,
        branch_name: &str,
    ) -> Result<bool, String> {
        cleanup_managed_worktree_impl(base_root, worktree_path, branch_name)
    }

    fn inspect_git_working_tree(
        &self,
        workspace_root: Option<&str>,
        worktree_branch: Option<&str>,
        worktree_base_root: Option<&str>,
    ) -> Result<GitWorkingTreeOverview, String> {
        let Ok(root) = self.resolve_call_workspace_root(workspace_root) else {
            return Ok(GitWorkingTreeOverview::default());
        };
        inspect_git_working_tree_impl(
            &strip_verbatim_prefix(&root),
            worktree_branch,
            worktree_base_root,
        )
    }

    fn build_git_review_context(&self, workspace_root: Option<&str>) -> Result<String, String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        build_git_review_context_impl(&strip_verbatim_prefix(&root))
    }

    fn commit_git_changes(
        &self,
        workspace_root: Option<&str>,
        paths: &[String],
        message: &str,
    ) -> Result<GitCommitResult, String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        commit_git_changes_impl(&strip_verbatim_prefix(&root), paths, message)
    }

    fn merge_managed_worktree(
        &self,
        base_root: &str,
        worktree_path: &str,
        branch_name: &str,
        commit_message: Option<&str>,
    ) -> Result<WorktreeMergeOutcome, String> {
        merge_managed_worktree_impl(base_root, worktree_path, branch_name, commit_message)
    }

    fn normalize_command_prefix_rule(&self, raw: &str) -> Result<String, String> {
        normalize_prefix_rule(raw).ok_or_else(|| {
            "仅支持单条无管道/无重定向/无破坏性参数的常规研发验证命令前缀（如 `cargo test`、`npm run verify`、`git status`、`python -m pytest`）".to_string()
        })
    }

    fn list_background_processes(
        &self,
        workspace_root: Option<&str>,
    ) -> Result<Vec<BackgroundProcessInfo>, String> {
        let Ok(root) = self.resolve_call_workspace_root(workspace_root) else {
            return Ok(Vec::new());
        };
        Ok(self.bg_processes.list_workspace_processes(&root))
    }

    fn stop_background_process<'a>(
        &'a self,
        workspace_root: Option<&'a str>,
        handle_id: &'a str,
    ) -> BoxToolFuture<'a, BackgroundProcessInfo> {
        Box::pin(async move {
            let root = self.resolve_call_workspace_root(workspace_root)?;
            self.bg_processes
                .stop_workspace_process(&root, handle_id)
                .await
        })
    }

    fn shutdown_background_processes(&self) {
        self.bg_processes.shutdown_all();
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
                    let is_regex = call
                        .arguments
                        .get("is_regex")
                        .or_else(|| call.arguments.get("isRegex"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if is_regex {
                        regex::RegexBuilder::new(query)
                            .size_limit(1 << 20)
                            .build()
                            .map_err(|e| format!("workspace_search 正则表达式语法无效：{e}"))?;
                    }
                    if let Some(g) = call.arguments.get("glob").and_then(Value::as_str) {
                        let g_trim = g.trim();
                        if !g_trim.is_empty() {
                            glob::Pattern::new(g_trim)
                                .map_err(|e| format!("workspace_search glob 模式无效：{e}"))?;
                        }
                    }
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
                "apply_patch" => self.prepare_apply_patch(&root, call),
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
                "command_bg_start" => {
                    let command = call
                        .arguments
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            "command_bg_start 缺少非空命令参数 command".to_string()
                        })?;
                    let raw_cwd = call.arguments.get("cwd").and_then(Value::as_str);
                    let resolved_cwd =
                        resolve_workspace_path(&root, raw_cwd, true, AccessMode::Read)?;
                    if !resolved_cwd.full_path.is_dir() {
                        return Err(format!("命令工作目录不存在：{}", resolved_cwd.rel_posix));
                    }
                    check_command_cwd_safety(&resolved_cwd.full_path)?;
                    validate_command_safety(command, &resolved_cwd.full_path, &root)?;

                    self.cache_staged_command(
                        (call.turn_id.clone(), call.tool_call_id.clone()),
                        StagedCommandRun {
                            prepared_workspace_root: root.clone(),
                            resolved_cwd: resolved_cwd.full_path.clone(),
                            command: command.to_string(),
                            timeout_ms: 0,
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
                            "bg\n{}\n{}",
                            resolved_cwd.full_path.to_string_lossy(),
                            command
                        )
                        .as_bytes(),
                    );
                    let (cmd_approval_category, cmd_scope_desc) =
                        derive_command_approval_scope(command, &resolved_cwd.rel_posix);

                    Ok(PreparedAction {
                        verb: "启动后台进程".into(),
                        target_label,
                        detail: Some(format!("目录: {} · 后台受管句柄", resolved_cwd.rel_posix)),
                        requires_approval: true,
                        approval_category: Some(format!("bg:{cmd_approval_category}")),
                        approval_title: Some("确认在工作区内启动受管后台进程".into()),
                        approval_steps: vec![
                            format!(
                                "执行目录：{}",
                                strip_verbatim_prefix(&resolved_cwd.full_path)
                            ),
                            "生命周期：挂载 Windows Job Object，支持随时停止并在退出时自动回收"
                                .into(),
                            format!("会话放行范围：{cmd_scope_desc}"),
                        ],
                        plan_digest: Some(digest),
                        diff_preview: Some(format!(
                            "# cwd: {} (background)\n$ {command}",
                            resolved_cwd.rel_posix
                        )),
                    })
                }
                "command_bg_poll" => {
                    let handle_id = call
                        .arguments
                        .get("handle_id")
                        .or_else(|| call.arguments.get("handleId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_bg_poll 缺少参数 handle_id".to_string())?;
                    Ok(PreparedAction {
                        verb: "读取后台输出".into(),
                        target_label: handle_id.to_string(),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
                    })
                }
                "command_bg_stop" => {
                    let handle_id = call
                        .arguments
                        .get("handle_id")
                        .or_else(|| call.arguments.get("handleId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| "command_bg_stop 缺少参数 handle_id".to_string())?;
                    Ok(PreparedAction {
                        verb: "停止后台进程".into(),
                        target_label: handle_id.to_string(),
                        detail: None,
                        requires_approval: false,
                        approval_category: None,
                        approval_title: None,
                        approval_steps: Vec::new(),
                        plan_digest: None,
                        diff_preview: None,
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
        let records = {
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
        if records.is_empty() {
            return Err("撤销快照为空".into());
        }

        // Pre-flight check all records in the batch BEFORE mutating disk
        let mut rechecked_paths = Vec::with_capacity(records.len());
        for record in &records {
            if current_root != record.prepared_workspace_root {
                return Err(
                    "安全拒绝撤销：当前绑定的工作区与执行修改时的工作区不一致，请切回原工作区后再试"
                        .into(),
                );
            }
            reject_lexical_symlinks_under_root(&current_root, &record.rel_posix)?;
            let rechecked = resolve_workspace_path(
                &current_root,
                Some(&record.rel_posix),
                false,
                AccessMode::Write,
            )?;
            if rechecked.full_path != record.full_path {
                return Err(format!(
                    "安全拒绝撤销：目标文件真实物理路径已变化 ({})",
                    record.rel_posix
                ));
            }
            if record.existed_after {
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
            } else if rechecked.full_path.exists() {
                return Err(format!(
                    "安全拒绝撤销：已删除路径 `{}` 下已被外部重新创建文件，为防覆盖已中止恢复",
                    record.rel_posix
                ));
            }
            rechecked_paths.push(rechecked.full_path);
        }

        // Restore in reverse order
        let mut labels = Vec::with_capacity(records.len());
        for (record, full_path) in records.iter().zip(rechecked_paths.iter()).rev() {
            let path_lock = self.lock_for_path(full_path);
            let _file_guard = path_lock
                .lock()
                .map_err(|_| format!("获取文件撤销锁失败 ({})", record.rel_posix))?;
            if record.existed_before {
                self.atomic_write_bytes(full_path, &record.rel_posix, &record.old_bytes)?;
                let verify_bytes = std::fs::read(full_path)
                    .map_err(|e| format!("撤销后校验文件失败 ({})：{e}", record.rel_posix))?;
                if sha256_hex(&verify_bytes) != record.old_sha256 {
                    return Err("撤销写回后 SHA-256 与原始快照不一致".into());
                }
            } else if full_path.is_file() {
                std::fs::remove_file(full_path)
                    .map_err(|e| format!("删除新建文件失败 ({})：{e}", record.rel_posix))?;
            }
            labels.push(record.rel_posix.clone());
        }
        labels.reverse();

        if let Ok(mut guard) = self.undo_records.lock() {
            let (order, map) = &mut *guard;
            order.retain(|t| t != undo_token);
            map.remove(undo_token);
        }

        let (file_path, detail) = if labels.len() == 1 {
            let r = &records[0];
            let d = if r.existed_before {
                format!(
                    "已恢复至原内容 sha256 {}",
                    safe_char_prefix(&r.old_sha256, 12)
                )
            } else {
                "已删除本次新建的文件".to_string()
            };
            (labels[0].clone(), d)
        } else {
            (
                labels.join("、"),
                format!("已原子恢复 {} 项文件变更", labels.len()),
            )
        };

        Ok(UndoEditResult { file_path, detail })
    }

    fn take_edit_ledger_entry(&self, turn_id: &str, tool_call_id: &str) -> Option<RecordedFileEdit> {
        self.take_edit_ledger_entries(turn_id, tool_call_id)
            .into_iter()
            .next()
    }

    fn take_edit_ledger_entries(
        &self,
        turn_id: &str,
        tool_call_id: &str,
    ) -> Vec<RecordedFileEdit> {
        let Ok(mut guard) = self.call_ledger_entries.lock() else {
            return Vec::new();
        };
        let key = (turn_id.to_string(), tool_call_id.to_string());
        let (order, map) = &mut *guard;
        order.retain(|k| k != &key);
        map.remove(&key).unwrap_or_default()
    }

    fn restore_file_bytes_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        expected_current_sha256: &str,
        existed_before: bool,
        target_bytes: &[u8],
        target_sha256: &str,
    ) -> Result<UndoEditResult, String> {
        self.restore_file_state_in(
            workspace_root,
            rel_path,
            true,
            expected_current_sha256,
            existed_before,
            target_bytes,
            target_sha256,
        )
    }

    fn restore_file_state_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        existed_currently: bool,
        expected_current_sha256: &str,
        existed_before: bool,
        target_bytes: &[u8],
        target_sha256: &str,
    ) -> Result<UndoEditResult, String> {
        let _exec_guard = self
            .undo_exec_lock
            .lock()
            .map_err(|_| "恢复执行串行锁异常".to_string())?;
        let current_root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&current_root, rel_path)?;
        let rechecked =
            resolve_workspace_path(&current_root, Some(rel_path), false, AccessMode::Write)?;

        let path_lock = self.lock_for_path(&rechecked.full_path);
        let _file_guard = path_lock
            .lock()
            .map_err(|_| format!("获取文件恢复锁失败 ({})", rechecked.rel_posix))?;

        if existed_currently {
            if !rechecked.full_path.is_file() {
                return Err(format!(
                    "安全拒绝回退：文件 `{}` 当前不存在，可能已被外部删除或移动",
                    rechecked.rel_posix
                ));
            }
            let current_bytes = std::fs::read(&rechecked.full_path)
                .map_err(|e| format!("回退前读取文件失败 ({})：{e}", rechecked.rel_posix))?;
            let current_sha = sha256_hex(&current_bytes);
            if !current_sha.eq_ignore_ascii_case(expected_current_sha256) {
                return Err(format!(
                    "安全拒绝回退：文件 `{}` 已被外部或后续操作修改（当前 sha256 {} 与账本最新摘要 {} 不一致），已中止回退以保护最新内容",
                    rechecked.rel_posix,
                    safe_char_prefix(&current_sha, 12),
                    safe_char_prefix(expected_current_sha256, 12)
                ));
            }
        } else if rechecked.full_path.exists() {
            return Err(format!(
                "安全拒绝回退：已删除路径 `{}` 下已被外部重新创建文件，已中止恢复以保护新内容",
                rechecked.rel_posix
            ));
        }

        let detail = if existed_before {
            self.atomic_write_bytes(&rechecked.full_path, &rechecked.rel_posix, target_bytes)?;
            let verify_bytes = std::fs::read(&rechecked.full_path)
                .map_err(|e| format!("回退后校验文件失败 ({})：{e}", rechecked.rel_posix))?;
            if !sha256_hex(&verify_bytes).eq_ignore_ascii_case(target_sha256) {
                return Err("回退写回后 SHA-256 与目标基线不一致".into());
            }
            format!(
                "已原子恢复至基线 sha256 {}",
                safe_char_prefix(target_sha256, 12)
            )
        } else {
            if rechecked.full_path.is_file() {
                std::fs::remove_file(&rechecked.full_path)
                    .map_err(|e| format!("删除新建文件失败 ({})：{e}", rechecked.rel_posix))?;
            }
            "已移除由会话新建的文件".to_string()
        };

        Ok(UndoEditResult {
            file_path: rechecked.rel_posix,
            detail,
        })
    }

    fn preview_file_apply_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        new_content: &str,
    ) -> Result<PreviewFileApplyResult, String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&root, rel_path)?;
        let resolved = resolve_workspace_path(&root, Some(rel_path), false, AccessMode::Write)?;

        let existed_before = resolved.full_path.exists();
        let (old_clean, base_sha256) = if existed_before {
            if !resolved.full_path.is_file() {
                return Err(format!("目标路径不是普通文件：{}", resolved.rel_posix));
            }
            let raw_bytes = std::fs::read(&resolved.full_path)
                .map_err(|e| format!("读取目标文件失败 ({})：{e}", resolved.rel_posix))?;
            if is_probably_binary(&raw_bytes) {
                return Err(format!(
                    "安全拒绝：目标路径为二进制文件 ({})",
                    resolved.rel_posix
                ));
            }
            let text = std::str::from_utf8(&raw_bytes)
                .map_err(|_| format!("目标文件不是有效 UTF-8 文本 ({})", resolved.rel_posix))?;
            let clean = text.strip_prefix('\u{FEFF}').unwrap_or(text);
            (clean.to_string(), sha256_hex(&raw_bytes))
        } else {
            (String::new(), EMPTY_FILE_SHA256.to_string())
        };

        let mut clean_new = new_content
            .strip_prefix('\u{FEFF}')
            .unwrap_or(new_content)
            .replace("\r\n", "\n");
        if !clean_new.is_empty() && !clean_new.ends_with('\n') {
            clean_new.push('\n');
        }
        let diff = generate_unified_diff(&resolved.rel_posix, &old_clean, &clean_new, 3);

        Ok(PreviewFileApplyResult {
            file_path: resolved.rel_posix,
            existed_before,
            added_lines: diff.added_lines as u32,
            removed_lines: diff.removed_lines as u32,
            unified_diff: diff.unified_diff,
            base_sha256,
        })
    }

    fn apply_file_content_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        new_content: &str,
        expected_base_sha256: Option<&str>,
    ) -> Result<(RecordedFileEdit, String, u32, u32), String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&root, rel_path)?;
        let resolved = resolve_workspace_path(&root, Some(rel_path), false, AccessMode::Write)?;

        let path_lock = self.lock_for_path(&resolved.full_path);
        let _file_guard = path_lock
            .lock()
            .map_err(|_| format!("获取文件写入锁失败 ({})", resolved.rel_posix))?;

        let existed_before = resolved.full_path.exists();
        let (old_bytes, old_sha256, old_clean, has_bom, uses_crlf) = if existed_before {
            if !resolved.full_path.is_file() {
                return Err(format!("目标路径不是普通文件：{}", resolved.rel_posix));
            }
            let raw_bytes = std::fs::read(&resolved.full_path)
                .map_err(|e| format!("读取目标文件失败 ({})：{e}", resolved.rel_posix))?;
            if is_probably_binary(&raw_bytes) {
                return Err(format!(
                    "安全拒绝：目标路径为二进制文件 ({})",
                    resolved.rel_posix
                ));
            }
            let text = std::str::from_utf8(&raw_bytes)
                .map_err(|_| format!("目标文件不是有效 UTF-8 文本 ({})", resolved.rel_posix))?;
            let actual_sha = sha256_hex(&raw_bytes);
            if let Some(exp) = expected_base_sha256.map(str::trim).filter(|s| !s.is_empty()) {
                if !exp.eq_ignore_ascii_case(&actual_sha) {
                    return Err(format!(
                        "TOCTOU 冲突拦截：预览期间文件 `{}` 已在外部被修改，请重新点击「预览并应用」核对最新差异",
                        resolved.rel_posix
                    ));
                }
            }
            let (bom, clean) = match text.strip_prefix('\u{FEFF}') {
                Some(s) => (true, s),
                None => (false, text),
            };
            let crlf = clean.contains("\r\n");
            let old_clean_owned = clean.to_string();
            (raw_bytes, actual_sha, old_clean_owned, bom, crlf)
        } else {
            if let Some(exp) = expected_base_sha256.map(str::trim).filter(|s| !s.is_empty()) {
                if !exp.eq_ignore_ascii_case(EMPTY_FILE_SHA256) {
                    return Err(format!(
                        "TOCTOU 冲突拦截：预览期间文件 `{}` 已被外部移除，请重新预览",
                        resolved.rel_posix
                    ));
                }
            }
            #[cfg(windows)]
            let default_crlf = true;
            #[cfg(not(windows))]
            let default_crlf = false;
            (
                Vec::new(),
                EMPTY_FILE_SHA256.to_string(),
                String::new(),
                false,
                default_crlf,
            )
        };

        let mut clean_new_lf = new_content
            .strip_prefix('\u{FEFF}')
            .unwrap_or(new_content)
            .replace("\r\n", "\n");
        if !clean_new_lf.is_empty() && !clean_new_lf.ends_with('\n') {
            clean_new_lf.push('\n');
        }
        let diff = generate_unified_diff(&resolved.rel_posix, &old_clean, &clean_new_lf, 3);
        let formatted_body = if uses_crlf {
            clean_new_lf.replace('\n', "\r\n")
        } else {
            clean_new_lf
        };
        let final_text = if has_bom {
            format!("\u{FEFF}{formatted_body}")
        } else {
            formatted_body
        };
        let final_bytes = final_text.as_bytes().to_vec();

        self.atomic_write_bytes(&resolved.full_path, &resolved.rel_posix, &final_bytes)?;
        let verify_bytes = std::fs::read(&resolved.full_path)
            .map_err(|e| format!("写入后核对文件失败 ({})：{e}", resolved.rel_posix))?;
        let new_sha256 = sha256_hex(&verify_bytes);

        let token = self.mint_undo_token();
        if let Ok(mut guard) = self.undo_records.lock() {
            let (order, map) = &mut *guard;
            if order.len() >= MAX_UNDO_RECORDS {
                if let Some(oldest) = order.pop_front() {
                    map.remove(&oldest);
                }
            }
            order.push_back(token.clone());
            map.insert(
                token.clone(),
                vec![UndoFileEditRecord {
                    prepared_workspace_root: root,
                    full_path: resolved.full_path,
                    rel_posix: resolved.rel_posix.clone(),
                    existed_before,
                    existed_after: true,
                    old_sha256: old_sha256.clone(),
                    new_sha256: new_sha256.clone(),
                    old_bytes: old_bytes.clone(),
                }],
            );
        }

        let rec = RecordedFileEdit {
            undo_token: token,
            file_path: resolved.rel_posix,
            existed_before,
            existed_after: true,
            old_sha256,
            new_sha256,
            old_bytes,
            new_bytes: verify_bytes,
        };

        Ok((
            rec,
            diff.unified_diff,
            diff.added_lines as u32,
            diff.removed_lines as u32,
        ))
    }

    fn inspect_workspace_file_sha256(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
    ) -> Result<Option<String>, String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&root, rel_path)?;
        let resolved = resolve_workspace_path(&root, Some(rel_path), false, AccessMode::Read)?;
        if !resolved.full_path.exists() {
            return Ok(None);
        }
        let meta = std::fs::metadata(&resolved.full_path)
            .map_err(|e| format!("读取文件元数据失败 ({})：{e}", resolved.rel_posix))?;
        if !meta.is_file() || meta.len() > MAX_READ_FILE_BYTES {
            return Ok(None);
        }
        let bytes = std::fs::read(&resolved.full_path)
            .map_err(|e| format!("读取文件校验摘要失败 ({})：{e}", resolved.rel_posix))?;
        Ok(Some(sha256_hex(&bytes)))
    }

    fn capture_workspace_dirty_digest(
        &self,
        workspace_root: Option<&str>,
    ) -> Option<BTreeMap<String, WorkspaceFileDigest>> {
        let root = self.resolve_call_workspace_root(workspace_root).ok()?;
        Some(capture_workspace_dirty_digest_impl(&root))
    }

    fn compute_unified_diff(
        &self,
        rel_path: &str,
        old_text: &str,
        new_text: &str,
    ) -> Option<(String, u32, u32)> {
        let summary = generate_unified_diff(rel_path, old_text, new_text, 3);
        Some((
            summary.unified_diff,
            summary.added_lines as u32,
            summary.removed_lines as u32,
        ))
    }

    fn read_file_preview_in(
        &self,
        workspace_root: Option<&str>,
        rel_path: &str,
        focus_line: Option<usize>,
        context_lines: usize,
    ) -> Result<FilePreviewResult, String> {
        let root = self.resolve_call_workspace_root(workspace_root)?;
        reject_lexical_symlinks_under_root(&root, rel_path)?;
        let resolved = resolve_workspace_path(&root, Some(rel_path), false, AccessMode::Read)?;
        if is_forbidden_reference_path(&resolved.rel_posix) {
            return Err(format!(
                "安全拦截：禁止预览敏感或封存路径 ({})",
                resolved.rel_posix
            ));
        }
        execute_file_preview(&resolved.full_path, &resolved.rel_posix, focus_line, context_lines)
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
    let (is_git_repo, git_branch) = detect_git_repo_and_branch(root);
    let has_sukit_skill = locate_sukit_skill(root).is_some();
    let has_sukit_checker = locate_sukit_checker(root).is_some();

    WorkspaceInfo {
        root_path: Some(clean_root),
        display_name,
        is_git_repo,
        git_branch,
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

fn split_logical_lines(text: &str) -> (Vec<&str>, bool) {
    if text.is_empty() {
        return (Vec::new(), false);
    }
    let had_trailing_nl = text.ends_with('\n');
    let mut lines: Vec<&str> = text.split('\n').collect();
    if had_trailing_nl && !lines.is_empty() {
        lines.pop();
    }
    (lines, had_trailing_nl)
}

fn leading_whitespace_prefix(line: &str) -> &str {
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    &line[..i]
}

fn find_nearest_candidate_lines(work_lines: &[&str], old_lines: &[&str]) -> Vec<usize> {
    let probes: Vec<String> = old_lines
        .iter()
        .map(|l| l.trim().to_lowercase())
        .filter(|l| l.len() >= 3)
        .take(6)
        .collect();
    if probes.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    for (idx, line) in work_lines.iter().enumerate() {
        let lt = line.trim().to_lowercase();
        if lt.is_empty() {
            continue;
        }
        let matched = probes.iter().any(|p| {
            let prefix10: String = p.chars().take(10).collect();
            lt.contains(p)
                || (prefix10.chars().count() >= 6 && lt.contains(&prefix10))
                || (lt.len() >= 6 && p.contains(&lt))
        });
        if matched {
            hits.push(idx + 1);
            if hits.len() >= 4 {
                break;
            }
        }
    }
    hits
}

fn apply_edit_block_tiered(
    working: &str,
    norm_old: &str,
    norm_new: &str,
    edit_no: usize,
    rel_posix: &str,
) -> Result<String, String> {
    // Tier 1: Exact substring match
    let exact_positions: Vec<usize> = working.match_indices(norm_old).map(|(pos, _)| pos).collect();
    if exact_positions.len() == 1 {
        return Ok(working.replacen(norm_old, norm_new, 1));
    }
    if exact_positions.len() > 1 {
        let line_locs: Vec<String> = exact_positions
            .iter()
            .take(5)
            .map(|&pos| {
                let ln = 1 + working[..pos].bytes().filter(|&b| b == b'\n').count();
                format!("L{ln}")
            })
            .collect();
        return Err(format!(
            "第 {edit_no} 处编辑的 old_text 在 {rel_posix} 中命中了 {} 处（位置：{}），请增加前后上下文行以确保唯一替换",
            exact_positions.len(),
            line_locs.join(", ")
        ));
    }

    let (work_lines, work_trailing_nl) = split_logical_lines(working);
    let (old_lines, _) = split_logical_lines(norm_old);
    let (new_lines, _) = split_logical_lines(norm_new);

    if !old_lines.is_empty() && old_lines.len() <= work_lines.len() {
        let win_len = old_lines.len();

        // Tier 2: Line-level trailing-whitespace-tolerant match
        let mut rtrim_hits = Vec::new();
        for start in 0..=(work_lines.len() - win_len) {
            if (0..win_len)
                .all(|k| work_lines[start + k].trim_end() == old_lines[k].trim_end())
            {
                rtrim_hits.push(start);
            }
        }
        if rtrim_hits.len() == 1 {
            let start = rtrim_hits[0];
            let mut merged: Vec<String> = Vec::with_capacity(work_lines.len() + new_lines.len());
            merged.extend(work_lines[..start].iter().map(|s| (*s).to_string()));
            merged.extend(new_lines.iter().map(|s| (*s).to_string()));
            merged.extend(work_lines[start + win_len..].iter().map(|s| (*s).to_string()));
            let mut out = merged.join("\n");
            if work_trailing_nl && !out.is_empty() {
                out.push('\n');
            }
            return Ok(out);
        }
        if rtrim_hits.len() > 1 {
            let locs: Vec<String> = rtrim_hits
                .iter()
                .take(5)
                .map(|&s| format!("L{}", s + 1))
                .collect();
            return Err(format!(
                "第 {edit_no} 处编辑的 old_text 在 {rel_posix} 中忽略行尾空白后命中了 {} 处（位置：{}），请补充前后上下文行",
                rtrim_hits.len(),
                locs.join(", ")
            ));
        }

        // Tier 3: Unique trimmed-indentation line match with relative indentation preservation
        if old_lines.iter().any(|l| !l.trim().is_empty()) {
            let mut trim_hits = Vec::new();
            for start in 0..=(work_lines.len() - win_len) {
                if (0..win_len).all(|k| work_lines[start + k].trim() == old_lines[k].trim()) {
                    trim_hits.push(start);
                }
            }
            if trim_hits.len() == 1 {
                let start = trim_hits[0];
                let anchor_offset = old_lines
                    .iter()
                    .position(|l| !l.trim().is_empty())
                    .unwrap_or(0);
                let old_lead = leading_whitespace_prefix(old_lines[anchor_offset]);
                let actual_lead = leading_whitespace_prefix(work_lines[start + anchor_offset]);

                let adjusted_new: Vec<String> = new_lines
                    .iter()
                    .map(|nl| {
                        if nl.trim().is_empty() {
                            String::new()
                        } else if old_lead == actual_lead {
                            (*nl).to_string()
                        } else if !old_lead.is_empty() && nl.starts_with(old_lead) {
                            format!("{actual_lead}{}", &nl[old_lead.len()..])
                        } else if old_lead.is_empty() && !actual_lead.is_empty() {
                            format!("{actual_lead}{nl}")
                        } else {
                            (*nl).to_string()
                        }
                    })
                    .collect();

                let mut merged: Vec<String> =
                    Vec::with_capacity(work_lines.len() + adjusted_new.len());
                merged.extend(work_lines[..start].iter().map(|s| (*s).to_string()));
                merged.extend(adjusted_new);
                merged.extend(work_lines[start + win_len..].iter().map(|s| (*s).to_string()));
                let mut out = merged.join("\n");
                if work_trailing_nl && !out.is_empty() {
                    out.push('\n');
                }
                return Ok(out);
            }
            if trim_hits.len() > 1 {
                let locs: Vec<String> = trim_hits
                    .iter()
                    .take(5)
                    .map(|&s| format!("L{}", s + 1))
                    .collect();
                return Err(format!(
                    "第 {edit_no} 处编辑的 old_text 在 {rel_posix} 中忽略缩进后存在 {} 处相似片段（位置：{}），请补充前后上下文行",
                    trim_hits.len(),
                    locs.join(", ")
                ));
            }
        }
    }

    let candidates = find_nearest_candidate_lines(&work_lines, &old_lines);
    let candidate_hint = if candidates.is_empty() {
        String::new()
    } else {
        let labels: Vec<String> = candidates.into_iter().map(|ln| format!("L{ln}")).collect();
        format!("；最近似候选行：{}", labels.join(", "))
    };
    Err(format!(
        "第 {edit_no} 处编辑的 old_text 在 {rel_posix} 中未找到匹配（0 次命中{candidate_hint}），请调用 file_read 核对目标行最新内容"
    ))
}

struct GitignoreRule {
    negated: bool,
    dir_only: bool,
    anchored: bool,
    raw_body: String,
    pattern: Option<glob::Pattern>,
}

fn load_gitignore_rules(workspace_root: &Path, target_path: &Path) -> Vec<GitignoreRule> {
    let mut gitignore_files = vec![workspace_root.join(".gitignore")];
    if target_path.is_dir() && target_path != workspace_root {
        let sub = target_path.join(".gitignore");
        if sub.is_file() {
            gitignore_files.push(sub);
        }
    }
    let mut rules = Vec::new();
    for gf in gitignore_files {
        let Ok(content) = std::fs::read_to_string(&gf) else {
            continue;
        };
        for raw_line in content.lines() {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let (negated, rest) = match trimmed.strip_prefix('!') {
                Some(r) => (true, r.trim()),
                None => (false, trimmed),
            };
            if rest.is_empty() {
                continue;
            }
            let dir_only = rest.ends_with('/');
            let clean = rest.trim_end_matches('/');
            let anchored = clean.starts_with('/');
            let body = clean.trim_start_matches('/').to_string();
            if body.is_empty() {
                continue;
            }
            let pat = glob::Pattern::new(&body).ok();
            rules.push(GitignoreRule {
                negated,
                dir_only,
                anchored,
                raw_body: body,
                pattern: pat,
            });
        }
    }
    rules
}

fn is_ignored_by_rules(rel_posix: &str, is_dir: bool, rules: &[GitignoreRule]) -> bool {
    if rules.is_empty() || rel_posix.is_empty() || rel_posix == "." {
        return false;
    }
    let segs: Vec<&str> = rel_posix.split('/').filter(|s| !s.is_empty()).collect();
    if segs.is_empty() {
        return false;
    }
    let file_name = *segs.last().unwrap();
    let dir_segs = if is_dir {
        &segs[..]
    } else {
        &segs[..segs.len().saturating_sub(1)]
    };
    let mut ignored = false;
    for rule in rules {
        if rule.dir_only && dir_segs.is_empty() {
            continue;
        }
        let matched = if rule.anchored || rule.raw_body.contains('/') {
            if rule.dir_only && !is_dir {
                rel_posix.starts_with(&format!("{}/", rule.raw_body))
            } else if let Some(pat) = &rule.pattern {
                pat.matches(rel_posix)
                    || rel_posix.starts_with(&format!("{}/", rule.raw_body))
            } else {
                rel_posix == rule.raw_body
                    || rel_posix.starts_with(&format!("{}/", rule.raw_body))
            }
        } else if rule.dir_only {
            if let Some(pat) = &rule.pattern {
                dir_segs.iter().any(|seg| pat.matches(seg))
            } else {
                dir_segs.contains(&rule.raw_body.as_str())
            }
        } else if let Some(pat) = &rule.pattern {
            pat.matches(file_name) || segs.iter().any(|seg| pat.matches(seg))
        } else {
            file_name == rule.raw_body || segs.contains(&rule.raw_body.as_str())
        };
        if matched {
            ignored = !rule.negated;
        }
    }
    ignored
}

struct WorkspaceSearchOptions<'a> {
    query: &'a str,
    extensions: &'a [String],
    glob_pattern: Option<&'a str>,
    case_sensitive: bool,
    is_regex: bool,
    context_lines: usize,
    include_ignored: bool,
    max_results: usize,
}

fn execute_workspace_search(
    workspace_root: &Path,
    target_path: &Path,
    opts: WorkspaceSearchOptions<'_>,
) -> Result<(String, usize, usize), String> {
    let canon_ws = std::fs::canonicalize(workspace_root)
        .unwrap_or_else(|_| workspace_root.to_path_buf());
    let canon_target =
        std::fs::canonicalize(target_path).unwrap_or_else(|_| target_path.to_path_buf());
    let workspace_root = canon_ws.as_path();
    let target_path = canon_target.as_path();
    let compiled_regex = if opts.is_regex {
        Some(
            regex::RegexBuilder::new(opts.query)
                .case_insensitive(!opts.case_sensitive)
                .size_limit(1 << 20)
                .build()
                .map_err(|e| format!("正则表达式语法无效：{e}"))?,
        )
    } else {
        None
    };
    let compiled_glob = match opts.glob_pattern {
        Some(g) if !g.trim().is_empty() => Some(
            glob::Pattern::new(g.trim())
                .map_err(|e| format!("glob 过滤模式语法无效：{e}"))?,
        ),
        _ => None,
    };
    let gitignore_rules = if opts.include_ignored {
        Vec::new()
    } else {
        load_gitignore_rules(workspace_root, target_path)
    };

    let mut hit_scan_cap = false;
    let query_lower = opts.query.to_lowercase();

    #[allow(clippy::too_many_arguments)]
    fn collect_candidate_files(
        ws_root: &Path,
        dir_or_file: &Path,
        is_root_file: bool,
        opts: &WorkspaceSearchOptions<'_>,
        compiled_glob: Option<&glob::Pattern>,
        gitignore_rules: &[GitignoreRule],
        candidates: &mut Vec<(String, PathBuf)>,
        hit_scan_cap: &mut bool,
    ) {
        if candidates.len() >= MAX_SEARCH_FILES_SCANNED {
            *hit_scan_cap = true;
            return;
        }
        let check_single_file = |f_path: &Path,
                                 candidates: &mut Vec<(String, PathBuf)>,
                                 hit_scan_cap: &mut bool| {
            if candidates.len() >= MAX_SEARCH_FILES_SCANNED {
                *hit_scan_cap = true;
                return;
            }
            if !opts.extensions.is_empty() {
                let ext = f_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                if !opts.extensions.contains(&ext) {
                    return;
                }
            }
            let Ok(meta) = std::fs::metadata(f_path) else {
                return;
            };
            if !meta.is_file() || meta.len() > MAX_SEARCH_FILE_BYTES {
                return;
            }
            let Ok(rel) = resolve_workspace_path(
                ws_root,
                Some(&f_path.to_string_lossy()),
                false,
                AccessMode::Read,
            ) else {
                return;
            };
            if !opts.include_ignored && is_ignored_by_rules(&rel.rel_posix, false, gitignore_rules)
            {
                return;
            }
            if let Some(gpat) = compiled_glob {
                let fname = rel.rel_posix.rsplit('/').next().unwrap_or(&rel.rel_posix);
                let glob_str = gpat.as_str();
                let glob_ok = if glob_str.contains('/') {
                    gpat.matches(&rel.rel_posix)
                } else {
                    gpat.matches(fname) || gpat.matches(&rel.rel_posix)
                };
                if !glob_ok {
                    return;
                }
            }
            candidates.push((rel.rel_posix, f_path.to_path_buf()));
        };

        if is_root_file {
            check_single_file(dir_or_file, candidates, hit_scan_cap);
            return;
        }

        let Ok(rd) = std::fs::read_dir(dir_or_file) else {
            return;
        };
        let mut entries: Vec<std::fs::DirEntry> = rd.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name().to_string_lossy().to_ascii_lowercase());

        for entry in entries {
            if candidates.len() >= MAX_SEARCH_FILES_SCANNED {
                *hit_scan_cap = true;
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
                if should_skip_dir_name(&name) {
                    continue;
                }
                if !opts.include_ignored {
                    if let Ok(rel) = resolve_workspace_path(
                        ws_root,
                        Some(&path.to_string_lossy()),
                        true,
                        AccessMode::Read,
                    ) {
                        if is_ignored_by_rules(&rel.rel_posix, true, gitignore_rules) {
                            continue;
                        }
                    }
                }
                collect_candidate_files(
                    ws_root,
                    &path,
                    false,
                    opts,
                    compiled_glob,
                    gitignore_rules,
                    candidates,
                    hit_scan_cap,
                );
            } else if ft.is_file() {
                check_single_file(&path, candidates, hit_scan_cap);
            }
        }
    }

    struct FileScanOutcome {
        scanned_text_file: bool,
        hit_count: usize,
        lines_out: Vec<String>,
    }

    fn scan_single_file(
        rel_posix: &str,
        file_path: &Path,
        opts: &WorkspaceSearchOptions<'_>,
        compiled_regex: Option<&regex::Regex>,
        query_lower: &str,
        max_hits_for_file: usize,
    ) -> FileScanOutcome {
        use std::io::Read;
        let Ok(mut file) = std::fs::File::open(file_path) else {
            return FileScanOutcome {
                scanned_text_file: false,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        };
        let mut sniff = [0u8; 8192];
        let Ok(n_sniff) = file.read(&mut sniff) else {
            return FileScanOutcome {
                scanned_text_file: false,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        };
        if n_sniff == 0 {
            return FileScanOutcome {
                scanned_text_file: true,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        }
        if is_probably_binary(&sniff[..n_sniff]) {
            return FileScanOutcome {
                scanned_text_file: false,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        }
        let mut bytes = Vec::with_capacity(n_sniff + 4096);
        bytes.extend_from_slice(&sniff[..n_sniff]);
        if n_sniff == sniff.len() && file.read_to_end(&mut bytes).is_err() {
            return FileScanOutcome {
                scanned_text_file: false,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        }
        let Ok(content) = std::str::from_utf8(&bytes) else {
            return FileScanOutcome {
                scanned_text_file: false,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        };

        let all_lines: Vec<&str> = content.lines().collect();
        let mut matched_indices: Vec<usize> = Vec::new();
        for (idx, line) in all_lines.iter().enumerate() {
            let matched = if let Some(re) = compiled_regex {
                re.is_match(line)
            } else if opts.case_sensitive {
                line.contains(opts.query)
            } else {
                line.to_lowercase().contains(query_lower)
            };
            if matched {
                matched_indices.push(idx);
                if matched_indices.len() >= max_hits_for_file {
                    break;
                }
            }
        }
        if matched_indices.is_empty() {
            return FileScanOutcome {
                scanned_text_file: true,
                hit_count: 0,
                lines_out: Vec::new(),
            };
        }

        let mut lines_out = Vec::new();
        if opts.context_lines == 0 {
            for &idx in &matched_indices {
                let snippet: String = all_lines[idx].trim().chars().take(200).collect();
                lines_out.push(format!("{rel_posix}:{}: {snippet}", idx + 1));
            }
        } else {
            let matched_set: std::collections::HashSet<usize> =
                matched_indices.iter().copied().collect();
            let mut windows: Vec<(usize, usize)> = Vec::new();
            for &idx in &matched_indices {
                let s = idx.saturating_sub(opts.context_lines);
                let e = (idx + opts.context_lines).min(all_lines.len().saturating_sub(1));
                if let Some(last) = windows.last_mut() {
                    if s <= last.1 + 1 {
                        last.1 = last.1.max(e);
                        continue;
                    }
                }
                windows.push((s, e));
            }
            for (w_idx, (s, e)) in windows.into_iter().enumerate() {
                if w_idx > 0 {
                    lines_out.push("--".to_string());
                }
                for line_idx in s..=e {
                    let snippet: String =
                        all_lines[line_idx].trim_end().chars().take(200).collect();
                    if matched_set.contains(&line_idx) {
                        lines_out.push(format!("{rel_posix}:{}: {snippet}", line_idx + 1));
                    } else {
                        lines_out.push(format!("{rel_posix}:{}- {snippet}", line_idx + 1));
                    }
                }
            }
        }

        FileScanOutcome {
            scanned_text_file: true,
            hit_count: matched_indices.len(),
            lines_out,
        }
    }

    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    collect_candidate_files(
        workspace_root,
        target_path,
        target_path.is_file(),
        &opts,
        compiled_glob.as_ref(),
        &gitignore_rules,
        &mut candidates,
        &mut hit_scan_cap,
    );

    let mut files_scanned = 0usize;
    let mut total_hits = 0usize;
    let mut matches_out: Vec<String> = Vec::new();
    let mut hit_result_cap = false;

    if candidates.len() <= 32 {
        for (rel_posix, path) in &candidates {
            if total_hits >= opts.max_results {
                hit_result_cap = true;
                break;
            }
            let remain = opts.max_results - total_hits;
            let out = scan_single_file(
                rel_posix,
                path,
                &opts,
                compiled_regex.as_ref(),
                &query_lower,
                remain,
            );
            if out.scanned_text_file {
                files_scanned += 1;
            }
            if out.hit_count > 0 {
                total_hits += out.hit_count;
                matches_out.extend(out.lines_out);
                if total_hits >= opts.max_results {
                    hit_result_cap = true;
                    break;
                }
            }
        }
    } else {
        use std::sync::atomic::AtomicUsize;
        let worker_count = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4)
            .min(candidates.len());
        let next_idx = AtomicUsize::new(0);
        let approx_hits = AtomicUsize::new(0);
        let results: Mutex<Vec<(usize, FileScanOutcome)>> =
            Mutex::new(Vec::with_capacity(candidates.len()));
        let regex_ref = compiled_regex.as_ref();
        let query_lower_ref = query_lower.as_str();
        let opts_ref = &opts;
        let cand_slice = candidates.as_slice();

        std::thread::scope(|s| {
            for _ in 0..worker_count {
                s.spawn(|| {
                    let mut local_batch = Vec::new();
                    loop {
                        if approx_hits.load(Ordering::Relaxed) >= opts_ref.max_results.saturating_mul(2) {
                            break;
                        }
                        let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                        if idx >= cand_slice.len() {
                            break;
                        }
                        let (ref rel_posix, ref path) = cand_slice[idx];
                        let out = scan_single_file(
                            rel_posix,
                            path,
                            opts_ref,
                            regex_ref,
                            query_lower_ref,
                            opts_ref.max_results,
                        );
                        if out.hit_count > 0 {
                            approx_hits.fetch_add(out.hit_count, Ordering::Relaxed);
                        }
                        local_batch.push((idx, out));
                    }
                    if !local_batch.is_empty() {
                        if let Ok(mut guard) = results.lock() {
                            guard.extend(local_batch);
                        }
                    }
                });
            }
        });

        let mut collected = results.into_inner().unwrap_or_default();
        collected.sort_by_key(|(idx, _)| *idx);
        for (_, out) in collected {
            if total_hits >= opts.max_results {
                hit_result_cap = true;
                break;
            }
            if out.scanned_text_file {
                files_scanned += 1;
            }
            if out.hit_count > 0 {
                let remain = opts.max_results - total_hits;
                if out.hit_count <= remain {
                    total_hits += out.hit_count;
                    matches_out.extend(out.lines_out);
                } else {
                    if opts.context_lines == 0 {
                        matches_out.extend(out.lines_out.into_iter().take(remain));
                    } else {
                        matches_out.extend(out.lines_out);
                    }
                    total_hits = opts.max_results;
                    hit_result_cap = true;
                    break;
                }
            }
        }
    }

    let mut output = if matches_out.is_empty() {
        format!(
            "未找到匹配 `{}` 的结果（共扫描 {files_scanned} 个文件）",
            opts.query
        )
    } else {
        matches_out.join("\n")
    };
    output.push_str(&format!(
        "\n---\n共扫描 {files_scanned} 个文本文件，返回 {total_hits} 条匹配"
    ));
    if hit_scan_cap {
        output.push_str(&format!(
            "\n[截断原因: 已达单次扫描文件上限 {MAX_SEARCH_FILES_SCANNED}，请通过 path / glob / extensions 缩小检索范围]"
        ));
    } else if hit_result_cap {
        output.push_str(&format!(
            "\n[截断原因: 已达返回结果上限 {} 条，可缩小检索条件或调大 max_results]",
            opts.max_results
        ));
    }
    Ok((output, files_scanned, total_hits))
}

fn capture_workspace_dirty_digest_impl(root: &Path) -> BTreeMap<String, WorkspaceFileDigest> {
    let is_git = root.join(".git").exists()
        || root
            .parent()
            .is_some_and(|parent| parent.join(".git").exists());
    if is_git {
        let mut cmd = std::process::Command::new("git");
        cmd.args([
            "-C",
            &strip_verbatim_prefix(root),
            "status",
            "--porcelain=v1",
            "-uall",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                let mut map = BTreeMap::new();
                let text = String::from_utf8_lossy(&out.stdout);
                for line in text.lines().take(300) {
                    if line.len() < 4 {
                        continue;
                    }
                    let code = line[..2].trim().to_string();
                    let raw_rel = line[3..].trim();
                    let target_rel = match raw_rel.rsplit_once(" -> ") {
                        Some((_, after)) => after.trim().trim_matches('"'),
                        None => raw_rel.trim_matches('"'),
                    };
                    let Ok(resolved) =
                        resolve_workspace_path(root, Some(target_rel), false, AccessMode::Read)
                    else {
                        continue;
                    };
                    if is_forbidden_reference_path(&resolved.rel_posix) {
                        continue;
                    }
                    let sha256 = std::fs::metadata(&resolved.full_path)
                        .ok()
                        .filter(|m| m.is_file() && m.len() <= MAX_READ_FILE_BYTES)
                        .and_then(|_| std::fs::read(&resolved.full_path).ok())
                        .map(|b| sha256_hex(&b));
                    map.insert(
                        resolved.rel_posix,
                        WorkspaceFileDigest {
                            status_code: if code.is_empty() { "M".into() } else { code },
                            sha256,
                        },
                    );
                }
                return map;
            }
        }
    }

    // Bounded non-Git fallback so temporary / non-Git folders also detect shell-induced file mutations
    let mut map = BTreeMap::new();
    let mut scanned = 0usize;
    fn walk_non_git(
        ws_root: &Path,
        dir: &Path,
        depth: usize,
        scanned: &mut usize,
        out: &mut BTreeMap<String, WorkspaceFileDigest>,
    ) {
        if depth > 5 || *scanned >= 600 {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in rd.flatten() {
            if *scanned >= 600 {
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
                    && !name.starts_with(".sudex-atomic-")
                    && !name.eq_ignore_ascii_case(".ssh")
                    && !name.eq_ignore_ascii_case(".gnupg")
                {
                    walk_non_git(ws_root, &path, depth + 1, scanned, out);
                }
            } else if ft.is_file() && !name.starts_with(".sudex-atomic-") {
                let Ok(meta) = entry.metadata() else {
                    continue;
                };
                if meta.len() > MAX_SEARCH_FILE_BYTES {
                    continue;
                }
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
                let Ok(bytes) = std::fs::read(&path) else {
                    continue;
                };
                *scanned += 1;
                out.insert(
                    rel.rel_posix,
                    WorkspaceFileDigest {
                        status_code: "F".into(),
                        sha256: Some(sha256_hex(&bytes)),
                    },
                );
            }
        }
    }
    walk_non_git(root, root, 0, &mut scanned, &mut map);
    map
}

fn execute_file_preview(
    full_path: &Path,
    rel_posix: &str,
    focus_line: Option<usize>,
    context_lines: usize,
) -> Result<FilePreviewResult, String> {
    let meta =
        std::fs::metadata(full_path).map_err(|e| format!("读取预览文件元数据失败 ({rel_posix})：{e}"))?;
    if !meta.is_file() {
        return Err(format!("预览目标不是普通文件：{rel_posix}"));
    }
    if meta.len() > MAX_READ_FILE_BYTES {
        return Err(format!(
            "文件体积超出 2 MiB 预览上限 ({} bytes)：{rel_posix}",
            meta.len()
        ));
    }
    let bytes =
        std::fs::read(full_path).map_err(|e| format!("读取预览文件失败 ({rel_posix})：{e}"))?;
    if is_probably_binary(&bytes) {
        return Err(format!("无法以代码模式预览二进制文件 ({rel_posix})"));
    }
    let text = std::str::from_utf8(&bytes)
        .map_err(|_| format!("预览文件非有效 UTF-8 文本 ({rel_posix})"))?;
    let clean = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    let norm = clean.replace("\r\n", "\n");
    let (raw_lines, _) = split_logical_lines(&norm);
    let total_lines = raw_lines.len();
    if total_lines == 0 {
        return Ok(FilePreviewResult {
            path: rel_posix.to_string(),
            total_lines: 0,
            start_line: 1,
            end_line: 0,
            focus_line: None,
            lines: Vec::new(),
        });
    }

    let radius = context_lines.clamp(5, 80);
    let resolved_focus = focus_line.map(|ln| ln.clamp(1, total_lines));
    let (start_line, end_line) = match resolved_focus {
        Some(focus) => {
            let s = focus.saturating_sub(radius).max(1);
            let e = (focus + radius).min(total_lines);
            (s, e)
        }
        None => (1, total_lines.min(radius * 2)),
    };

    let mut lines = Vec::with_capacity(end_line.saturating_sub(start_line) + 1);
    for ln in start_line..=end_line {
        lines.push(FilePreviewLine {
            line_number: ln,
            text: raw_lines[ln - 1].to_string(),
        });
    }

    Ok(FilePreviewResult {
        path: rel_posix.to_string(),
        total_lines,
        start_line,
        end_line,
        focus_line: resolved_focus,
        lines,
    })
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

    struct ScopedTempDir(PathBuf);

    impl ScopedTempDir {
        fn new(tag: &str) -> Self {
            let unique = format!(
                "sudex-lt-{tag}-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            );
            let p = std::env::temp_dir().join(unique);
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for ScopedTempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn unified_diff_detects_eof_newline_changes_and_tiered_file_edit_preserves_indent() {
        let d_add_nl =
            crate::diff::generate_unified_diff("src/main.rs", "fn main() {}", "fn main() {}\n", 3);
        assert_eq!(d_add_nl.added_lines, 1);
        assert_eq!(d_add_nl.removed_lines, 1);
        assert!(
            d_add_nl.unified_diff.contains("\\ No newline at end of file"),
            "EOF newline addition must emit standard marker, got:\n{}",
            d_add_nl.unified_diff
        );

        let src = [
            "pub fn compute(flag: bool) -> i32 {   ",
            "    if flag {",
            "        let base = 10;",
            "        base + 1",
            "    } else {",
            "        0",
            "    }",
            "}",
            "",
        ]
        .join("\n");

        // Tier 2: trailing whitespace mismatch on line 1 (`{` without trailing 3 spaces)
        let after_t2 = apply_edit_block_tiered(
            &src,
            "pub fn compute(flag: bool) -> i32 {\n    if flag {",
            "pub fn compute(flag: bool) -> i32 {\n    if !flag {",
            1,
            "src/lib.rs",
        )
        .unwrap();
        assert!(after_t2.contains("    if !flag {"));

        // Tier 3: unindented block supplied by model -> matches uniquely & shifts relative indent by +8 spaces!
        let after_t3 = apply_edit_block_tiered(
            &src,
            "let base = 10;\nbase + 1",
            "let base = 40;\n\nbase + 2",
            1,
            "src/lib.rs",
        )
        .unwrap();
        assert!(
            after_t3.contains("        let base = 40;\n\n        base + 2"),
            "Tier 3 must preserve 8-space base indentation and keep blank lines clean:\n{after_t3}"
        );

        // Candidate line hint when old_text does not match
        let err = apply_edit_block_tiered(&src, "let base = 999;\nbase + 1", "0", 1, "src/lib.rs")
            .expect_err("mismatched line should fail with candidate line hint");
        assert!(
            err.contains("L3") || err.contains("L4"),
            "expected candidate line number hint in error, got: {err}"
        );
    }

    #[tokio::test]
    async fn atomic_file_edit_ledger_and_ripgrep_grade_workspace_search() {
        let dir = ScopedTempDir::new("edit-search");
        std::fs::create_dir_all(dir.path().join("src")).unwrap();
        std::fs::create_dir_all(dir.path().join("ignored_out")).unwrap();
        std::fs::write(dir.path().join(".gitignore"), "ignored_out/\n*.log\n").unwrap();
        std::fs::write(
            dir.path().join("src/alpha.rs"),
            "fn alpha_one() {}\nfn alpha_two() {\n    let target_val = 42;\n}\n",
        )
        .unwrap();
        std::fs::write(dir.path().join("src/notes.md"), "target_val in markdown\n").unwrap();
        std::fs::write(
            dir.path().join("ignored_out/gen.rs"),
            "fn alpha_ignored() { let target_val = 99; }\n",
        )
        .unwrap();

        let provider = LocalCodingToolProvider::new(Some(dir.path().to_path_buf()));

        // 1) Regex + glob + context_lines + .gitignore filtering
        let (out_filtered, scanned, hits) = execute_workspace_search(
            dir.path(),
            dir.path(),
            WorkspaceSearchOptions {
                query: r"target_val\s*=\s*\d+",
                is_regex: true,
                case_sensitive: true,
                glob_pattern: Some("*.rs"),
                extensions: &[],
                context_lines: 1,
                include_ignored: false,
                max_results: 20,
            },
        )
        .unwrap();
        assert_eq!(scanned, 1, ".gitignore + *.rs glob should scan only src/alpha.rs");
        assert_eq!(hits, 1);
        assert!(out_filtered.contains("src/alpha.rs:2- fn alpha_two() {"));
        assert!(out_filtered.contains("src/alpha.rs:3:     let target_val = 42;"));
        assert!(!out_filtered.contains("ignored_out"));

        // Truncation reason when max_results = 1 against 2 matches
        let (out_trunc, _, _) = execute_workspace_search(
            dir.path(),
            dir.path(),
            WorkspaceSearchOptions {
                query: "fn alpha_",
                is_regex: false,
                case_sensitive: false,
                glob_pattern: None,
                extensions: &[],
                context_lines: 0,
                include_ignored: false,
                max_results: 1,
            },
        )
        .unwrap();
        assert!(out_trunc.contains("[截断原因: 已达返回结果上限 1 条"));

        // 2) Atomic write + `restore_file_bytes_in` + `read_file_preview_in` + zero leftover temp files
        let alpha_path = dir.path().join("src/alpha.rs");
        let old_bytes = std::fs::read(&alpha_path).unwrap();
        let old_sha = sha256_hex(&old_bytes);
        let new_bytes = b"fn alpha_one() {}\nfn alpha_two() {\n    let target_val = 100;\n}\n";
        let new_sha = sha256_hex(new_bytes);
        provider
            .atomic_write_bytes(&alpha_path, "src/alpha.rs", new_bytes)
            .unwrap();

        let leftover_tmp = std::fs::read_dir(dir.path().join("src"))
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(".sudex-atomic-"));
        assert!(!leftover_tmp, "atomic rename must not leave temp files behind");

        let preview = provider
            .read_file_preview_in(
                Some(&dir.path().to_string_lossy()),
                "src/alpha.rs",
                Some(3),
                5,
            )
            .unwrap();
        assert_eq!(preview.focus_line, Some(3));
        assert!(preview
            .lines
            .iter()
            .any(|l| l.line_number == 3 && l.text.contains("100")));

        provider
            .restore_file_bytes_in(
                Some(&dir.path().to_string_lossy()),
                "src/alpha.rs",
                &new_sha,
                true,
                &old_bytes,
                &old_sha,
            )
            .unwrap();
        let restored = std::fs::read_to_string(&alpha_path).unwrap();
        assert!(restored.contains("let target_val = 42;"));
    }

    #[test]
    fn batch4_parallel_workspace_search_and_mixed_utf8_acp_process_decoding() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        // Create 64 source files (> 32 threshold) to exercise multi-threaded `std::thread::scope` pool
        for idx in 0..64 {
            let p = src.join(format!("mod_{idx:03}.rs"));
            let body = if idx % 10 == 0 {
                format!("pub fn target_needle_{idx:03}() -> usize {{ {idx} }}\n")
            } else {
                format!("pub fn helper_{idx:03}() -> usize {{ {idx} }}\n")
            };
            std::fs::write(&p, body).unwrap();
        }

        let (out, scanned, hits) = execute_workspace_search(
            dir.path(),
            dir.path(),
            WorkspaceSearchOptions {
                query: "target_needle_",
                is_regex: false,
                case_sensitive: true,
                glob_pattern: Some("*.rs"),
                extensions: &[],
                context_lines: 0,
                include_ignored: false,
                max_results: 50,
            },
        )
        .unwrap();
        assert_eq!(scanned, 64);
        assert_eq!(hits, 7);
        let match_lines: Vec<&str> = out
            .lines()
            .take_while(|l| !l.starts_with("---"))
            .collect();
        assert_eq!(match_lines.len(), 7);
        // Deterministic sorted file order (`mod_000.rs` .. `mod_060.rs`)
        assert!(match_lines[0].starts_with("src/mod_000.rs:1:"));
        assert!(match_lines[6].starts_with("src/mod_060.rs:1:"));

        // Mixed UTF-8 + non-UTF-8 line decoding never produces replacement character on valid UTF-8 lines
        let mut mixed = b"UTF8_LINE: \xE4\xB8\xAD\xE6\x96\x87\xE6\xAD\xA3\xE5\xB8\xB8\n".to_vec();
        // Append GBK/CP936 bytes for "测试" (`0xB2 0xE2 0xCA 0xD4`) + newline
        mixed.extend_from_slice(&[0xB2, 0xE2, 0xCA, 0xD4, b'\n']);
        let decoded = crate::process::decode_process_bytes_smart(&mixed);
        assert!(decoded.contains("UTF8_LINE: 中文正常"));
        #[cfg(windows)]
        assert!(
            !decoded.contains('\u{FFFD}'),
            "Windows ACP fallback must decode DBCS bytes without replacement characters: {decoded}"
        );
    }
}
