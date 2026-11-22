//! Bounded SQLite WAL storage for AI assistant conversations.
//! Persists only question/answer text, attachment metadata labels, sanitized tool
//! audit summaries, and bounded multi-agent task boards (schema v3) — never raw
//! terminal attachments, image Base64 payloads, live streaming previews, raw
//! command outputs, session info text, or API credentials.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::State;
use uuid::Uuid;

const DAY_MS: i64 = 86_400_000;
const BUDGET_BYTES: u64 = 32 * 1024 * 1024;
// Reserve headroom for WAL, SHM, and bounded transactions.
const DATABASE_BUDGET_BYTES: u64 = 28 * 1024 * 1024;
const PRUNE_TARGET_BYTES: u64 = 24 * 1024 * 1024;
const DEFAULT_RETENTION_DAYS: u32 = 30;
const MIN_RETENTION_DAYS: u32 = 1;
const MAX_RETENTION_DAYS: u32 = 365;
const MAX_SESSIONS: i64 = 200;
const MAX_TURNS_PER_SESSION: i64 = 100;
const MAX_LIST_LIMIT: usize = 200;
const MAX_TITLE_CHARS: usize = 60;
const MAX_LABEL_CHARS: usize = 160;
const MAX_QUESTION_BYTES: usize = 32 * 1024;
const MAX_ANSWER_BYTES: usize = 64 * 1024;
const MAX_DELETED_TOMBSTONES: usize = 512;
const MAX_TOOL_AUDITS_PER_TURN: usize = 24;
const MAX_AUDIT_ID_CHARS: usize = 128;
const MAX_AUDIT_SUMMARY_CHARS: usize = 240;
const MAX_AUDIT_COMMAND_CHARS: usize = 512;
const MAX_BOARD_PLAN_CHARS: usize = 160;
const MAX_BOARD_TASKS: usize = 8;
const MAX_SUBAGENT_TASK_ID_CHARS: usize = 64;
const MAX_SUBAGENT_TITLE_CHARS: usize = 80;
const MAX_SUBAGENT_HOST_ID_CHARS: usize = 128;
const MAX_SUBAGENT_HOST_NAME_CHARS: usize = 80;
const MAX_SUBAGENT_TOOL_STEPS: usize = 6;
const MAX_SUBAGENT_TOOL_STEP_CHARS: usize = 200;
const MAX_SUBAGENT_RESULT_CHARS: usize = 2_200;
const MAX_SUBAGENT_ERROR_CHARS: usize = 260;

#[derive(Default, Clone)]
pub struct AssistantHistory(Arc<Mutex<HistoryState>>);

#[derive(Default)]
struct HistoryState {
    path: Option<PathBuf>,
    store: Option<Store>,
    error: String,
    deleted_sessions: HashSet<Uuid>,
    deleted_order: VecDeque<Uuid>,
}

impl HistoryState {
    fn mark_deleted(&mut self, id: Uuid) {
        if self.deleted_sessions.insert(id) {
            if self.deleted_order.len() >= MAX_DELETED_TOMBSTONES {
                if let Some(oldest) = self.deleted_order.pop_front() {
                    self.deleted_sessions.remove(&oldest);
                }
            }
            self.deleted_order.push_back(id);
        }
    }
}

struct Store {
    connection: Connection,
    path: PathBuf,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatus {
    pub enabled: bool,
    pub retention_days: u32,
    pub session_count: u64,
    pub database_bytes: u64,
    pub budget_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HistorySettingsUpdate {
    pub enabled: bool,
    #[serde(default)]
    pub retention_days: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub profile_id: String,
    pub turn_count: u64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolAuditEntry {
    pub id: String,
    pub summary: String,
    pub tone: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredSubagentTask {
    pub task_id: String,
    pub title: String,
    pub role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_name: Option<String>,
    pub status: String,
    pub attempts: u32,
    #[serde(default)]
    pub tool_steps: Vec<String>,
    #[serde(default)]
    pub result_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredSubagentBoard {
    #[serde(default)]
    pub plan_summary: String,
    pub tasks: Vec<StoredSubagentTask>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredTurn {
    pub id: String,
    pub question: String,
    pub answer: String,
    pub outcome: String,
    pub truncated: bool,
    pub profile_id: String,
    pub profile_revision: String,
    pub attached_terminal: bool,
    pub attachment_kind: Option<String>,
    pub attachment_label: Option<String>,
    pub tool_audit: Vec<ToolAuditEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subagent_board: Option<StoredSubagentBoard>,
    pub created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    pub summary: SessionSummary,
    pub turns: Vec<StoredTurn>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordTurnInput {
    pub session_id: Uuid,
    pub turn_id: Uuid,
    #[serde(default)]
    pub title_hint: Option<String>,
    pub question: String,
    pub answer: String,
    pub outcome: String,
    #[serde(default)]
    pub truncated: bool,
    pub profile_id: Uuid,
    pub profile_revision: Uuid,
    #[serde(default)]
    pub attached_terminal: bool,
    #[serde(default)]
    pub attachment_kind: Option<String>,
    #[serde(default)]
    pub attachment_label: Option<String>,
    #[serde(default)]
    pub tool_audit: Vec<ToolAuditEntry>,
    #[serde(default)]
    pub subagent_board: Option<StoredSubagentBoard>,
}

fn failure(error: impl std::fmt::Display) -> String {
    format!("AI 会话历史存储失败，已保留原库。{error}")
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}

fn text_control(character: char) -> bool {
    character.is_control() && !matches!(character, '\n' | '\r' | '\t')
}

fn sanitize_multiline(raw: &str, max_bytes: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_bytes));
    for ch in raw.chars() {
        if text_control(ch) {
            continue;
        }
        let len = ch.len_utf8();
        if out.len() + len > max_bytes {
            break;
        }
        out.push(ch);
    }
    out
}

fn sanitize_single_line(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    let mut count = 0usize;
    for ch in raw.chars() {
        if ch.is_control() {
            if matches!(ch, '\n' | '\r' | '\t') && !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
            continue;
        }
        if pending_space {
            if count >= max_chars {
                break;
            }
            out.push(' ');
            count += 1;
            pending_space = false;
        }
        if count >= max_chars {
            break;
        }
        out.push(ch);
        count += 1;
    }
    out.trim().to_owned()
}

fn valid_outcome(value: &str) -> bool {
    matches!(value, "complete" | "stopped" | "failed")
}

fn valid_attachment_kind(value: &str) -> bool {
    matches!(value, "selection" | "tail" | "local-file" | "sftp-file" | "image")
}

fn valid_audit_tone(value: &str) -> bool {
    matches!(value, "neutral" | "success" | "warning")
}

fn valid_subagent_role(value: &str) -> bool {
    matches!(
        value,
        "host_inspector" | "knowledge_researcher" | "command_architect" | "mcp_specialist"
    )
}

fn normalize_subagent_status(value: &str) -> Result<&'static str, String> {
    match value {
        "completed" => Ok("completed"),
        "failed" => Ok("failed"),
        "cancelled" | "running" | "waiting_approval" => Ok("cancelled"),
        _ => Err("子智能体任务状态无效。".into()),
    }
}

fn sanitize_multiline_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    let mut out = String::new();
    let mut count = 0usize;
    let mut prev_cr = false;
    for ch in trimmed.chars() {
        if ch == '\r' {
            if count >= max_chars {
                break;
            }
            out.push('\n');
            count += 1;
            prev_cr = true;
            continue;
        }
        if ch == '\n' && prev_cr {
            prev_cr = false;
            continue;
        }
        prev_cr = false;
        if text_control(ch) {
            continue;
        }
        if count >= max_chars {
            break;
        }
        out.push(ch);
        count += 1;
    }
    out.trim().to_owned()
}

fn sanitize_subagent_board(
    board: Option<StoredSubagentBoard>,
) -> Result<Option<String>, String> {
    let Some(board) = board else {
        return Ok(None);
    };
    if board.tasks.is_empty() {
        return Ok(None);
    }
    let plan_summary = sanitize_single_line(&board.plan_summary, MAX_BOARD_PLAN_CHARS);
    let mut tasks = Vec::with_capacity(board.tasks.len().min(MAX_BOARD_TASKS));
    for task in board.tasks.into_iter().take(MAX_BOARD_TASKS) {
        if !valid_subagent_role(&task.role) {
            return Err("子智能体角色无效。".into());
        }
        let status = normalize_subagent_status(&task.status)?.to_owned();
        let task_id = sanitize_single_line(&task.task_id, MAX_SUBAGENT_TASK_ID_CHARS);
        let title = sanitize_single_line(&task.title, MAX_SUBAGENT_TITLE_CHARS);
        if task_id.is_empty() || title.is_empty() {
            return Err("子智能体任务标识或标题不能为空。".into());
        }
        let host_id = task
            .host_id
            .as_deref()
            .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_HOST_ID_CHARS))
            .filter(|value| !value.is_empty());
        let host_name = task
            .host_name
            .as_deref()
            .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_HOST_NAME_CHARS))
            .filter(|value| !value.is_empty());
        let attempts = task.attempts.clamp(1, 2);
        let tool_steps = task
            .tool_steps
            .into_iter()
            .take(64)
            .map(|step| sanitize_single_line(&step, MAX_SUBAGENT_TOOL_STEP_CHARS))
            .filter(|step| !step.is_empty())
            .take(MAX_SUBAGENT_TOOL_STEPS)
            .collect();
        let result_summary =
            sanitize_multiline_chars(&task.result_summary, MAX_SUBAGENT_RESULT_CHARS);
        let error = task
            .error
            .as_deref()
            .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_ERROR_CHARS))
            .filter(|value| !value.is_empty());
        tasks.push(StoredSubagentTask {
            task_id,
            title,
            role: task.role,
            host_id,
            host_name,
            status,
            attempts,
            tool_steps,
            result_summary,
            error,
        });
    }
    if tasks.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(&StoredSubagentBoard {
        plan_summary,
        tasks,
    })
    .map(Some)
    .map_err(|_| "无法编码多智能体任务看板摘要。".into())
}

fn decode_subagent_board(raw: Option<String>) -> Option<StoredSubagentBoard> {
    let raw = raw?;
    let parsed = serde_json::from_str::<StoredSubagentBoard>(&raw).ok()?;
    let plan_summary = sanitize_single_line(&parsed.plan_summary, MAX_BOARD_PLAN_CHARS);
    let tasks: Vec<StoredSubagentTask> = parsed
        .tasks
        .into_iter()
        .filter_map(|task| {
            if !valid_subagent_role(&task.role) {
                return None;
            }
            let status = normalize_subagent_status(&task.status).ok()?.to_owned();
            let task_id = sanitize_single_line(&task.task_id, MAX_SUBAGENT_TASK_ID_CHARS);
            let title = sanitize_single_line(&task.title, MAX_SUBAGENT_TITLE_CHARS);
            if task_id.is_empty() || title.is_empty() {
                return None;
            }
            let host_id = task
                .host_id
                .as_deref()
                .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_HOST_ID_CHARS))
                .filter(|value| !value.is_empty());
            let host_name = task
                .host_name
                .as_deref()
                .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_HOST_NAME_CHARS))
                .filter(|value| !value.is_empty());
            let attempts = task.attempts.clamp(1, 2);
            let tool_steps = task
                .tool_steps
                .into_iter()
                .take(64)
                .map(|step| sanitize_single_line(&step, MAX_SUBAGENT_TOOL_STEP_CHARS))
                .filter(|step| !step.is_empty())
                .take(MAX_SUBAGENT_TOOL_STEPS)
                .collect();
            let result_summary =
                sanitize_multiline_chars(&task.result_summary, MAX_SUBAGENT_RESULT_CHARS);
            let error = task
                .error
                .as_deref()
                .map(|raw| sanitize_single_line(raw, MAX_SUBAGENT_ERROR_CHARS))
                .filter(|value| !value.is_empty());
            Some(StoredSubagentTask {
                task_id,
                title,
                role: task.role,
                host_id,
                host_name,
                status,
                attempts,
                tool_steps,
                result_summary,
                error,
            })
        })
        .take(MAX_BOARD_TASKS)
        .collect();
    if tasks.is_empty() {
        None
    } else {
        Some(StoredSubagentBoard {
            plan_summary,
            tasks,
        })
    }
}

fn sanitize_tool_audit(entries: Vec<ToolAuditEntry>) -> Result<Option<String>, String> {
    if entries.is_empty() {
        return Ok(None);
    }
    let mut cleaned = Vec::with_capacity(entries.len().min(MAX_TOOL_AUDITS_PER_TURN));
    for entry in entries.into_iter().take(MAX_TOOL_AUDITS_PER_TURN) {
        if !valid_audit_tone(&entry.tone) {
            return Err("会话工具审计状态无效。".into());
        }
        let id = sanitize_single_line(&entry.id, MAX_AUDIT_ID_CHARS);
        let summary = sanitize_single_line(&entry.summary, MAX_AUDIT_SUMMARY_CHARS);
        if id.is_empty() || summary.is_empty() {
            continue;
        }
        let command = entry
            .command
            .as_deref()
            .map(|raw| sanitize_single_line(raw, MAX_AUDIT_COMMAND_CHARS))
            .filter(|value| !value.is_empty());
        cleaned.push(ToolAuditEntry {
            id,
            summary,
            tone: entry.tone,
            command,
        });
    }
    if cleaned.is_empty() {
        return Ok(None);
    }
    serde_json::to_string(&cleaned)
        .map(Some)
        .map_err(|_| "无法编码工具审计摘要。".into())
}

fn decode_tool_audit(raw: Option<String>) -> Vec<ToolAuditEntry> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<ToolAuditEntry>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .filter(|entry| {
            valid_audit_tone(&entry.tone)
                && !entry.id.trim().is_empty()
                && !entry.summary.trim().is_empty()
        })
        .take(MAX_TOOL_AUDITS_PER_TURN)
        .collect()
}

fn disk_bytes(path: &Path) -> u64 {
    let base = path.as_os_str();
    let mut wal = base.to_os_string();
    wal.push("-wal");
    let mut shm = base.to_os_string();
    shm.push("-shm");
    [path, Path::new(&wal), Path::new(&shm)]
        .into_iter()
        .map(|entry| std::fs::metadata(entry).map(|meta| meta.len()).unwrap_or(0))
        .sum()
}

impl AssistantHistory {
    pub fn configure(&self, path: Result<PathBuf, String>) {
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match path {
            Ok(path) => {
                state.path = Some(path.clone());
                match Store::open(path) {
                    Ok(store) => {
                        state.store = Some(store);
                        state.error.clear();
                    }
                    Err(error) => {
                        state.store = None;
                        state.error = error;
                    }
                }
            }
            Err(error) => {
                state.store = None;
                state.error = error;
            }
        }
    }

    fn access<T>(&self, action: impl FnOnce(&mut Store) -> Result<T, String>) -> Result<T, String> {
        let mut state = self.0.lock().map_err(failure)?;
        if state.store.is_none() {
            return Err(if state.error.is_empty() {
                "AI 会话历史尚未初始化。".into()
            } else {
                state.error.clone()
            });
        }
        let result = action(state.store.as_mut().unwrap());
        if let Err(error) = &result {
            state.error = error.clone();
        }
        result
    }

    fn record_turn_checked(&self, input: RecordTurnInput, clock: i64) -> Result<bool, String> {
        let mut state = self.0.lock().map_err(failure)?;
        if state.deleted_sessions.contains(&input.session_id) {
            return Ok(false);
        }
        if state.store.is_none() {
            return Err(if state.error.is_empty() {
                "AI 会话历史尚未初始化。".into()
            } else {
                state.error.clone()
            });
        }
        let result = state.store.as_mut().unwrap().record_turn(input, clock);
        if let Err(error) = &result {
            state.error = error.clone();
        }
        result
    }

    fn delete_checked(&self, session_id: Uuid) -> Result<(), String> {
        let mut state = self.0.lock().map_err(failure)?;
        if state.store.is_none() {
            return Err(if state.error.is_empty() {
                "AI 会话历史尚未初始化。".into()
            } else {
                state.error.clone()
            });
        }
        let result = state.store.as_mut().unwrap().delete(session_id);
        if result.is_ok() {
            state.mark_deleted(session_id);
        } else if let Err(error) = &result {
            state.error = error.clone();
        }
        result
    }

    fn clear_checked(&self) -> Result<(), String> {
        let mut state = self.0.lock().map_err(failure)?;
        if state.store.is_none() {
            return Err(if state.error.is_empty() {
                "AI 会话历史尚未初始化。".into()
            } else {
                state.error.clone()
            });
        }
        let existing_ids: Vec<Uuid> = state
            .store
            .as_ref()
            .unwrap()
            .session_ids()
            .unwrap_or_default();
        let result = state.store.as_mut().unwrap().clear();
        if result.is_ok() {
            for id in existing_ids {
                state.mark_deleted(id);
            }
        } else if let Err(error) = &result {
            state.error = error.clone();
        }
        result
    }

    fn retry(&self) -> Result<HistoryStatus, String> {
        let path = self
            .0
            .lock()
            .map_err(failure)?
            .path
            .clone()
            .ok_or("AI 会话历史目录不可用。")?;
        let store = Store::open(path)?;
        let status = store.status(now_ms())?;
        let mut state = self.0.lock().map_err(failure)?;
        state.store = Some(store);
        state.error.clear();
        Ok(status)
    }
}

impl Store {
    fn open(path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(failure)?;
        }
        let mut connection = Connection::open(&path).map_err(failure)?;
        connection
            .busy_timeout(Duration::from_secs(2))
            .map_err(failure)?;
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(failure)?;
        if !matches!(version, 0..=3) {
            return Err("AI 会话历史版本较新，已保留原库并停止写入。".into());
        }
        let existing_tables: i64 = connection
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                [],
                |row| row.get(0),
            )
            .map_err(failure)?;
        if version == 0 && existing_tables > 0 {
            return Err("AI 会话历史库格式无法识别，已保留原库。".into());
        }
        if version == 0 {
            connection
                .execute_batch("PRAGMA auto_vacuum=INCREMENTAL;")
                .map_err(failure)?;
        }
        connection
            .execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA synchronous=FULL;
                 PRAGMA journal_size_limit=8388608;
                 PRAGMA wal_autocheckpoint=1000;
                 PRAGMA foreign_keys=ON;",
            )
            .map_err(failure)?;
        let page_size: u64 = connection
            .pragma_query_value(None, "page_size", |row| row.get(0))
            .map_err(failure)?;
        connection
            .pragma_update(None, "max_page_count", DATABASE_BUDGET_BYTES / page_size)
            .map_err(failure)?;
        connection
            .execute_batch(
                "BEGIN IMMEDIATE;
                 CREATE TABLE IF NOT EXISTS settings (
                     id INTEGER PRIMARY KEY CHECK (id = 1),
                     enabled INTEGER NOT NULL,
                     retention_days INTEGER NOT NULL
                 );
                 INSERT OR IGNORE INTO settings (id, enabled, retention_days) VALUES (1, 1, 30);
                 CREATE TABLE IF NOT EXISTS sessions (
                     id TEXT PRIMARY KEY,
                     title TEXT NOT NULL,
                     profile_id TEXT NOT NULL,
                     created_at INTEGER NOT NULL,
                     updated_at INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS sessions_updated ON sessions(updated_at DESC);
                 CREATE TABLE IF NOT EXISTS turns (
                     id TEXT PRIMARY KEY,
                     session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                     seq INTEGER NOT NULL,
                     question TEXT NOT NULL,
                     answer TEXT NOT NULL,
                     outcome TEXT NOT NULL,
                     truncated INTEGER NOT NULL,
                     profile_id TEXT NOT NULL,
                     profile_revision TEXT NOT NULL,
                     attached_terminal INTEGER NOT NULL,
                     attachment_kind TEXT,
                     attachment_label TEXT,
                     tool_audit_json TEXT,
                     subagent_board_json TEXT,
                     created_at INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS turns_session_seq ON turns(session_id, seq ASC);
                 COMMIT;",
            )
            .map_err(failure)?;
        if version < 2 {
            let has_audit_col: i64 = connection
                .query_row(
                    "SELECT count(*) FROM pragma_table_info('turns') WHERE name = 'tool_audit_json'",
                    [],
                    |row| row.get(0),
                )
                .map_err(failure)?;
            let tx = connection.transaction().map_err(failure)?;
            if has_audit_col == 0 {
                tx.execute_batch("ALTER TABLE turns ADD COLUMN tool_audit_json TEXT;")
                    .map_err(failure)?;
            }
            tx.execute_batch("PRAGMA user_version=2;").map_err(failure)?;
            tx.commit().map_err(failure)?;
        }
        if version < 3 {
            let has_board_col: i64 = connection
                .query_row(
                    "SELECT count(*) FROM pragma_table_info('turns') WHERE name = 'subagent_board_json'",
                    [],
                    |row| row.get(0),
                )
                .map_err(failure)?;
            let tx = connection.transaction().map_err(failure)?;
            if has_board_col == 0 {
                tx.execute_batch("ALTER TABLE turns ADD COLUMN subagent_board_json TEXT;")
                    .map_err(failure)?;
            }
            tx.execute_batch("PRAGMA user_version=3;").map_err(failure)?;
            tx.commit().map_err(failure)?;
        }
        Ok(Self { connection, path })
    }

    fn settings(&self) -> Result<(bool, u32), String> {
        let (enabled, retention_days): (i64, i64) = self
            .connection
            .query_row(
                "SELECT enabled, retention_days FROM settings WHERE id = 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(failure)?
            .unwrap_or((1, DEFAULT_RETENTION_DAYS as i64));
        let days = retention_days.clamp(MIN_RETENTION_DAYS as i64, MAX_RETENTION_DAYS as i64) as u32;
        Ok((enabled != 0, days))
    }

    fn cutoff(&self, clock: i64, retention_days: u32) -> i64 {
        clock.saturating_sub(retention_days as i64 * DAY_MS)
    }

    fn status(&self, clock: i64) -> Result<HistoryStatus, String> {
        let (enabled, retention_days) = self.settings()?;
        let cutoff = self.cutoff(clock, retention_days);
        let session_count: i64 = self
            .connection
            .query_row(
                "SELECT count(*) FROM sessions WHERE updated_at >= ?1",
                params![cutoff],
                |row| row.get(0),
            )
            .map_err(failure)?;
        Ok(HistoryStatus {
            enabled,
            retention_days,
            session_count: session_count.max(0) as u64,
            database_bytes: disk_bytes(&self.path),
            budget_bytes: BUDGET_BYTES,
        })
    }

    fn update_settings(
        &mut self,
        update: HistorySettingsUpdate,
        clock: i64,
    ) -> Result<HistoryStatus, String> {
        let (_, current_days) = self.settings()?;
        let days = match update.retention_days {
            Some(days) if (MIN_RETENTION_DAYS..=MAX_RETENTION_DAYS).contains(&days) => days,
            Some(_) => {
                return Err(format!(
                    "保留天数须在 {MIN_RETENTION_DAYS}–{MAX_RETENTION_DAYS} 天之间。"
                ))
            }
            None => current_days,
        };
        let tx = self.connection.transaction().map_err(failure)?;
        tx.execute(
            "INSERT INTO settings (id, enabled, retention_days) VALUES (1, ?1, ?2)
             ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, retention_days = excluded.retention_days",
            params![i64::from(update.enabled), days as i64],
        )
        .map_err(failure)?;
        let cutoff = clock.saturating_sub(days as i64 * DAY_MS);
        tx.execute("DELETE FROM sessions WHERE updated_at < ?1", params![cutoff])
            .map_err(failure)?;
        tx.commit().map_err(failure)?;
        let _ = self.connection.execute_batch("PRAGMA incremental_vacuum(64);");
        self.status(clock)
    }

    fn list(&self, limit: usize, clock: i64) -> Result<Vec<SessionSummary>, String> {
        let (_, retention_days) = self.settings()?;
        let cutoff = self.cutoff(clock, retention_days);
        let limit = limit.clamp(1, MAX_LIST_LIMIT) as i64;
        let mut statement = self
            .connection
            .prepare(
                "SELECT s.id, s.title, s.profile_id, count(t.id) AS turn_count, s.created_at, s.updated_at
                 FROM sessions s
                 LEFT JOIN turns t ON t.session_id = s.id
                 WHERE s.updated_at >= ?1
                 GROUP BY s.id
                 ORDER BY s.updated_at DESC, s.created_at DESC
                 LIMIT ?2",
            )
            .map_err(failure)?;
        let rows = statement
            .query_map(params![cutoff, limit], |row| {
                Ok(SessionSummary {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    profile_id: row.get(2)?,
                    turn_count: row.get::<_, i64>(3)?.max(0) as u64,
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })
            .map_err(failure)?;
        let mut result = Vec::new();
        for row in rows {
            result.push(row.map_err(failure)?);
        }
        Ok(result)
    }

    fn get(&self, session_id: Uuid, clock: i64) -> Result<Option<SessionDetail>, String> {
        let (_, retention_days) = self.settings()?;
        let cutoff = self.cutoff(clock, retention_days);
        let id = session_id.to_string();
        let summary = self
            .connection
            .query_row(
                "SELECT s.id, s.title, s.profile_id, count(t.id), s.created_at, s.updated_at
                 FROM sessions s
                 LEFT JOIN turns t ON t.session_id = s.id
                 WHERE s.id = ?1 AND s.updated_at >= ?2
                 GROUP BY s.id",
                params![id, cutoff],
                |row| {
                    Ok(SessionSummary {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        profile_id: row.get(2)?,
                        turn_count: row.get::<_, i64>(3)?.max(0) as u64,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(failure)?;
        let Some(summary) = summary else {
            return Ok(None);
        };
        let mut statement = self
            .connection
            .prepare(
                "SELECT id, question, answer, outcome, truncated, profile_id, profile_revision,
                        attached_terminal, attachment_kind, attachment_label, tool_audit_json,
                        subagent_board_json, created_at
                 FROM turns
                 WHERE session_id = ?1
                 ORDER BY seq ASC",
            )
            .map_err(failure)?;
        let rows = statement
            .query_map(params![summary.id], |row| {
                Ok(StoredTurn {
                    id: row.get(0)?,
                    question: row.get(1)?,
                    answer: row.get(2)?,
                    outcome: row.get(3)?,
                    truncated: row.get::<_, i64>(4)? != 0,
                    profile_id: row.get(5)?,
                    profile_revision: row.get(6)?,
                    attached_terminal: row.get::<_, i64>(7)? != 0,
                    attachment_kind: row.get(8)?,
                    attachment_label: row.get(9)?,
                    tool_audit: decode_tool_audit(row.get(10)?),
                    subagent_board: decode_subagent_board(row.get(11)?),
                    created_at: row.get(12)?,
                })
            })
            .map_err(failure)?;
        let mut turns = Vec::new();
        for row in rows {
            turns.push(row.map_err(failure)?);
        }
        Ok(Some(SessionDetail { summary, turns }))
    }

    fn record_turn(&mut self, input: RecordTurnInput, clock: i64) -> Result<bool, String> {
        let (enabled, retention_days) = self.settings()?;
        if !enabled {
            return Ok(false);
        }
        if !valid_outcome(&input.outcome) {
            return Err("会话记录结果类型无效。".into());
        }
        let question = sanitize_multiline(&input.question, MAX_QUESTION_BYTES);
        if question.trim().is_empty() {
            return Err("会话记录问题不能为空。".into());
        }
        let answer = sanitize_multiline(&input.answer, MAX_ANSWER_BYTES);
        let (attachment_kind, attachment_label) = if input.attached_terminal {
            let kind = match input.attachment_kind.as_deref() {
                Some(kind) if valid_attachment_kind(kind) => Some(kind.to_owned()),
                None => None,
                Some(_) => return Err("会话附件类别无效。".into()),
            };
            let label = input
                .attachment_label
                .as_deref()
                .map(|raw| sanitize_single_line(raw, MAX_LABEL_CHARS))
                .filter(|value| !value.is_empty());
            (kind, label)
        } else {
            if input.attachment_kind.is_some() || input.attachment_label.is_some() {
                return Err("未附加终端时不能写入附件元数据。".into());
            }
            (None, None)
        };

        let tool_audit_json = sanitize_tool_audit(input.tool_audit)?;
        let subagent_board_json = sanitize_subagent_board(input.subagent_board)?;

        let session_id = input.session_id.to_string();
        let turn_id = input.turn_id.to_string();
        let profile_id = input.profile_id.to_string();
        let profile_revision = input.profile_revision.to_string();
        let title_source = input.title_hint.as_deref().unwrap_or(&question);
        let derived_title = sanitize_single_line(title_source, MAX_TITLE_CHARS);
        let title = if derived_title.is_empty() {
            "新对话".to_owned()
        } else {
            derived_title
        };
        let cutoff = self.cutoff(clock, retention_days);

        let tx = self.connection.transaction().map_err(failure)?;
        tx.execute("DELETE FROM sessions WHERE updated_at < ?1", params![cutoff])
            .map_err(failure)?;
        let existing: Option<i64> = tx
            .query_row(
                "SELECT 1 FROM sessions WHERE id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(failure)?;
        if existing.is_none() {
            tx.execute(
                "INSERT INTO sessions (id, title, profile_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![session_id, title, profile_id, clock],
            )
            .map_err(failure)?;
        } else {
            tx.execute(
                "UPDATE sessions SET profile_id = ?2, updated_at = ?3 WHERE id = ?1",
                params![session_id, profile_id, clock],
            )
            .map_err(failure)?;
        }
        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM turns WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .map_err(failure)?;
        tx.execute(
            "INSERT OR REPLACE INTO turns (
                 id, session_id, seq, question, answer, outcome, truncated,
                 profile_id, profile_revision, attached_terminal, attachment_kind, attachment_label,
                 tool_audit_json, subagent_board_json, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                turn_id,
                session_id,
                next_seq,
                question,
                answer,
                input.outcome,
                i64::from(input.truncated),
                profile_id,
                profile_revision,
                i64::from(input.attached_terminal),
                attachment_kind,
                attachment_label,
                tool_audit_json,
                subagent_board_json,
                clock,
            ],
        )
        .map_err(failure)?;
        // Cap turns inside a single session.
        tx.execute(
            "DELETE FROM turns
             WHERE session_id = ?1
               AND seq NOT IN (
                   SELECT seq FROM turns WHERE session_id = ?1 ORDER BY seq DESC LIMIT ?2
               )",
            params![session_id, MAX_TURNS_PER_SESSION],
        )
        .map_err(failure)?;
        // Cap total session count, keeping newest and current.
        tx.execute(
            "DELETE FROM sessions
             WHERE id != ?1
               AND id NOT IN (
                   SELECT id FROM sessions ORDER BY updated_at DESC, created_at DESC LIMIT ?2
               )",
            params![session_id, MAX_SESSIONS],
        )
        .map_err(failure)?;
        tx.commit().map_err(failure)?;
        self.prune_budget(&session_id)?;
        Ok(true)
    }

    fn prune_budget(&mut self, keep_session_id: &str) -> Result<(), String> {
        let mut pruned = false;
        while self.db_logical_bytes()? > PRUNE_TARGET_BYTES {
            let victim: Option<String> = self
                .connection
                .query_row(
                    "SELECT id FROM sessions WHERE id != ?1 ORDER BY updated_at ASC, created_at ASC LIMIT 1",
                    params![keep_session_id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(failure)?;
            let Some(victim) = victim else {
                break;
            };
            self.connection
                .execute("DELETE FROM sessions WHERE id = ?1", params![victim])
                .map_err(failure)?;
            pruned = true;
            let _ = self.connection.execute_batch("PRAGMA incremental_vacuum(64);");
        }
        if pruned {
            let _ = self
                .connection
                .execute_batch("PRAGMA incremental_vacuum(64);");
        }
        Ok(())
    }

    fn db_logical_bytes(&self) -> Result<u64, String> {
        let page_size: u64 = self
            .connection
            .pragma_query_value(None, "page_size", |row| row.get(0))
            .map_err(failure)?;
        let page_count: u64 = self
            .connection
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .map_err(failure)?;
        let freelist: u64 = self
            .connection
            .pragma_query_value(None, "freelist_count", |row| row.get(0))
            .map_err(failure)?;
        Ok(page_count.saturating_sub(freelist).saturating_mul(page_size))
    }

    fn rename(&mut self, session_id: Uuid, raw_title: &str) -> Result<SessionSummary, String> {
        let title = sanitize_single_line(raw_title, MAX_TITLE_CHARS);
        if title.is_empty() {
            return Err(format!("请输入 1–{MAX_TITLE_CHARS} 字符的会话标题。"));
        }
        let id = session_id.to_string();
        let changed = self
            .connection
            .execute(
                "UPDATE sessions SET title = ?2 WHERE id = ?1",
                params![id, title],
            )
            .map_err(failure)?;
        if changed == 0 {
            return Err("未找到要重命名的历史会话。".into());
        }
        self.connection
            .query_row(
                "SELECT s.id, s.title, s.profile_id, count(t.id), s.created_at, s.updated_at
                 FROM sessions s
                 LEFT JOIN turns t ON t.session_id = s.id
                 WHERE s.id = ?1
                 GROUP BY s.id",
                params![id],
                |row| {
                    Ok(SessionSummary {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        profile_id: row.get(2)?,
                        turn_count: row.get::<_, i64>(3)?.max(0) as u64,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .map_err(failure)
    }

    fn session_ids(&self) -> Result<Vec<Uuid>, String> {
        let mut statement = self
            .connection
            .prepare("SELECT id FROM sessions")
            .map_err(failure)?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(failure)?;
        let mut ids = Vec::new();
        for row in rows {
            if let Ok(id) = Uuid::parse_str(&row.map_err(failure)?) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    fn delete(&mut self, session_id: Uuid) -> Result<(), String> {
        let id = session_id.to_string();
        self.connection
            .execute("DELETE FROM sessions WHERE id = ?1", params![id])
            .map_err(failure)?;
        let _ = self
            .connection
            .execute_batch("PRAGMA incremental_vacuum(64);");
        Ok(())
    }

    fn clear(&mut self) -> Result<(), String> {
        self.connection
            .execute("DELETE FROM sessions", [])
            .map_err(failure)?;
        let _ = self
            .connection
            .execute_batch("PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);");
        Ok(())
    }
}

async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "AI 会话历史后台任务异常中断。".to_string())?
}

#[tauri::command]
pub async fn assistant_history_status(
    history: State<'_, AssistantHistory>,
) -> Result<HistoryStatus, String> {
    let history = history.inner().clone();
    run_blocking(move || history.access(|store| store.status(now_ms()))).await
}

#[tauri::command]
pub async fn assistant_history_settings_update(
    history: State<'_, AssistantHistory>,
    settings: HistorySettingsUpdate,
) -> Result<HistoryStatus, String> {
    let history = history.inner().clone();
    run_blocking(move || history.access(|store| store.update_settings(settings, now_ms()))).await
}

#[tauri::command]
pub async fn assistant_history_list(
    history: State<'_, AssistantHistory>,
    limit: Option<usize>,
) -> Result<Vec<SessionSummary>, String> {
    let history = history.inner().clone();
    let limit = limit.unwrap_or(100);
    run_blocking(move || history.access(|store| store.list(limit, now_ms()))).await
}

#[tauri::command]
pub async fn assistant_history_get(
    history: State<'_, AssistantHistory>,
    session_id: Uuid,
) -> Result<Option<SessionDetail>, String> {
    let history = history.inner().clone();
    run_blocking(move || history.access(|store| store.get(session_id, now_ms()))).await
}

#[tauri::command]
pub async fn assistant_history_record_turn(
    history: State<'_, AssistantHistory>,
    input: RecordTurnInput,
) -> Result<bool, String> {
    let history = history.inner().clone();
    run_blocking(move || history.record_turn_checked(input, now_ms())).await
}

#[tauri::command]
pub async fn assistant_history_rename(
    history: State<'_, AssistantHistory>,
    session_id: Uuid,
    title: String,
) -> Result<SessionSummary, String> {
    let history = history.inner().clone();
    run_blocking(move || history.access(|store| store.rename(session_id, &title))).await
}

#[tauri::command]
pub async fn assistant_history_delete(
    history: State<'_, AssistantHistory>,
    session_id: Uuid,
) -> Result<(), String> {
    let history = history.inner().clone();
    run_blocking(move || history.delete_checked(session_id)).await
}

#[tauri::command]
pub async fn assistant_history_clear(history: State<'_, AssistantHistory>) -> Result<(), String> {
    let history = history.inner().clone();
    run_blocking(move || history.clear_checked()).await
}

#[tauri::command]
pub async fn assistant_history_retry(
    history: State<'_, AssistantHistory>,
) -> Result<HistoryStatus, String> {
    let history = history.inner().clone();
    run_blocking(move || history.retry()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ai-history.sqlite3");
        let store = Store::open(path).unwrap();
        (dir, store)
    }

    fn turn(session_id: Uuid, question: &str, answer: &str) -> RecordTurnInput {
        RecordTurnInput {
            session_id,
            turn_id: Uuid::new_v4(),
            title_hint: None,
            question: question.into(),
            answer: answer.into(),
            outcome: "complete".into(),
            truncated: false,
            profile_id: Uuid::new_v4(),
            profile_revision: Uuid::new_v4(),
            attached_terminal: false,
            attachment_kind: None,
            attachment_label: None,
            tool_audit: Vec::new(),
            subagent_board: None,
        }
    }

    #[test]
    fn records_lists_reads_renames_deletes_and_clears_sessions() {
        let (_dir, mut store) = temp_store();
        let clock = 1_750_000_000_000i64;
        let session_a = Uuid::new_v4();
        let session_b = Uuid::new_v4();

        let mut first = turn(session_a, "检查 nginx 配置\n第二行", "可以执行 nginx -t");
        first.truncated = true;
        first.attached_terminal = true;
        first.attachment_kind = Some("selection".into());
        first.attachment_label = Some("prod-web · 面板 1".into());
        assert!(store.record_turn(first, clock).unwrap());
        assert!(store
            .record_turn(turn(session_a, "继续", "第二段回复"), clock + 1000)
            .unwrap());
        assert!(store
            .record_turn(turn(session_b, "查看磁盘空间", "使用 df -h"), clock + 2000)
            .unwrap());

        let list = store.list(50, clock + 3000).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, session_b.to_string());
        assert_eq!(list[0].turn_count, 1);
        assert_eq!(list[1].id, session_a.to_string());
        assert_eq!(list[1].title, "检查 nginx 配置 第二行");
        assert_eq!(list[1].turn_count, 2);

        let detail = store.get(session_a, clock + 3000).unwrap().unwrap();
        assert_eq!(detail.turns.len(), 2);
        assert!(detail.turns[0].truncated);
        assert!(detail.turns[0].attached_terminal);
        assert_eq!(detail.turns[0].attachment_kind.as_deref(), Some("selection"));
        assert_eq!(
            detail.turns[0].attachment_label.as_deref(),
            Some("prod-web · 面板 1")
        );
        assert!(!detail.turns[1].truncated);

        let renamed = store.rename(session_a, "  Nginx 排障  ").unwrap();
        assert_eq!(renamed.title, "Nginx 排障");
        assert!(store.rename(session_a, " \n\t ").is_err());

        store.delete(session_b).unwrap();
        assert_eq!(store.list(50, clock + 3000).unwrap().len(), 1);
        assert!(store.get(session_b, clock + 3000).unwrap().is_none());

        store.clear().unwrap();
        assert!(store.list(50, clock + 3000).unwrap().is_empty());
        assert_eq!(store.status(clock + 3000).unwrap().session_count, 0);
    }

    #[test]
    fn disabled_setting_stops_recording_without_deleting_existing_sessions() {
        let (_dir, mut store) = temp_store();
        let clock = 1_750_000_000_000i64;
        let session = Uuid::new_v4();
        assert!(store
            .record_turn(turn(session, "已有问题", "已有回复"), clock)
            .unwrap());
        let status = store
            .update_settings(
                HistorySettingsUpdate {
                    enabled: false,
                    retention_days: Some(7),
                },
                clock + 1000,
            )
            .unwrap();
        assert!(!status.enabled);
        assert_eq!(status.retention_days, 7);
        assert_eq!(status.session_count, 1);
        assert!(!store
            .record_turn(turn(Uuid::new_v4(), "关闭后的问题", "不应写入"), clock + 2000)
            .unwrap());
        assert_eq!(store.list(50, clock + 3000).unwrap().len(), 1);
    }

    #[test]
    fn prunes_expired_sessions_and_rejects_unknown_or_invalid_inputs() {
        let (_dir, mut store) = temp_store();
        let clock = 1_750_000_000_000i64;
        let old_session = Uuid::new_v4();
        let recent_session = Uuid::new_v4();
        assert!(store
            .record_turn(turn(old_session, "旧会话", "旧回复"), clock)
            .unwrap());
        assert!(store
            .record_turn(
                turn(recent_session, "新会话", "新回复"),
                clock + 31 * DAY_MS
            )
            .unwrap());
        let list = store.list(50, clock + 31 * DAY_MS).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, recent_session.to_string());

        // Unknown fields (e.g., raw terminal attachment text) must be rejected by serde.
        let payload = serde_json::json!({
            "sessionId": Uuid::new_v4(),
            "turnId": Uuid::new_v4(),
            "question": "q",
            "answer": "a",
            "outcome": "complete",
            "profileId": Uuid::new_v4(),
            "profileRevision": Uuid::new_v4(),
            "attachmentText": "SECRET-TERMINAL-OUTPUT"
        });
        assert!(serde_json::from_value::<RecordTurnInput>(payload).is_err());

        let mut mismatched = turn(recent_session, "q", "a");
        mismatched.attached_terminal = false;
        mismatched.attachment_label = Some("should fail".into());
        assert!(store.record_turn(mismatched, clock + 31 * DAY_MS).is_err());
    }

    #[test]
    fn fails_closed_on_future_schema_or_unrecognized_database() {
        let dir = tempfile::tempdir().unwrap();
        let future = dir.path().join("future.sqlite3");
        {
            let conn = Connection::open(&future).unwrap();
            conn.pragma_update(None, "user_version", 99).unwrap();
        }
        assert!(Store::open(future).err().unwrap().contains("版本较新"));

        let foreign = dir.path().join("foreign.sqlite3");
        {
            let conn = Connection::open(&foreign).unwrap();
            conn.execute_batch("CREATE TABLE unrelated (id INTEGER PRIMARY KEY);")
                .unwrap();
        }
        assert!(Store::open(foreign).err().unwrap().contains("无法识别"));
    }

    #[test]
    fn deleted_or_cleared_session_cannot_be_resurrected_by_late_record() {
        let dir = tempfile::tempdir().unwrap();
        let history = AssistantHistory::default();
        history.configure(Ok(dir.path().join("tombstone.sqlite3")));
        let clock = 1_750_000_000_000i64;
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        assert!(history
            .record_turn_checked(turn(first, "q1", "a1"), clock)
            .unwrap());
        assert!(history
            .record_turn_checked(turn(second, "q2", "a2"), clock + 1000)
            .unwrap());
        history.delete_checked(first).unwrap();
        assert!(!history
            .record_turn_checked(turn(first, "late", "late"), clock + 2000)
            .unwrap());
        assert!(history
            .access(|store| store.get(first, clock + 2000))
            .unwrap()
            .is_none());

        history.clear_checked().unwrap();
        assert!(!history
            .record_turn_checked(turn(second, "late-after-clear", "late"), clock + 3000)
            .unwrap());
        assert!(history
            .access(|store| store.list(50, clock + 3000))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn migrates_v1_schema_and_persists_tool_audit_without_raw_outputs() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy-v1.sqlite3");
        let legacy_session = Uuid::new_v4();
        let legacy_turn = Uuid::new_v4();
        let profile = Uuid::new_v4();
        let rev = Uuid::new_v4();
        let clock = 1_750_000_000_000i64;
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, retention_days INTEGER NOT NULL);
                 INSERT INTO settings VALUES (1, 1, 30);
                 CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, profile_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE turns (
                     id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                     seq INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, outcome TEXT NOT NULL,
                     truncated INTEGER NOT NULL, profile_id TEXT NOT NULL, profile_revision TEXT NOT NULL,
                     attached_terminal INTEGER NOT NULL, attachment_kind TEXT, attachment_label TEXT, created_at INTEGER NOT NULL
                 );
                 PRAGMA user_version=1;",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions VALUES (?1, '旧版会话', ?2, ?3, ?3)",
                params![legacy_session.to_string(), profile.to_string(), clock],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO turns VALUES (?1, ?2, 1, '旧问题', '旧回复', 'complete', 0, ?3, ?4, 0, NULL, NULL, ?5)",
                params![legacy_turn.to_string(), legacy_session.to_string(), profile.to_string(), rev.to_string(), clock],
            )
            .unwrap();
        }

        let mut store = Store::open(db_path).unwrap();
        let old_detail = store.get(legacy_session, clock + 1000).unwrap().unwrap();
        let migrated_ver: i64 = store
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(migrated_ver, 3);
        assert_eq!(old_detail.turns.len(), 1);
        assert!(old_detail.turns[0].tool_audit.is_empty());
        assert!(old_detail.turns[0].subagent_board.is_none());

        let mut next = turn(legacy_session, "排查 SFTP 配置", "已完成只读诊断");
        next.attached_terminal = true;
        next.attachment_kind = Some("sftp-file".into());
        next.attachment_label = Some("prod-web:/etc/nginx/nginx.conf".into());
        next.tool_audit = vec![
            ToolAuditEntry {
                id: "call_1".into(),
                summary: "已执行远端诊断：prod-web（退出码 0）".into(),
                tone: "success".into(),
                command: Some("nginx -T 2>/dev/null | head -n 40".into()),
            },
            ToolAuditEntry {
                id: "call_2".into(),
                summary: "已拒绝远端诊断：prod-web".into(),
                tone: "warning".into(),
                command: Some("ps aux".into()),
            },
        ];
        assert!(store.record_turn(next, clock + 2000).unwrap());

        let updated = store.get(legacy_session, clock + 3000).unwrap().unwrap();
        assert_eq!(updated.turns.len(), 2);
        assert_eq!(updated.turns[1].attachment_kind.as_deref(), Some("sftp-file"));
        assert_eq!(updated.turns[1].tool_audit.len(), 2);
        assert_eq!(
            updated.turns[1].tool_audit[0].command.as_deref(),
            Some("nginx -T 2>/dev/null | head -n 40")
        );

        // Raw stdout/stderr inside toolAudit must be rejected by serde deny_unknown_fields.
        let leaked = serde_json::json!({
            "id": "call_bad",
            "summary": "bad",
            "tone": "success",
            "stdout": "SECRET-OUTPUT"
        });
        assert!(serde_json::from_value::<ToolAuditEntry>(leaked).is_err());
    }

    #[test]
    fn migrates_v2_to_v3_and_persists_bounded_sanitized_subagent_board() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("legacy-v2.sqlite3");
        let v4_path = dir.path().join("future-v4.sqlite3");
        {
            let conn = Connection::open(&v4_path).unwrap();
            conn.pragma_update(None, "user_version", 4).unwrap();
        }
        assert!(Store::open(v4_path).err().unwrap().contains("版本较新"));

        let session_id = Uuid::new_v4();
        let v2_turn_id = Uuid::new_v4();
        let profile = Uuid::new_v4();
        let rev = Uuid::new_v4();
        let clock = 1_750_000_000_000i64;
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, retention_days INTEGER NOT NULL);
                 INSERT INTO settings VALUES (1, 1, 30);
                 CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, profile_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
                 CREATE TABLE turns (
                     id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                     seq INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, outcome TEXT NOT NULL,
                     truncated INTEGER NOT NULL, profile_id TEXT NOT NULL, profile_revision TEXT NOT NULL,
                     attached_terminal INTEGER NOT NULL, attachment_kind TEXT, attachment_label TEXT,
                     tool_audit_json TEXT, created_at INTEGER NOT NULL
                 );
                 PRAGMA user_version=2;",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO sessions VALUES (?1, 'v2 既有会话', ?2, ?3, ?3)",
                params![session_id.to_string(), profile.to_string(), clock],
            )
            .unwrap();
            let audit_json = serde_json::to_string(&vec![ToolAuditEntry {
                id: "call_v2".into(),
                summary: "已引用知识库：《网关 502 手册》（1 处片段）".into(),
                tone: "neutral".into(),
                command: None,
            }])
            .unwrap();
            conn.execute(
                "INSERT INTO turns VALUES (?1, ?2, 1, 'v2 问题', 'v2 回复', 'complete', 0, ?3, ?4, 0, NULL, NULL, ?5, ?6)",
                params![
                    v2_turn_id.to_string(),
                    session_id.to_string(),
                    profile.to_string(),
                    rev.to_string(),
                    audit_json,
                    clock,
                ],
            )
            .unwrap();
        }

        let mut store = Store::open(db_path).unwrap();
        let ver: i64 = store
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(ver, 3);

        // Existing v2 session & tool_audit are preserved intact, with subagent_board == None
        let migrated = store.get(session_id, clock + 500).unwrap().unwrap();
        assert_eq!(migrated.turns.len(), 1);
        assert_eq!(migrated.turns[0].tool_audit.len(), 1);
        assert!(migrated.turns[0].subagent_board.is_none());

        // Empty tasks vector must store NULL and read back as None
        let mut empty_board_turn = turn(session_id, "普通单智能体问题", "普通回复");
        empty_board_turn.subagent_board = Some(StoredSubagentBoard {
            plan_summary: "空看板不应落盘".into(),
            tasks: Vec::new(),
        });
        let empty_turn_id = empty_board_turn.turn_id.to_string();
        assert!(store.record_turn(empty_board_turn, clock + 1000).unwrap());
        let raw_null: Option<String> = store
            .connection
            .query_row(
                "SELECT subagent_board_json FROM turns WHERE id = ?1",
                params![empty_turn_id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(raw_null.is_none());

        // Oversized fields are truncated, running/waiting_approval normalize to cancelled, tasks cap at 8
        let mut tasks = vec![
            StoredSubagentTask {
                task_id: format!("  id\n{}  ", "a".repeat(80)),
                title: format!("巡检\t{}", "标".repeat(90)),
                role: "host_inspector".into(),
                host_id: Some("h".repeat(150)),
                host_name: Some("机".repeat(100)),
                status: "completed".into(),
                attempts: 0,
                tool_steps: (0..10)
                    .map(|idx| format!("步骤{idx} {}", "步".repeat(220)))
                    .collect(),
                result_summary: format!("第一行\r\n\x07第二行{}", "结".repeat(2_300)),
                error: None,
            },
            StoredSubagentTask {
                task_id: "t-running".into(),
                title: "执行中被中断".into(),
                role: "knowledge_researcher".into(),
                host_id: None,
                host_name: None,
                status: "running".into(),
                attempts: 9,
                tool_steps: Vec::new(),
                result_summary: String::new(),
                error: None,
            },
            StoredSubagentTask {
                task_id: "t-waiting".into(),
                title: "等待审批时停止".into(),
                role: "mcp_specialist".into(),
                host_id: None,
                host_name: None,
                status: "waiting_approval".into(),
                attempts: 1,
                tool_steps: Vec::new(),
                result_summary: String::new(),
                error: None,
            },
            StoredSubagentTask {
                task_id: "t-failed".into(),
                title: "方案生成失败".into(),
                role: "command_architect".into(),
                host_id: None,
                host_name: None,
                status: "failed".into(),
                attempts: 2,
                tool_steps: vec!["已检索常用指令".into()],
                result_summary: String::new(),
                error: Some(format!("错误\n{}", "错".repeat(300))),
            },
        ];
        for extra in 0..6 {
            tasks.push(StoredSubagentTask {
                task_id: format!("extra-{extra}"),
                title: format!("额外任务 {extra}"),
                role: "host_inspector".into(),
                host_id: None,
                host_name: None,
                status: "cancelled".into(),
                attempts: 1,
                tool_steps: Vec::new(),
                result_summary: String::new(),
                error: None,
            });
        }
        let mut multi_turn = turn(session_id, "多智能体排查", "综合结论");
        multi_turn.outcome = "stopped".into();
        multi_turn.subagent_board = Some(StoredSubagentBoard {
            plan_summary: format!("计划\r\n{}", "计".repeat(180)),
            tasks,
        });
        assert!(store.record_turn(multi_turn, clock + 2000).unwrap());

        let detail = store.get(session_id, clock + 3000).unwrap().unwrap();
        assert_eq!(detail.turns.len(), 3);
        assert!(detail.turns[1].subagent_board.is_none());
        let board = detail.turns[2].subagent_board.as_ref().unwrap();
        assert_eq!(board.plan_summary.chars().count(), MAX_BOARD_PLAN_CHARS);
        assert_eq!(board.tasks.len(), MAX_BOARD_TASKS);
        assert_eq!(board.tasks[0].task_id.chars().count(), MAX_SUBAGENT_TASK_ID_CHARS);
        assert_eq!(board.tasks[0].title.chars().count(), MAX_SUBAGENT_TITLE_CHARS);
        assert_eq!(
            board.tasks[0].host_id.as_deref().unwrap().chars().count(),
            MAX_SUBAGENT_HOST_ID_CHARS
        );
        assert_eq!(
            board.tasks[0].host_name.as_deref().unwrap().chars().count(),
            MAX_SUBAGENT_HOST_NAME_CHARS
        );
        assert_eq!(board.tasks[0].attempts, 1);
        assert_eq!(board.tasks[0].tool_steps.len(), MAX_SUBAGENT_TOOL_STEPS);
        assert_eq!(
            board.tasks[0].tool_steps[0].chars().count(),
            MAX_SUBAGENT_TOOL_STEP_CHARS
        );
        assert_eq!(
            board.tasks[0].result_summary.chars().count(),
            MAX_SUBAGENT_RESULT_CHARS
        );
        assert!(board.tasks[0].result_summary.starts_with("第一行\n第二行"));
        assert!(!board.tasks[0].result_summary.contains('\x07'));
        assert_eq!(board.tasks[1].status, "cancelled");
        assert_eq!(board.tasks[1].attempts, 2);
        assert_eq!(board.tasks[2].status, "cancelled");
        assert_eq!(board.tasks[3].status, "failed");
        assert_eq!(
            board.tasks[3].error.as_deref().unwrap().chars().count(),
            MAX_SUBAGENT_ERROR_CHARS
        );

        // Invalid role or invalid status must be rejected
        for (bad_role, bad_status) in [
            ("supervisor", "completed"),
            ("arbitrary_agent", "completed"),
            ("host_inspector", "in_progress"),
        ] {
            let mut bad_turn = turn(session_id, "bad", "bad");
            bad_turn.subagent_board = Some(StoredSubagentBoard {
                plan_summary: "bad".into(),
                tasks: vec![StoredSubagentTask {
                    task_id: "t1".into(),
                    title: "标题".into(),
                    role: bad_role.into(),
                    host_id: None,
                    host_name: None,
                    status: bad_status.into(),
                    attempts: 1,
                    tool_steps: Vec::new(),
                    result_summary: String::new(),
                    error: None,
                }],
            });
            assert!(store.record_turn(bad_turn, clock + 4000).is_err());
        }

        // livePreview / stdout / stderr must be rejected by serde deny_unknown_fields
        for forbidden_key in ["livePreview", "stdout", "stderr", "objective"] {
            let mut obj = serde_json::json!({
                "taskId": "t1",
                "title": "标题",
                "role": "host_inspector",
                "status": "completed",
                "attempts": 1
            });
            obj[forbidden_key] = serde_json::json!("FORBIDDEN_SECRET");
            assert!(serde_json::from_value::<StoredSubagentTask>(obj).is_err());
        }
    }

    #[test]
    fn persists_image_attachment_metadata_on_reopen_without_accepting_raw_image_payloads() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("vision-history.sqlite3");
        let session_id = Uuid::new_v4();
        let clock = 1_750_000_000_000i64;

        {
            let mut store = Store::open(db_path.clone()).unwrap();
            let mut img_only = turn(
                session_id,
                "请分析所附图片中的界面、报错或监控信息并给出排查建议。",
                "图中显示 502 Bad Gateway。",
            );
            img_only.attached_terminal = true;
            img_only.attachment_kind = Some("image".into());
            img_only.attachment_label = Some("err.png (128 KB)".into());
            assert!(store.record_turn(img_only, clock).unwrap());

            let mut mixed = turn(session_id, "结合终端日志与截图分析", "已定位 upstream 超时。");
            mixed.attached_terminal = true;
            mixed.attachment_kind = Some("tail".into());
            mixed.attachment_label = Some("prod-web · 含 2 张图片".into());
            assert!(store.record_turn(mixed, clock + 1000).unwrap());
        }

        let reopened = Store::open(db_path).unwrap();
        let detail = reopened.get(session_id, clock + 2000).unwrap().unwrap();
        assert_eq!(detail.turns.len(), 2);
        assert!(detail.turns[0].attached_terminal);
        assert_eq!(detail.turns[0].attachment_kind.as_deref(), Some("image"));
        assert_eq!(
            detail.turns[0].attachment_label.as_deref(),
            Some("err.png (128 KB)")
        );
        assert_eq!(detail.turns[1].attachment_kind.as_deref(), Some("tail"));
        assert_eq!(
            detail.turns[1].attachment_label.as_deref(),
            Some("prod-web · 含 2 张图片")
        );

        for forbidden_key in ["images", "dataBase64", "dataUrl"] {
            let mut payload = serde_json::json!({
                "sessionId": Uuid::new_v4(),
                "turnId": Uuid::new_v4(),
                "question": "q",
                "answer": "a",
                "outcome": "complete",
                "profileId": Uuid::new_v4(),
                "profileRevision": Uuid::new_v4(),
                "attachedTerminal": true,
                "attachmentKind": "image",
                "attachmentLabel": "err.png (128 KB)"
            });
            payload[forbidden_key] = serde_json::json!("RAW_IMAGE_SECRET");
            assert!(serde_json::from_value::<RecordTurnInput>(payload).is_err());
        }
    }
}
