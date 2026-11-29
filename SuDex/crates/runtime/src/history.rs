use crate::context::{ContinuationData, StoredContinuation};
use crate::credentials::{default_provider_templates, validate_endpoint, SecretStore};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashSet;
use std::path::Path;
use sudex_protocol::{
    ActionState, ApprovalMode, ConversationItem, FileChangeSource, ForkMode, HistoryBucket,
    HistoryGroup, HistoryOverview, HistorySearchHit, HistorySearchResult, InboxDeliveryMode,
    ModelCapabilities, ModelOption, ModelSelection, NoticeTone, OperationState, ProviderProfile,
    QueuedPromptItem, ReasoningEffort, SearchStrategy, ThreadSnapshot, ThreadSummary, TodoItem,
    TurnRecord, TurnStatus, WireProtocol,
};

const MAX_RECENT_WORKSPACES: usize = 8;

#[derive(Debug, Clone)]
pub struct FileChangeRow {
    pub id: String,
    pub thread_id: String,
    pub turn_id: String,
    pub action_item_id: String,
    pub undo_token: Option<String>,
    pub file_path: String,
    pub existed_before: bool,
    pub existed_after: bool,
    pub old_sha256: String,
    pub new_sha256: String,
    pub source: FileChangeSource,
    pub undone: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone)]
pub struct ThreadRow {
    pub id: String,
    pub title: String,
    pub scope_label: Option<String>,
    pub workspace_root: Option<String>,
    pub worktree_branch: Option<String>,
    pub worktree_base_root: Option<String>,
    pub pinned: bool,
    pub active_provider_id: String,
    pub active_model_id: String,
    pub pending_model_switch: Option<ModelSelection>,
    pub has_local_history: bool,
    pub active_segment_id: String,
    pub updated_at: i64,
    pub reasoning_effort: ReasoningEffort,
    pub approval_mode: ApprovalMode,
    pub fast_mode: bool,
    pub context_window_override: Option<u32>,
    pub compaction_summary: Option<String>,
    pub compaction_cutoff_seq: Option<i64>,
    pub todos: Vec<TodoItem>,
}

pub struct HistoryStore {
    conn: Connection,
}

impl HistoryStore {
    pub fn open(path: &Path, secrets: &dyn SecretStore, now_ms: i64) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("无法创建数据库目录 {}：{e}", parent.display()))?;
            }
        }
        let conn =
            Connection::open(path).map_err(|e| format!("无法打开 SQLite 数据库：{e}"))?;
        Self::init(conn, secrets, now_ms)
    }

    pub fn open_in_memory(secrets: &dyn SecretStore, now_ms: i64) -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("无法创建内存 SQLite：{e}"))?;
        Self::init(conn, secrets, now_ms)
    }

    fn init(conn: Connection, secrets: &dyn SecretStore, now_ms: i64) -> Result<Self, String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                protocol TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                models_json TEXT NOT NULL,
                default_model TEXT NOT NULL,
                external_consent_granted INTEGER NOT NULL DEFAULT 0,
                verified_at INTEGER,
                capabilities_json TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS threads (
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

            CREATE TABLE IF NOT EXISTS turns (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                client_command_id TEXT NOT NULL,
                provider_id TEXT NOT NULL,
                model_id TEXT NOT NULL,
                segment_id TEXT NOT NULL,
                status TEXT NOT NULL,
                error TEXT,
                started_at INTEGER NOT NULL,
                finished_at INTEGER,
                UNIQUE(thread_id, client_command_id)
            );

            CREATE TABLE IF NOT EXISTS items (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                turn_id TEXT,
                seq_order INTEGER NOT NULL,
                kind TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                search_body TEXT NOT NULL,
                streaming INTEGER NOT NULL DEFAULT 0,
                interrupted INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_items_thread_seq ON items(thread_id, seq_order);

            CREATE TABLE IF NOT EXISTS operations (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                turn_id TEXT NOT NULL,
                item_id TEXT NOT NULL,
                state TEXT NOT NULL,
                note TEXT,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS provider_continuations (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                turn_id TEXT NOT NULL,
                assistant_item_id TEXT,
                segment_id TEXT NOT NULL,
                provider_id TEXT NOT NULL,
                endpoint TEXT NOT NULL,
                protocol TEXT NOT NULL,
                model_id TEXT NOT NULL,
                adapter_version TEXT NOT NULL,
                history_prefix_hash TEXT NOT NULL,
                continuation_json TEXT NOT NULL,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_continuations_thread ON provider_continuations(thread_id, created_at);

            CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
                thread_id UNINDEXED,
                item_id UNINDEXED,
                title,
                body,
                tokenize = 'trigram'
            );

            CREATE TABLE IF NOT EXISTS metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS turn_contexts (
                turn_id TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                context_text TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS thread_inbox (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                client_command_id TEXT NOT NULL,
                mode TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE(thread_id, client_command_id)
            );

            CREATE INDEX IF NOT EXISTS idx_inbox_thread_order ON thread_inbox(thread_id, created_at ASC);

            CREATE TABLE IF NOT EXISTS thread_file_changes (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
                turn_id TEXT NOT NULL,
                action_item_id TEXT NOT NULL,
                undo_token TEXT,
                file_path TEXT NOT NULL,
                existed_before INTEGER NOT NULL DEFAULT 1,
                existed_after INTEGER NOT NULL DEFAULT 1,
                old_sha256 TEXT NOT NULL,
                new_sha256 TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'fileEdit',
                undone INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_file_changes_thread_order ON thread_file_changes(thread_id, created_at ASC);
            CREATE INDEX IF NOT EXISTS idx_file_changes_undo_tok ON thread_file_changes(undo_token);
            ",
        )
        .map_err(|e| format!("初始化 SQLite 表结构失败：{e}"))?;

        let mut store = Self { conn };
        store.migrate_schema()?;
        store.seed_default_providers_if_empty(secrets, now_ms)?;
        store.recover_unfinished_state(now_ms)?;
        Ok(store)
    }

    fn migrate_schema(&self) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare("PRAGMA table_info(threads)")
            .map_err(|e| format!("检查会话表结构失败：{e}"))?;
        let cols: HashSet<String> = stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("遍历会话表字段失败：{e}"))?
            .collect::<Result<_, _>>()
            .map_err(|e| format!("读取会话表字段失败：{e}"))?;
        drop(stmt);

        if !cols.contains("reasoning_effort") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'auto'",
                [],
            );
        }
        if !cols.contains("approval_mode") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN approval_mode TEXT NOT NULL DEFAULT 'confirmWrites'",
                [],
            );
        }
        if !cols.contains("workspace_root") {
            let _ = self
                .conn
                .execute("ALTER TABLE threads ADD COLUMN workspace_root TEXT", []);
        }
        if !cols.contains("compaction_summary") {
            let _ = self
                .conn
                .execute("ALTER TABLE threads ADD COLUMN compaction_summary TEXT", []);
        }
        if !cols.contains("compaction_cutoff_seq") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN compaction_cutoff_seq INTEGER",
                [],
            );
        }
        if !cols.contains("todos_json") {
            let _ = self
                .conn
                .execute("ALTER TABLE threads ADD COLUMN todos_json TEXT", []);
        }
        if !cols.contains("pinned") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !cols.contains("context_window_override") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN context_window_override INTEGER",
                [],
            );
        }
        if !cols.contains("fast_mode") {
            let _ = self.conn.execute(
                "ALTER TABLE threads ADD COLUMN fast_mode INTEGER NOT NULL DEFAULT 0",
                [],
            );
        }
        if !cols.contains("worktree_branch") {
            let _ = self
                .conn
                .execute("ALTER TABLE threads ADD COLUMN worktree_branch TEXT", []);
        }
        if !cols.contains("worktree_base_root") {
            let _ = self
                .conn
                .execute("ALTER TABLE threads ADD COLUMN worktree_base_root TEXT", []);
        }

        let mut fchg_stmt = self
            .conn
            .prepare("PRAGMA table_info(thread_file_changes)")
            .map_err(|e| format!("检查文件变更表结构失败：{e}"))?;
        let fchg_cols: HashSet<String> = fchg_stmt
            .query_map([], |row| row.get::<_, String>(1))
            .map_err(|e| format!("遍历文件变更表字段失败：{e}"))?
            .collect::<Result<_, _>>()
            .map_err(|e| format!("读取文件变更表字段失败：{e}"))?;
        drop(fchg_stmt);

        if !fchg_cols.contains("existed_after") {
            let _ = self.conn.execute(
                "ALTER TABLE thread_file_changes ADD COLUMN existed_after INTEGER NOT NULL DEFAULT 1",
                [],
            );
        }
        Ok(())
    }

    fn seed_default_providers_if_empty(
        &mut self,
        _secrets: &dyn SecretStore,
        now_ms: i64,
    ) -> Result<(), String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM providers", [], |row| row.get(0))
            .map_err(|e| format!("读取服务商数量失败：{e}"))?;
        if count > 0 {
            return Ok(());
        }
        for (idx, tpl) in default_provider_templates().into_iter().enumerate() {
            self.upsert_provider_row(&tpl, idx as i64, now_ms)?;
        }
        Ok(())
    }

    /// Reconciles lingering running turns, streaming assistant messages, and
    /// in-flight operations left behind by a previous unexpected termination.
    /// Never replays network requests or re-executes side-effectful tools.
    pub fn recover_unfinished_state(&mut self, now_ms: i64) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启崩溃恢复事务失败：{e}"))?;

        // 1. Finalize any streaming assistant items -> streaming=false, interrupted=true
        {
            let mut stmt = tx
                .prepare("SELECT id, thread_id, payload_json FROM items WHERE streaming = 1")
                .map_err(|e| format!("查询残留流式消息失败：{e}"))?;
            let streaming_rows: Vec<(String, String, String)> = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(|e| format!("遍历残留流式消息失败：{e}"))?
                .collect::<Result<_, _>>()
                .map_err(|e| format!("读取残留流式消息失败：{e}"))?;
            drop(stmt);

            for (item_id, thread_id, payload_json) in streaming_rows {
                if let Ok(mut item) = serde_json::from_str::<ConversationItem>(&payload_json) {
                    if let ConversationItem::AssistantMessage {
                        streaming,
                        interrupted,
                        ..
                    } = &mut item
                    {
                        *streaming = false;
                        *interrupted = true;
                    }
                    let updated_json = serde_json::to_string(&item)
                        .map_err(|e| format!("序列化恢复消息失败：{e}"))?;
                    let body = item.search_body();
                    tx.execute(
                        "UPDATE items SET payload_json = ?1, search_body = ?2, streaming = 0, interrupted = 1 WHERE id = ?3",
                        params![updated_json, body, item_id],
                    )
                    .map_err(|e| format!("更新恢复消息失败：{e}"))?;
                    sync_fts_item_in_tx(&tx, &thread_id, &item_id, &body)?;
                }
            }
        }

        // 2. Reconcile queued/running operations -> unknown ("上次运行中断，结果待核实")
        {
            let mut stmt = tx
                .prepare(
                    "SELECT id, thread_id, item_id FROM operations WHERE state IN ('queued', 'running')",
                )
                .map_err(|e| format!("查询残留操作失败：{e}"))?;
            let op_rows: Vec<(String, String, String)> = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(|e| format!("遍历残留操作失败：{e}"))?
                .collect::<Result<_, _>>()
                .map_err(|e| format!("读取残留操作失败：{e}"))?;
            drop(stmt);

            for (op_id, thread_id, item_id) in op_rows {
                let recovery_note = "上次运行中断，结果待核实";
                tx.execute(
                    "UPDATE operations SET state = ?1, note = ?2, updated_at = ?3 WHERE id = ?4",
                    params![OperationState::Unknown.as_str(), recovery_note, now_ms, op_id],
                )
                .map_err(|e| format!("更新恢复操作状态失败：{e}"))?;

                let existing_payload: Option<String> = tx
                    .query_row(
                        "SELECT payload_json FROM items WHERE id = ?1",
                        params![item_id],
                        |row| row.get(0),
                    )
                    .optional()
                    .map_err(|e| format!("读取关联动作消息失败：{e}"))?;

                if let Some(raw_json) = existing_payload {
                    if let Ok(mut item) = serde_json::from_str::<ConversationItem>(&raw_json) {
                        if let ConversationItem::Action { state, detail, .. } = &mut item {
                            *state = ActionState::Unknown;
                            *detail = Some(match detail.take() {
                                Some(prev) if !prev.trim().is_empty() => {
                                    format!("{prev} · {recovery_note}")
                                }
                                _ => recovery_note.to_string(),
                            });
                        }
                        let updated_json = serde_json::to_string(&item)
                            .map_err(|e| format!("序列化恢复动作失败：{e}"))?;
                        let body = item.search_body();
                        tx.execute(
                            "UPDATE items SET payload_json = ?1, search_body = ?2, interrupted = 1 WHERE id = ?3",
                            params![updated_json, body, item_id],
                        )
                        .map_err(|e| format!("写回恢复动作失败：{e}"))?;
                        sync_fts_item_in_tx(&tx, &thread_id, &item_id, &body)?;
                    }
                }
            }
        }

        // 3. Reconcile running turns -> interrupted
        {
            let mut stmt = tx
                .prepare("SELECT id, thread_id FROM turns WHERE status = 'running'")
                .map_err(|e| format!("查询残留轮次失败：{e}"))?;
            let turn_rows: Vec<(String, String)> = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(|e| format!("遍历残留轮次失败：{e}"))?
                .collect::<Result<_, _>>()
                .map_err(|e| format!("读取残留轮次失败：{e}"))?;
            drop(stmt);

            for (turn_id, thread_id) in turn_rows {
                tx.execute(
                    "UPDATE turns SET status = ?1, error = ?2, finished_at = ?3 WHERE id = ?4",
                    params![
                        TurnStatus::Interrupted.as_str(),
                        "上次运行中断，已安全收口且未自动重放请求",
                        now_ms,
                        turn_id
                    ],
                )
                .map_err(|e| format!("收口残留轮次失败：{e}"))?;

                // Also cancel any lingering AwaitingApproval / Proposed actions belonging to this interrupted turn
                {
                    let mut act_stmt = tx
                        .prepare(
                            "SELECT id, payload_json FROM items WHERE turn_id = ?1 AND kind = 'action'",
                        )
                        .map_err(|e| format!("查询残留待审批动作失败：{e}"))?;
                    let act_rows: Vec<(String, String)> = act_stmt
                        .query_map(params![turn_id], |r| Ok((r.get(0)?, r.get(1)?)))
                        .map_err(|e| format!("遍历残留待审批动作失败：{e}"))?
                        .collect::<Result<_, _>>()
                        .map_err(|e| format!("读取残留待审批动作失败：{e}"))?;
                    drop(act_stmt);

                    for (act_id, raw_json) in act_rows {
                        if let Ok(mut item) = serde_json::from_str::<ConversationItem>(&raw_json) {
                            let mut changed = false;
                            if let ConversationItem::Action { state, detail, .. } = &mut item {
                                if matches!(state, ActionState::Proposed | ActionState::AwaitingApproval) {
                                    *state = ActionState::Cancelled;
                                    *detail = Some("上次运行中断，待审批操作已自动取消".into());
                                    changed = true;
                                }
                            }
                            if changed {
                                let updated_json = serde_json::to_string(&item)
                                    .map_err(|e| format!("序列化取消动作失败：{e}"))?;
                                let body = item.search_body();
                                tx.execute(
                                    "UPDATE items SET payload_json = ?1, search_body = ?2, interrupted = 1 WHERE id = ?3",
                                    params![updated_json, body, act_id],
                                )
                                .map_err(|e| format!("更新残留待审批动作失败：{e}"))?;
                                sync_fts_item_in_tx(&tx, &thread_id, &act_id, &body)?;
                            }
                        }
                    }
                }

                // Reconcile any lingering undecided Approval items (`decision == null && !cancelled`) -> `cancelled = true`
                {
                    let mut app_stmt = tx
                        .prepare(
                            "SELECT id, payload_json FROM items WHERE turn_id = ?1 AND kind IN ('approval', 'userInputRequest')",
                        )
                        .map_err(|e| format!("查询残留待决审批失败：{e}"))?;
                    let app_rows: Vec<(String, String)> = app_stmt
                        .query_map(params![turn_id], |r| Ok((r.get(0)?, r.get(1)?)))
                        .map_err(|e| format!("遍历残留待决审批失败：{e}"))?
                        .collect::<Result<_, _>>()
                        .map_err(|e| format!("读取残留待决审批失败：{e}"))?;
                    drop(app_stmt);

                    for (app_id, raw_json) in app_rows {
                        if let Ok(mut item) = serde_json::from_str::<ConversationItem>(&raw_json) {
                            let mut changed = false;
                            match &mut item {
                                ConversationItem::Approval {
                                    decision,
                                    cancelled,
                                    ..
                                } => {
                                    if decision.is_none() && !*cancelled {
                                        *cancelled = true;
                                        changed = true;
                                    }
                                }
                                ConversationItem::UserInputRequest {
                                    answers,
                                    skipped,
                                    cancelled,
                                    ..
                                } => {
                                    if answers.is_none() && !*skipped && !*cancelled {
                                        *cancelled = true;
                                        changed = true;
                                    }
                                }
                                _ => {}
                            }
                            if changed {
                                let updated_json = serde_json::to_string(&item)
                                    .map_err(|e| format!("序列化取消审批失败：{e}"))?;
                                tx.execute(
                                    "UPDATE items SET payload_json = ?1, interrupted = 1 WHERE id = ?2",
                                    params![updated_json, app_id],
                                )
                                .map_err(|e| format!("更新残留审批状态失败：{e}"))?;
                            }
                        }
                    }
                }

                let next_seq: i64 = tx
                    .query_row(
                        "SELECT COALESCE(MAX(seq_order), 0) + 1 FROM items WHERE thread_id = ?1",
                        params![thread_id],
                        |row| row.get(0),
                    )
                    .map_err(|e| format!("读取消息序号失败：{e}"))?;

                let notice_id = format!("item-recovery-{turn_id}");
                let notice = ConversationItem::SystemNotice {
                    id: notice_id.clone(),
                    turn_id: Some(turn_id),
                    tone: NoticeTone::Warning,
                    text: "上次运行中断，未完成流式回复与工具状态已标记为待核实，不会自动重放请求。"
                        .into(),
                    created_at: now_ms,
                };
                let payload_json = serde_json::to_string(&notice)
                    .map_err(|e| format!("序列化恢复提示失败：{e}"))?;
                tx.execute(
                    "INSERT OR IGNORE INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 0, 1, ?7)",
                    params![
                        notice_id,
                        thread_id,
                        notice.turn_id(),
                        next_seq,
                        notice.kind_str(),
                        payload_json,
                        now_ms
                    ],
                )
                .map_err(|e| format!("写入恢复提示失败：{e}"))?;
            }
        }

        // 4. Downgrade any crash-leftover `steer` inbox prompts to `followUp` so user input is
        //    never lost and never auto-fired without user visibility after an unexpected restart.
        {
            let mut in_stmt = tx
                .prepare("SELECT id, payload_json FROM thread_inbox WHERE mode = 'steer'")
                .map_err(|e| format!("查询残留插话队列失败：{e}"))?;
            let in_rows: Vec<(String, String)> = in_stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| format!("遍历残留插话队列失败：{e}"))?
                .collect::<Result<_, _>>()
                .map_err(|e| format!("读取残留插话队列失败：{e}"))?;
            drop(in_stmt);

            for (qid, raw_json) in in_rows {
                if let Ok(mut parsed) = serde_json::from_str::<QueuedPromptItem>(&raw_json) {
                    parsed.mode = InboxDeliveryMode::FollowUp;
                    if let Ok(updated_json) = serde_json::to_string(&parsed) {
                        let _ = tx.execute(
                            "UPDATE thread_inbox SET mode = 'followUp', payload_json = ?1 WHERE id = ?2",
                            params![updated_json, qid],
                        );
                    }
                }
            }
        }

        tx.commit()
            .map_err(|e| format!("提交崩溃恢复事务失败：{e}"))?;
        Ok(())
    }

    pub fn get_metadata(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT value FROM metadata WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("读取元数据 {key} 失败：{e}"))
    }

    pub fn set_metadata(&self, key: &str, value: Option<&str>, now_ms: i64) -> Result<(), String> {
        match value {
            Some(v) => {
                self.conn
                    .execute(
                        "INSERT INTO metadata (key, value, updated_at) VALUES (?1, ?2, ?3)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                        params![key, v, now_ms],
                    )
                    .map_err(|e| format!("写入元数据 {key} 失败：{e}"))?;
            }
            None => {
                self.conn
                    .execute("DELETE FROM metadata WHERE key = ?1", params![key])
                    .map_err(|e| format!("删除元数据 {key} 失败：{e}"))?;
            }
        }
        Ok(())
    }

    pub fn list_recent_workspaces(&self) -> Vec<String> {
        self.get_metadata("recent_workspaces")
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .unwrap_or_default()
            .into_iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .take(MAX_RECENT_WORKSPACES)
            .collect()
    }

    pub fn record_recent_workspace(&self, path: &str, now_ms: i64) -> Result<Vec<String>, String> {
        let normalized = normalize_workspace_path_display(path);
        if normalized.is_empty() {
            return Ok(self.list_recent_workspaces());
        }
        let target_key = normalize_workspace_path_key(&normalized);
        let existing = self.list_recent_workspaces();
        let mut next = Vec::with_capacity(MAX_RECENT_WORKSPACES);
        next.push(normalized);
        for item in existing {
            let item_norm = normalize_workspace_path_display(&item);
            if item_norm.is_empty() {
                continue;
            }
            if normalize_workspace_path_key(&item_norm) != target_key {
                next.push(item_norm);
                if next.len() >= MAX_RECENT_WORKSPACES {
                    break;
                }
            }
        }
        let encoded = serde_json::to_string(&next)
            .map_err(|e| format!("序列化最近工作区列表失败：{e}"))?;
        self.set_metadata("recent_workspaces", Some(&encoded), now_ms)?;
        Ok(next)
    }

    pub fn turn_ids_for_segment(
        &self,
        thread_id: &str,
        segment_id: &str,
    ) -> Result<HashSet<String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM turns WHERE thread_id = ?1 AND segment_id = ?2")
            .map_err(|e| format!("查询同段轮次失败：{e}"))?;
        let ids = stmt
            .query_map(params![thread_id, segment_id], |row| row.get::<_, String>(0))
            .map_err(|e| format!("遍历同段轮次失败：{e}"))?
            .collect::<Result<HashSet<_>, _>>()
            .map_err(|e| format!("读取同段轮次失败：{e}"))?;
        Ok(ids)
    }

    pub fn upsert_provider_row(
        &self,
        profile: &ProviderProfile,
        sort_order: i64,
        now_ms: i64,
    ) -> Result<(), String> {
        let models_json = serde_json::to_string(&profile.models)
            .map_err(|e| format!("序列化模型列表失败：{e}"))?;
        let caps_json = serde_json::to_string(&profile.capabilities)
            .map_err(|e| format!("序列化模型能力失败：{e}"))?;
        self.conn
            .execute(
                "INSERT INTO providers (id, name, protocol, endpoint, models_json, default_model, external_consent_granted, verified_at, capabilities_json, sort_order, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    protocol = excluded.protocol,
                    endpoint = excluded.endpoint,
                    models_json = excluded.models_json,
                    default_model = excluded.default_model,
                    external_consent_granted = excluded.external_consent_granted,
                    verified_at = excluded.verified_at,
                    capabilities_json = excluded.capabilities_json,
                    updated_at = excluded.updated_at",
                params![
                    profile.id,
                    profile.name,
                    profile.protocol.as_str(),
                    profile.endpoint,
                    models_json,
                    profile.default_model,
                    i32::from(profile.external_consent_granted),
                    profile.verified_at,
                    caps_json,
                    sort_order,
                    now_ms,
                ],
            )
            .map_err(|e| format!("保存服务商配置失败：{e}"))?;
        Ok(())
    }

    pub fn next_provider_sort_order(&self) -> Result<i64, String> {
        self.conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM providers",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("读取服务商排序失败：{e}"))
    }

    pub fn list_providers(&self, secrets: &dyn SecretStore) -> Result<Vec<ProviderProfile>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, protocol, endpoint, models_json, default_model, external_consent_granted, verified_at, capabilities_json
                 FROM providers ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| format!("查询服务商列表失败：{e}"))?;
        let raw_rows: Vec<(
            String,
            String,
            String,
            String,
            String,
            String,
            i32,
            Option<i64>,
            String,
        )> = stmt
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                ))
            })
            .map_err(|e| format!("遍历服务商列表失败：{e}"))?
            .collect::<Result<_, _>>()
            .map_err(|e| format!("读取服务商记录失败：{e}"))?;

        let mut list = Vec::with_capacity(raw_rows.len());
        for (id, name, proto_str, endpoint, models_json, default_model, consent, verified_at, caps_json) in raw_rows {
            let protocol = WireProtocol::from_db(&proto_str)
                .ok_or_else(|| format!("未知协议类型：{proto_str}"))?;
            let models: Vec<ModelOption> = serde_json::from_str(&models_json)
                .map_err(|e| format!("解析模型列表失败：{e}"))?;
            let capabilities: ModelCapabilities =
                serde_json::from_str(&caps_json).unwrap_or_default();
            let is_local_loopback = validate_endpoint(&endpoint)
                .map(|v| v.is_local_loopback)
                .unwrap_or(false);
            let has_api_key = secrets.has_api_key(&id)?;
            list.push(ProviderProfile {
                id,
                name,
                protocol,
                endpoint,
                has_api_key,
                is_local_loopback,
                models,
                default_model,
                external_consent_granted: consent != 0,
                verified_at,
                capabilities,
            });
        }
        Ok(list)
    }

    pub fn get_provider(
        &self,
        provider_id: &str,
        secrets: &dyn SecretStore,
    ) -> Result<Option<ProviderProfile>, String> {
        let all = self.list_providers(secrets)?;
        Ok(all.into_iter().find(|p| p.id == provider_id))
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM providers WHERE id = ?1", params![provider_id])
            .map_err(|e| format!("删除服务商失败：{e}"))?;
        Ok(())
    }

    pub fn migrate_threads_from_deleted_provider(
        &mut self,
        deleted_provider_id: &str,
        fallback_provider_id: &str,
        fallback_model_id: &str,
        new_segment_prefix: &str,
        now_ms: i64,
    ) -> Result<Vec<String>, String> {
        let rows: Vec<(String, String, Option<String>)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, active_provider_id, pending_switch_json FROM threads")
                .map_err(|e| format!("查询待迁移会话失败：{e}"))?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(|e| format!("遍历待迁移会话失败：{e}"))?;
            mapped
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("读取待迁移会话失败：{e}"))?
        };

        let mut affected = Vec::new();
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启会话迁移事务失败：{e}"))?;
        for (idx, (thread_id, active_provider_id, pending_json)) in rows.into_iter().enumerate() {
            let active_hit = active_provider_id == deleted_provider_id;
            let pending_hit = pending_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<ModelSelection>(s).ok())
                .is_some_and(|sel| sel.provider_id == deleted_provider_id);

            if active_hit {
                let next_seg = format!("{new_segment_prefix}-{idx}");
                if pending_hit {
                    tx.execute(
                        "UPDATE threads
                         SET active_provider_id = ?1, active_model_id = ?2, pending_switch_json = NULL, active_segment_id = ?3, updated_at = ?4
                         WHERE id = ?5",
                        params![
                            fallback_provider_id,
                            fallback_model_id,
                            next_seg,
                            now_ms,
                            thread_id
                        ],
                    )
                    .map_err(|e| format!("迁移受影响会话失败：{e}"))?;
                } else {
                    tx.execute(
                        "UPDATE threads
                         SET active_provider_id = ?1, active_model_id = ?2, active_segment_id = ?3, updated_at = ?4
                         WHERE id = ?5",
                        params![
                            fallback_provider_id,
                            fallback_model_id,
                            next_seg,
                            now_ms,
                            thread_id
                        ],
                    )
                    .map_err(|e| format!("迁移受影响会话失败：{e}"))?;
                }
                affected.push(thread_id);
            } else if pending_hit {
                tx.execute(
                    "UPDATE threads SET pending_switch_json = NULL, updated_at = ?1 WHERE id = ?2",
                    params![now_ms, thread_id],
                )
                .map_err(|e| format!("清理失效待切换模型失败：{e}"))?;
                affected.push(thread_id);
            }
        }
        tx.commit()
            .map_err(|e| format!("提交会话迁移事务失败：{e}"))?;
        Ok(affected)
    }

    pub fn replace_all_providers(
        &mut self,
        profiles: &[ProviderProfile],
        now_ms: i64,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启同步共享服务商事务失败：{e}"))?;
        tx.execute("DELETE FROM providers", [])
            .map_err(|e| format!("清理旧服务商记录失败：{e}"))?;
        for (idx, profile) in profiles.iter().enumerate() {
            let models_json = serde_json::to_string(&profile.models)
                .map_err(|e| format!("序列化模型列表失败：{e}"))?;
            let caps_json = serde_json::to_string(&profile.capabilities)
                .map_err(|e| format!("序列化模型能力失败：{e}"))?;
            tx.execute(
                "INSERT INTO providers (id, name, protocol, endpoint, models_json, default_model, external_consent_granted, verified_at, capabilities_json, sort_order, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    profile.id,
                    profile.name,
                    profile.protocol.as_str(),
                    profile.endpoint,
                    models_json,
                    profile.default_model,
                    i32::from(profile.external_consent_granted),
                    profile.verified_at,
                    caps_json,
                    idx as i64,
                    now_ms,
                ],
            )
            .map_err(|e| format!("写入同步服务商失败：{e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("提交共享服务商同步事务失败：{e}"))
    }

    pub fn set_provider_verified(&self, provider_id: &str, verified_at: i64) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE providers SET verified_at = ?1, updated_at = ?1 WHERE id = ?2",
                params![verified_at, provider_id],
            )
            .map_err(|e| format!("更新服务商验证时间失败：{e}"))?;
        Ok(())
    }

    pub fn set_external_consent(
        &self,
        provider_id: &str,
        granted: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE providers SET external_consent_granted = ?1, updated_at = ?2 WHERE id = ?3",
                params![i32::from(granted), now_ms, provider_id],
            )
            .map_err(|e| format!("更新服务商外发授权失败：{e}"))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_thread(
        &mut self,
        id: &str,
        title: &str,
        scope_label: Option<&str>,
        workspace_root: Option<&str>,
        provider_id: &str,
        model_id: &str,
        segment_id: &str,
        reasoning_effort: ReasoningEffort,
        approval_mode: ApprovalMode,
        context_window_override: Option<u32>,
        now_ms: i64,
    ) -> Result<ThreadRow, String> {
        let clean_override = context_window_override.map(|w| w.clamp(4_096, 2_000_000));
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启创建会话事务失败：{e}"))?;
        tx.execute(
            "INSERT INTO threads (id, title, scope_label, workspace_root, pinned, active_provider_id, active_model_id, pending_switch_json, has_local_history, active_segment_id, updated_at, created_at, reasoning_effort, approval_mode, context_window_override, compaction_summary, compaction_cutoff_seq)
             VALUES (?1, ?2, ?3, ?4, 0, ?5, ?6, NULL, 0, ?7, ?8, ?8, ?9, ?10, ?11, NULL, NULL)",
            params![
                id,
                title,
                scope_label,
                workspace_root,
                provider_id,
                model_id,
                segment_id,
                now_ms,
                reasoning_effort.as_str(),
                approval_mode.as_str(),
                clean_override.map(i64::from),
            ],
        )
        .map_err(|e| format!("写入新会话失败：{e}"))?;
        tx.execute(
            "INSERT INTO history_fts (thread_id, item_id, title, body) VALUES (?1, '', ?2, '')",
            params![id, title],
        )
        .map_err(|e| format!("写入会话标题索引失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交创建会话事务失败：{e}"))?;

        Ok(ThreadRow {
            id: id.to_string(),
            title: title.to_string(),
            scope_label: scope_label.map(str::to_string),
            workspace_root: workspace_root.map(str::to_string),
            worktree_branch: None,
            worktree_base_root: None,
            pinned: false,
            active_provider_id: provider_id.to_string(),
            active_model_id: model_id.to_string(),
            pending_model_switch: None,
            has_local_history: false,
            active_segment_id: segment_id.to_string(),
            updated_at: now_ms,
            reasoning_effort,
            approval_mode,
            fast_mode: false,
            context_window_override: clean_override,
            compaction_summary: None,
            compaction_cutoff_seq: None,
            todos: Vec::new(),
        })
    }

    pub fn set_thread_worktree(
        &self,
        thread_id: &str,
        workspace_root: &str,
        worktree_branch: &str,
        worktree_base_root: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads
                 SET workspace_root = ?1,
                     worktree_branch = ?2,
                     worktree_base_root = ?3,
                     updated_at = MAX(updated_at, ?4)
                 WHERE id = ?5",
                params![
                    workspace_root,
                    worktree_branch,
                    worktree_base_root,
                    now_ms,
                    thread_id,
                ],
            )
            .map_err(|e| format!("更新会话独立 Worktree 绑定失败：{e}"))?;
        Ok(())
    }

    pub fn clear_thread_worktree_to_base(
        &self,
        thread_id: &str,
        base_workspace_root: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads
                 SET workspace_root = ?1,
                     worktree_branch = NULL,
                     worktree_base_root = NULL,
                     updated_at = MAX(updated_at, ?2)
                 WHERE id = ?3",
                params![base_workspace_root, now_ms, thread_id],
            )
            .map_err(|e| format!("还原会话主项目工作区绑定失败：{e}"))?;
        Ok(())
    }

    pub fn count_threads_using_workspace_root(&self, workspace_root: &str) -> Result<usize, String> {
        let count: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM threads WHERE workspace_root = ?1",
                params![workspace_root],
                |r| r.get(0),
            )
            .map_err(|e| format!("查询共享 Worktree 会话数失败：{e}"))?;
        Ok(count.max(0) as usize)
    }

    pub fn get_thread_row(&self, thread_id: &str) -> Result<Option<ThreadRow>, String> {
        self.conn
            .query_row(
                "SELECT id, title, scope_label, workspace_root, active_provider_id, active_model_id, pending_switch_json, has_local_history, active_segment_id, updated_at, reasoning_effort, approval_mode, compaction_summary, compaction_cutoff_seq, todos_json, pinned, context_window_override, fast_mode, worktree_branch, worktree_base_root
                 FROM threads WHERE id = ?1",
                params![thread_id],
                |row| {
                    let pending_raw: Option<String> = row.get(6)?;
                    let pending_model_switch = pending_raw
                        .as_deref()
                        .and_then(|s| serde_json::from_str::<ModelSelection>(s).ok());
                    let effort_raw: String = row.get(10)?;
                    let approval_raw: String = row.get(11)?;
                    let todos_raw: Option<String> = row.get(14)?;
                    let todos = todos_raw
                        .as_deref()
                        .and_then(|s| serde_json::from_str::<Vec<TodoItem>>(s).ok())
                        .unwrap_or_default();
                    let pinned_int: i32 = row.get(15)?;
                    let override_raw: Option<i64> = row.get(16)?;
                    let context_window_override = override_raw
                        .and_then(|n| u32::try_from(n).ok())
                        .filter(|&w| w >= 4_096);
                    let fast_mode_int: i32 = row.get(17).unwrap_or(0);
                    Ok(ThreadRow {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        scope_label: row.get(2)?,
                        workspace_root: row.get(3)?,
                        worktree_branch: row.get(18).unwrap_or(None),
                        worktree_base_root: row.get(19).unwrap_or(None),
                        pinned: pinned_int != 0,
                        active_provider_id: row.get(4)?,
                        active_model_id: row.get(5)?,
                        pending_model_switch,
                        has_local_history: row.get::<_, i32>(7)? != 0,
                        active_segment_id: row.get(8)?,
                        updated_at: row.get(9)?,
                        reasoning_effort: ReasoningEffort::from_db(&effort_raw),
                        approval_mode: ApprovalMode::from_db(&approval_raw),
                        fast_mode: fast_mode_int != 0,
                        context_window_override,
                        compaction_summary: row.get(12)?,
                        compaction_cutoff_seq: row.get(13)?,
                        todos,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("查询会话记录失败：{e}"))
    }

    pub fn list_thread_summaries(
        &self,
        running_threads: &HashSet<String>,
    ) -> Result<Vec<ThreadSummary>, String> {
        self.list_thread_summaries_with_approvals(running_threads, &HashSet::new())
    }

    pub fn list_thread_summaries_with_approvals(
        &self,
        running_threads: &HashSet<String>,
        pending_approval_threads: &HashSet<String>,
    ) -> Result<Vec<ThreadSummary>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT t.id, t.title, t.scope_label, t.workspace_root, t.active_provider_id, t.active_model_id, t.pending_switch_json, t.has_local_history, t.updated_at,
                        (SELECT id FROM turns WHERE thread_id = t.id AND status = 'running' LIMIT 1),
                        t.reasoning_effort, t.approval_mode,
                        (SELECT status FROM turns WHERE thread_id = t.id ORDER BY started_at DESC, rowid DESC LIMIT 1),
                        (SELECT COUNT(*) FROM thread_inbox WHERE thread_id = t.id),
                        t.pinned,
                        t.fast_mode,
                        t.worktree_branch,
                        t.worktree_base_root
                 FROM threads t
                 ORDER BY t.updated_at DESC, t.rowid DESC",
            )
            .map_err(|e| format!("查询会话列表失败：{e}"))?;
        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let pending_raw: Option<String> = row.get(6)?;
                let pending_model_switch = pending_raw
                    .as_deref()
                    .and_then(|s| serde_json::from_str::<ModelSelection>(s).ok());
                let db_running: Option<String> = row.get(9)?;
                let running_turn_id = if running_threads.contains(&id) {
                    db_running.or_else(|| Some("running".into()))
                } else {
                    db_running
                };
                let effort_raw: String = row.get(10)?;
                let approval_raw: String = row.get(11)?;
                let last_status_raw: Option<String> = row.get(12)?;
                let queued_cnt: i64 = row.get(13)?;
                let pinned_int: i32 = row.get(14)?;
                let fast_mode_int: i32 = row.get(15).unwrap_or(0);
                let has_pending_approval = pending_approval_threads.contains(&id);
                Ok(ThreadSummary {
                    id,
                    title: row.get(1)?,
                    scope_label: row.get(2)?,
                    workspace_root: row.get(3)?,
                    worktree_branch: row.get(16).unwrap_or(None),
                    worktree_base_root: row.get(17).unwrap_or(None),
                    pinned: pinned_int != 0,
                    active_provider_id: row.get(4)?,
                    active_model_id: row.get(5)?,
                    pending_model_switch,
                    has_local_history: row.get::<_, i32>(7)? != 0,
                    running_turn_id,
                    has_pending_approval,
                    last_turn_status: last_status_raw.as_deref().map(TurnStatus::from_db),
                    queued_count: queued_cnt.max(0) as u32,
                    updated_at: row.get(8)?,
                    reasoning_effort: ReasoningEffort::from_db(&effort_raw),
                    approval_mode: ApprovalMode::from_db(&approval_raw),
                    fast_mode: fast_mode_int != 0,
                })
            })
            .map_err(|e| format!("遍历会话列表失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取会话摘要失败：{e}"))?;
        Ok(rows)
    }

    pub fn get_thread_summary(
        &self,
        thread_id: &str,
        running_turn_id: Option<String>,
    ) -> Result<Option<ThreadSummary>, String> {
        self.get_thread_summary_ext(thread_id, running_turn_id, false)
    }

    pub fn get_thread_summary_ext(
        &self,
        thread_id: &str,
        running_turn_id: Option<String>,
        has_pending_approval: bool,
    ) -> Result<Option<ThreadSummary>, String> {
        let Some(row) = self.get_thread_row(thread_id)? else {
            return Ok(None);
        };
        let last_status_raw: Option<String> = self
            .conn
            .query_row(
                "SELECT status FROM turns WHERE thread_id = ?1 ORDER BY started_at DESC, rowid DESC LIMIT 1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("查询最近轮次状态失败：{e}"))?;
        let queued_cnt: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM thread_inbox WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(Some(ThreadSummary {
            id: row.id,
            title: row.title,
            scope_label: row.scope_label,
            workspace_root: row.workspace_root,
            worktree_branch: row.worktree_branch,
            worktree_base_root: row.worktree_base_root,
            pinned: row.pinned,
            active_provider_id: row.active_provider_id,
            active_model_id: row.active_model_id,
            pending_model_switch: row.pending_model_switch,
            has_local_history: row.has_local_history,
            running_turn_id,
            has_pending_approval,
            last_turn_status: last_status_raw.as_deref().map(TurnStatus::from_db),
            queued_count: queued_cnt.max(0) as u32,
            updated_at: row.updated_at,
            reasoning_effort: row.reasoning_effort,
            approval_mode: row.approval_mode,
            fast_mode: row.fast_mode,
        }))
    }

    pub fn update_thread_compaction(
        &self,
        thread_id: &str,
        summary: &str,
        cutoff_seq: i64,
        new_segment_id: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads
                 SET compaction_summary = ?1,
                     compaction_cutoff_seq = ?2,
                     active_segment_id = ?3,
                     updated_at = ?4
                 WHERE id = ?5",
                params![summary, cutoff_seq, new_segment_id, now_ms, thread_id],
            )
            .map_err(|e| format!("保存会话上下文压缩摘要失败：{e}"))?;
        Ok(())
    }

    pub fn update_turn_segment(
        &self,
        turn_id: &str,
        new_segment_id: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE turns SET segment_id = ?1 WHERE id = ?2",
                params![new_segment_id, turn_id],
            )
            .map_err(|e| format!("更新运行中轮次分段标识失败：{e}"))?;
        Ok(())
    }

    pub fn update_thread_settings(
        &self,
        thread_id: &str,
        reasoning_effort: ReasoningEffort,
        approval_mode: ApprovalMode,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads SET reasoning_effort = ?1, approval_mode = ?2, updated_at = ?3 WHERE id = ?4",
                params![
                    reasoning_effort.as_str(),
                    approval_mode.as_str(),
                    now_ms,
                    thread_id,
                ],
            )
            .map_err(|e| format!("更新会话推理与审批策略失败：{e}"))?;
        Ok(())
    }

    pub fn update_thread_fast_mode(
        &self,
        thread_id: &str,
        fast_mode: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads SET fast_mode = ?1, updated_at = ?2 WHERE id = ?3",
                params![i32::from(fast_mode), now_ms, thread_id],
            )
            .map_err(|e| format!("更新会话快速模式失败：{e}"))?;
        Ok(())
    }

    pub fn update_thread_context_window_override(
        &self,
        thread_id: &str,
        context_window_override: Option<u32>,
        now_ms: i64,
    ) -> Result<(), String> {
        let turn_cnt: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM turns WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let item_cnt: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM items WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if turn_cnt > 0 || item_cnt > 0 {
            return Err(
                "已有对话记录的会话不支持修改上下文长度，请在新建对话尚未发送前设置".into(),
            );
        }
        let clean = context_window_override.map(|w| i64::from(w.clamp(4_096, 4_000_000)));
        self.conn
            .execute(
                "UPDATE threads SET context_window_override = ?1, updated_at = ?2 WHERE id = ?3",
                params![clean, now_ms, thread_id],
            )
            .map_err(|e| format!("更新会话上下文窗口上限失败：{e}"))?;
        Ok(())
    }

    pub fn set_thread_pinned(&self, thread_id: &str, pinned: bool) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE threads SET pinned = ?1 WHERE id = ?2",
                params![i32::from(pinned), thread_id],
            )
            .map_err(|e| format!("更新会话置顶状态失败：{e}"))?;
        Ok(())
    }

    pub fn update_thread_title(
        &mut self,
        thread_id: &str,
        title: &str,
        now_ms: i64,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启更新标题事务失败：{e}"))?;
        tx.execute(
            "UPDATE threads SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![title, now_ms, thread_id],
        )
        .map_err(|e| format!("更新会话标题失败：{e}"))?;
        tx.execute(
            "UPDATE history_fts SET title = ?1 WHERE thread_id = ?2",
            params![title, thread_id],
        )
        .map_err(|e| format!("同步 FTS 会话标题失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交更新标题事务失败：{e}"))
    }

    pub fn update_thread_model_state(
        &self,
        thread_id: &str,
        active_provider_id: &str,
        active_model_id: &str,
        active_segment_id: &str,
        pending: Option<&ModelSelection>,
        has_local_history: bool,
        now_ms: i64,
    ) -> Result<(), String> {
        let pending_json = pending
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("序列化预约切换模型失败：{e}"))?;
        self.conn
            .execute(
                "UPDATE threads
                 SET active_provider_id = ?1,
                     active_model_id = ?2,
                     active_segment_id = ?3,
                     pending_switch_json = ?4,
                     has_local_history = ?5,
                     updated_at = ?6
                 WHERE id = ?7",
                params![
                    active_provider_id,
                    active_model_id,
                    active_segment_id,
                    pending_json,
                    i32::from(has_local_history),
                    now_ms,
                    thread_id,
                ],
            )
            .map_err(|e| format!("更新会话模型状态失败：{e}"))?;
        Ok(())
    }

    pub fn delete_thread(&mut self, thread_id: &str) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启删除会话事务失败：{e}"))?;
        tx.execute(
            "DELETE FROM history_fts WHERE thread_id = ?1",
            params![thread_id],
        )
        .map_err(|e| format!("清理会话搜索索引失败：{e}"))?;
        tx.execute("DELETE FROM threads WHERE id = ?1", params![thread_id])
            .map_err(|e| format!("删除会话记录失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交删除会话事务失败：{e}"))
    }

    pub fn find_turn_by_command_id(
        &self,
        thread_id: &str,
        client_command_id: &str,
    ) -> Result<Option<TurnRecord>, String> {
        self.conn
            .query_row(
                "SELECT id, thread_id, client_command_id, provider_id, model_id, status, error, started_at, finished_at
                 FROM turns WHERE thread_id = ?1 AND client_command_id = ?2",
                params![thread_id, client_command_id],
                |row| {
                    Ok(TurnRecord {
                        id: row.get(0)?,
                        thread_id: row.get(1)?,
                        client_command_id: row.get(2)?,
                        provider_id: row.get(3)?,
                        model_id: row.get(4)?,
                        status: TurnStatus::from_db(&row.get::<_, String>(5)?),
                        error: row.get(6)?,
                        started_at: row.get(7)?,
                        finished_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(|e| format!("按命令标识查询轮次失败：{e}"))
    }

    pub fn update_thread_todos(
        &self,
        thread_id: &str,
        todos: &[TodoItem],
        now_ms: i64,
    ) -> Result<(), String> {
        let todos_json = if todos.is_empty() {
            None
        } else {
            Some(
                serde_json::to_string(todos)
                    .map_err(|e| format!("序列化任务计划清单失败：{e}"))?,
            )
        };
        self.conn
            .execute(
                "UPDATE threads SET todos_json = ?1, updated_at = MAX(updated_at, ?2) WHERE id = ?3",
                params![todos_json, now_ms, thread_id],
            )
            .map_err(|e| format!("保存任务计划清单失败：{e}"))?;
        Ok(())
    }

    pub fn insert_file_change(&self, row: &FileChangeRow) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO thread_file_changes (
                    id, thread_id, turn_id, action_item_id, undo_token, file_path,
                    existed_before, existed_after, old_sha256, new_sha256, source, undone, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    row.id,
                    row.thread_id,
                    row.turn_id,
                    row.action_item_id,
                    row.undo_token,
                    row.file_path,
                    i32::from(row.existed_before),
                    i32::from(row.existed_after),
                    row.old_sha256,
                    row.new_sha256,
                    row.source.as_str(),
                    i32::from(row.undone),
                    row.created_at,
                ],
            )
            .map_err(|e| format!("写入文件变更账本失败：{e}"))?;
        Ok(())
    }

    pub fn list_file_changes(&self, thread_id: &str) -> Result<Vec<FileChangeRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, thread_id, turn_id, action_item_id, undo_token, file_path,
                        existed_before, existed_after, old_sha256, new_sha256, source, undone, created_at
                 FROM thread_file_changes
                 WHERE thread_id = ?1
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| format!("查询文件变更账本失败：{e}"))?;
        let rows = stmt
            .query_map(params![thread_id], |r| {
                let src_raw: String = r.get(10)?;
                Ok(FileChangeRow {
                    id: r.get(0)?,
                    thread_id: r.get(1)?,
                    turn_id: r.get(2)?,
                    action_item_id: r.get(3)?,
                    undo_token: r.get(4)?,
                    file_path: r.get(5)?,
                    existed_before: r.get::<_, i32>(6)? != 0,
                    existed_after: r.get::<_, i32>(7)? != 0,
                    old_sha256: r.get(8)?,
                    new_sha256: r.get(9)?,
                    source: FileChangeSource::from_db(&src_raw),
                    undone: r.get::<_, i32>(11)? != 0,
                    created_at: r.get(12)?,
                })
            })
            .map_err(|e| format!("遍历文件变更账本失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取文件变更账本失败：{e}"))?;
        Ok(rows)
    }

    pub fn list_file_changes_by_undo_token(
        &self,
        thread_id: &str,
        undo_token: &str,
    ) -> Result<Vec<FileChangeRow>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, thread_id, turn_id, action_item_id, undo_token, file_path,
                        existed_before, existed_after, old_sha256, new_sha256, source, undone, created_at
                 FROM thread_file_changes
                 WHERE thread_id = ?1 AND undo_token = ?2
                 ORDER BY created_at ASC, rowid ASC",
            )
            .map_err(|e| format!("按撤销令牌查询文件变更账本失败：{e}"))?;
        let rows = stmt
            .query_map(params![thread_id, undo_token], |r| {
                let src_raw: String = r.get(10)?;
                Ok(FileChangeRow {
                    id: r.get(0)?,
                    thread_id: r.get(1)?,
                    turn_id: r.get(2)?,
                    action_item_id: r.get(3)?,
                    undo_token: r.get(4)?,
                    file_path: r.get(5)?,
                    existed_before: r.get::<_, i32>(6)? != 0,
                    existed_after: r.get::<_, i32>(7)? != 0,
                    old_sha256: r.get(8)?,
                    new_sha256: r.get(9)?,
                    source: FileChangeSource::from_db(&src_raw),
                    undone: r.get::<_, i32>(11)? != 0,
                    created_at: r.get(12)?,
                })
            })
            .map_err(|e| format!("遍历撤销令牌变更记录失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取撤销令牌变更记录失败：{e}"))?;
        Ok(rows)
    }

    pub fn get_file_change_by_undo_token(
        &self,
        thread_id: &str,
        undo_token: &str,
    ) -> Result<Option<FileChangeRow>, String> {
        Ok(self
            .list_file_changes_by_undo_token(thread_id, undo_token)?
            .into_iter()
            .next())
    }

    pub fn mark_file_changes_undone(
        &mut self,
        thread_id: &str,
        change_ids: &[String],
        action_item_ids: &[String],
        notice_item: &ConversationItem,
        now_ms: i64,
    ) -> Result<Vec<ConversationItem>, String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启标记文件回退事务失败：{e}"))?;

        for cid in change_ids {
            tx.execute(
                "UPDATE thread_file_changes SET undone = 1 WHERE id = ?1 AND thread_id = ?2",
                params![cid, thread_id],
            )
            .map_err(|e| format!("更新文件变更回退标记失败：{e}"))?;
        }

        let mut updated_actions = Vec::new();
        let mut seen_action_ids = HashSet::new();
        for aid in action_item_ids {
            if !seen_action_ids.insert(aid.as_str()) {
                continue;
            }
            let remaining_active: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM thread_file_changes WHERE thread_id = ?1 AND action_item_id = ?2 AND undone = 0",
                    params![thread_id, aid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            if remaining_active > 0 {
                continue;
            }
            let raw_opt: Option<String> = tx
                .query_row(
                    "SELECT payload_json FROM items WHERE id = ?1 AND thread_id = ?2",
                    params![aid, thread_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("读取待标记回退动作失败：{e}"))?;
            if let Some(raw_json) = raw_opt {
                if let Ok(mut item) = serde_json::from_str::<ConversationItem>(&raw_json) {
                    if let ConversationItem::Action {
                        ref mut undone,
                        ref mut undo_token,
                        ref mut detail,
                        ..
                    } = item
                    {
                        *undone = true;
                        *undo_token = None;
                        let suffix = "已撤销";
                        let already_tagged = detail
                            .as_deref()
                            .is_some_and(|d| d.contains("已撤销") || d.contains("已回退"));
                        if !already_tagged {
                            *detail = Some(match detail.take() {
                                Some(prev) if !prev.trim().is_empty() => format!("{prev} · {suffix}"),
                                _ => suffix.to_string(),
                            });
                        }
                        let new_json = serde_json::to_string(&item)
                            .map_err(|e| format!("序列化回退动作失败：{e}"))?;
                        let search_body = item.search_body();
                        tx.execute(
                            "UPDATE items SET payload_json = ?1, search_body = ?2 WHERE id = ?3 AND thread_id = ?4",
                            params![new_json, search_body, aid, thread_id],
                        )
                        .map_err(|e| format!("写回回退动作失败：{e}"))?;
                        if !search_body.trim().is_empty() {
                            sync_fts_item_in_tx(&tx, thread_id, aid, &search_body)?;
                        }
                        updated_actions.push(item);
                    }
                }
            }
        }

        let next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq_order), 0) + 1 FROM items WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("读取消息序号失败：{e}"))?;
        let notice_json =
            serde_json::to_string(notice_item).map_err(|e| format!("序列化回退提示失败：{e}"))?;
        tx.execute(
            "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 0, 0, ?7)",
            params![
                notice_item.id(),
                thread_id,
                notice_item.turn_id(),
                next_seq,
                notice_item.kind_str(),
                notice_json,
                notice_item.created_at(),
            ],
        )
        .map_err(|e| format!("写入回退提示消息失败：{e}"))?;

        tx.execute(
            "UPDATE threads SET updated_at = MAX(updated_at, ?1) WHERE id = ?2",
            params![now_ms, thread_id],
        )
        .map_err(|e| format!("更新会话时间失败：{e}"))?;

        tx.commit()
            .map_err(|e| format!("提交标记文件回退事务失败：{e}"))?;
        Ok(updated_actions)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn begin_turn_atomic(
        &mut self,
        thread_id: &str,
        derived_title: Option<&str>,
        next_settings: Option<(ReasoningEffort, ApprovalMode)>,
        model_state_update: Option<(&str, &str, &str, Option<&ModelSelection>, bool)>,
        switch_item: Option<&ConversationItem>,
        turn: &TurnRecord,
        segment_id: &str,
        turn_context_text: Option<&str>,
        user_item: &ConversationItem,
        assistant_item: &ConversationItem,
        now_ms: i64,
    ) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启轮次启动原子事务失败：{e}"))?;

        if let Some((effort, approval)) = next_settings {
            tx.execute(
                "UPDATE threads SET reasoning_effort = ?1, approval_mode = ?2, updated_at = MAX(updated_at, ?3) WHERE id = ?4",
                params![effort.as_str(), approval.as_str(), now_ms, thread_id],
            )
            .map_err(|e| format!("原子更新会话策略失败：{e}"))?;
        }

        if let Some((prov_id, mod_id, seg_id, pending, has_local)) = model_state_update {
            let pending_json = pending
                .map(serde_json::to_string)
                .transpose()
                .map_err(|e| format!("序列化预约模型状态失败：{e}"))?;
            tx.execute(
                "UPDATE threads
                 SET active_provider_id = ?1,
                     active_model_id = ?2,
                     active_segment_id = ?3,
                     pending_switch_json = ?4,
                     has_local_history = ?5,
                     updated_at = MAX(updated_at, ?6)
                 WHERE id = ?7",
                params![
                    prov_id,
                    mod_id,
                    seg_id,
                    pending_json,
                    i32::from(has_local),
                    now_ms,
                    thread_id,
                ],
            )
            .map_err(|e| format!("原子更新会话模型状态失败：{e}"))?;
        }

        if let Some(new_title) = derived_title {
            tx.execute(
                "UPDATE threads SET title = ?1, updated_at = MAX(updated_at, ?2) WHERE id = ?3",
                params![new_title, now_ms, thread_id],
            )
            .map_err(|e| format!("原子更新首轮会话标题失败：{e}"))?;
            tx.execute(
                "UPDATE history_fts SET title = ?1 WHERE thread_id = ?2",
                params![new_title, thread_id],
            )
            .map_err(|e| format!("原子同步 FTS 会话标题失败：{e}"))?;
        }

        let mut next_seq: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(seq_order), 0) + 1 FROM items WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .map_err(|e| format!("分配原子消息序号失败：{e}"))?;

        if let Some(sw) = switch_item {
            let sw_json =
                serde_json::to_string(sw).map_err(|e| format!("序列化模型切换记录失败：{e}"))?;
            tx.execute(
                "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 0, 0, ?7)",
                params![
                    sw.id(),
                    thread_id,
                    sw.turn_id(),
                    next_seq,
                    sw.kind_str(),
                    sw_json,
                    sw.created_at(),
                ],
            )
            .map_err(|e| format!("写入模型切换消息失败：{e}"))?;
            next_seq += 1;
        }

        tx.execute(
            "INSERT INTO turns (id, thread_id, client_command_id, provider_id, model_id, segment_id, status, error, started_at, finished_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                turn.id,
                turn.thread_id,
                turn.client_command_id,
                turn.provider_id,
                turn.model_id,
                segment_id,
                turn.status.as_str(),
                turn.error,
                turn.started_at,
                turn.finished_at,
            ],
        )
        .map_err(|e| format!("原子写入轮次记录失败：{e}"))?;

        if let Some(ctx_text) = turn_context_text {
            tx.execute(
                "INSERT INTO turn_contexts (turn_id, thread_id, context_text)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(turn_id) DO UPDATE SET context_text = excluded.context_text",
                params![turn.id, thread_id, ctx_text.replace('\0', "")],
            )
            .map_err(|e| format!("原子写入轮次上下文失败：{e}"))?;
        }

        for item in [user_item, assistant_item] {
            let payload_json =
                serde_json::to_string(item).map_err(|e| format!("序列化初始消息失败：{e}"))?;
            let search_body = item.search_body();
            let (streaming, interrupted) = match item {
                ConversationItem::AssistantMessage {
                    streaming,
                    interrupted,
                    ..
                } => (i32::from(*streaming), i32::from(*interrupted)),
                _ => (0, 0),
            };
            tx.execute(
                "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    item.id(),
                    thread_id,
                    item.turn_id(),
                    next_seq,
                    item.kind_str(),
                    payload_json,
                    search_body,
                    streaming,
                    interrupted,
                    item.created_at(),
                ],
            )
            .map_err(|e| format!("原子写入初始消息失败：{e}"))?;
            if !search_body.trim().is_empty() {
                sync_fts_item_in_tx(&tx, thread_id, item.id(), &search_body)?;
            }
            next_seq += 1;
        }

        tx.execute(
            "UPDATE threads SET updated_at = MAX(updated_at, ?1) WHERE id = ?2",
            params![assistant_item.created_at(), thread_id],
        )
        .map_err(|e| format!("原子更新会话活跃时间失败：{e}"))?;

        tx.commit()
            .map_err(|e| format!("提交轮次启动原子事务失败：{e}"))
    }

    pub fn insert_turn(&self, turn: &TurnRecord, segment_id: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO turns (id, thread_id, client_command_id, provider_id, model_id, segment_id, status, error, started_at, finished_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    turn.id,
                    turn.thread_id,
                    turn.client_command_id,
                    turn.provider_id,
                    turn.model_id,
                    segment_id,
                    turn.status.as_str(),
                    turn.error,
                    turn.started_at,
                    turn.finished_at,
                ],
            )
            .map_err(|e| format!("写入轮次记录失败：{e}"))?;
        Ok(())
    }

    pub fn update_turn(
        &self,
        turn_id: &str,
        status: TurnStatus,
        error: Option<&str>,
        finished_at: Option<i64>,
    ) -> Result<TurnRecord, String> {
        self.conn
            .execute(
                "UPDATE turns SET status = ?1, error = ?2, finished_at = ?3 WHERE id = ?4",
                params![status.as_str(), error, finished_at, turn_id],
            )
            .map_err(|e| format!("更新轮次状态失败：{e}"))?;
        self.conn
            .query_row(
                "SELECT id, thread_id, client_command_id, provider_id, model_id, status, error, started_at, finished_at
                 FROM turns WHERE id = ?1",
                params![turn_id],
                |row| {
                    Ok(TurnRecord {
                        id: row.get(0)?,
                        thread_id: row.get(1)?,
                        client_command_id: row.get(2)?,
                        provider_id: row.get(3)?,
                        model_id: row.get(4)?,
                        status: TurnStatus::from_db(&row.get::<_, String>(5)?),
                        error: row.get(6)?,
                        started_at: row.get(7)?,
                        finished_at: row.get(8)?,
                    })
                },
            )
            .map_err(|e| format!("读取更新后轮次失败：{e}"))
    }

    pub fn upsert_item(&mut self, thread_id: &str, item: &ConversationItem) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启消息写入事务失败：{e}"))?;
        Self::write_item(&tx, thread_id, item)?;
        tx.commit()
            .map_err(|e| format!("提交消息写入事务失败：{e}"))
    }

    pub(crate) fn consume_steer(
        &mut self,
        thread_id: &str,
        queue_id: &str,
        item: &ConversationItem,
        context: &str,
    ) -> Result<bool, String> {
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        let claimed = tx
            .execute(
                "DELETE FROM thread_inbox WHERE thread_id = ?1 AND id = ?2 AND mode = 'steer'",
                params![thread_id, queue_id],
            )
            .map_err(|e| e.to_string())?;
        if claimed == 0 {
            return Ok(false);
        }
        Self::write_item(&tx, thread_id, item)?;
        let body = context.replace('\0', "");
        if !body.trim().is_empty() {
            let segment = format!(
                "{}{}\n{body}",
                crate::context::ITEM_CONTEXT_MARKER,
                item.id()
            );
            tx.execute(
                "INSERT INTO turn_contexts (turn_id, thread_id, context_text) VALUES (?1, ?2, ?3)
                 ON CONFLICT(turn_id) DO UPDATE SET context_text = turn_contexts.context_text || excluded.context_text",
                params![item.turn_id(), thread_id, segment],
            ).map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn write_item(
        tx: &rusqlite::Transaction<'_>,
        thread_id: &str,
        item: &ConversationItem,
    ) -> Result<(), String> {
        let payload_json =
            serde_json::to_string(item).map_err(|e| format!("序列化消息失败：{e}"))?;
        let search_body = item.search_body();
        let (streaming, interrupted) = match item {
            ConversationItem::AssistantMessage {
                streaming,
                interrupted,
                ..
            } => (i32::from(*streaming), i32::from(*interrupted)),
            _ => (0, 0),
        };

        let existing_seq: Option<i64> = tx
            .query_row(
                "SELECT seq_order FROM items WHERE id = ?1",
                params![item.id()],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("检查消息是否存在失败：{e}"))?;

        let seq_order = match existing_seq {
            Some(seq) => seq,
            None => tx
                .query_row(
                    "SELECT COALESCE(MAX(seq_order), 0) + 1 FROM items WHERE thread_id = ?1",
                    params![thread_id],
                    |row| row.get(0),
                )
                .map_err(|e| format!("分配消息顺序号失败：{e}"))?,
        };

        tx.execute(
            "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                kind = excluded.kind,
                payload_json = excluded.payload_json,
                search_body = excluded.search_body,
                streaming = excluded.streaming,
                interrupted = excluded.interrupted",
            params![
                item.id(),
                thread_id,
                item.turn_id(),
                seq_order,
                item.kind_str(),
                payload_json,
                search_body,
                streaming,
                interrupted,
                item.created_at(),
            ],
        )
        .map_err(|e| format!("写入消息表失败：{e}"))?;

        tx.execute(
            "UPDATE threads SET updated_at = MAX(updated_at, ?1) WHERE id = ?2",
            params![item.created_at(), thread_id],
        )
        .map_err(|e| format!("更新会话活跃时间失败：{e}"))?;

        sync_fts_item_in_tx(tx, thread_id, item.id(), &search_body)
    }

    pub fn upsert_operation(
        &self,
        op_id: &str,
        thread_id: &str,
        turn_id: &str,
        item_id: &str,
        state: OperationState,
        note: Option<&str>,
        now_ms: i64,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO operations (id, thread_id, turn_id, item_id, state, note, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                    state = excluded.state,
                    note = excluded.note,
                    updated_at = excluded.updated_at",
                params![op_id, thread_id, turn_id, item_id, state.as_str(), note, now_ms],
            )
            .map_err(|e| format!("保存工具操作状态失败：{e}"))?;
        Ok(())
    }

    pub fn get_operation_binding(
        &self,
        op_id: &str,
    ) -> Result<Option<(String, String, String)>, String> {
        self.conn
            .query_row(
                "SELECT thread_id, turn_id, item_id FROM operations WHERE id = ?1",
                params![op_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| format!("查询后台操作关联失败：{e}"))
    }

    pub fn delete_operation(&self, op_id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM operations WHERE id = ?1", params![op_id])
            .map_err(|e| format!("删除临时操作记录失败：{e}"))?;
        Ok(())
    }

    pub fn get_item(&self, item_id: &str) -> Result<Option<ConversationItem>, String> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM items WHERE id = ?1",
                params![item_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("读取消息条目失败：{e}"))?;
        match raw {
            Some(json_str) => serde_json::from_str::<ConversationItem>(&json_str)
                .map(Some)
                .map_err(|e| format!("解析消息条目失败：{e}")),
            None => Ok(None),
        }
    }

    pub fn get_item_for_thread(
        &self,
        thread_id: &str,
        item_id: &str,
    ) -> Result<Option<ConversationItem>, String> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM items WHERE id = ?1 AND thread_id = ?2",
                params![item_id, thread_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("读取会话消息条目失败：{e}"))?;
        match raw {
            Some(json_str) => serde_json::from_str::<ConversationItem>(&json_str)
                .map(Some)
                .map_err(|e| format!("解析会话消息条目失败：{e}")),
            None => Ok(None),
        }
    }

    pub fn list_items_with_seq(
        &self,
        thread_id: &str,
    ) -> Result<Vec<(i64, ConversationItem)>, String> {
        let mut item_stmt = self
            .conn
            .prepare(
                "SELECT seq_order, payload_json FROM items WHERE thread_id = ?1 ORDER BY seq_order ASC",
            )
            .map_err(|e| format!("查询会话带序号消息失败：{e}"))?;
        let raw_items = item_stmt
            .query_map(params![thread_id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| format!("遍历会话带序号消息失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取会话带序号消息失败：{e}"))?;

        let mut items = Vec::with_capacity(raw_items.len());
        for (seq, raw) in raw_items {
            let parsed: ConversationItem =
                serde_json::from_str(&raw).map_err(|e| format!("反序列化消息失败：{e}"))?;
            items.push((seq, parsed));
        }
        Ok(items)
    }

    pub fn upsert_turn_context(
        &self,
        thread_id: &str,
        turn_id: &str,
        context_text: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO turn_contexts (turn_id, thread_id, context_text)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(turn_id) DO UPDATE SET context_text = excluded.context_text",
                params![turn_id, thread_id, context_text.replace('\0', "")],
            )
            .map_err(|e| format!("保存轮次上下文摘录失败：{e}"))?;
        Ok(())
    }

    pub fn last_turn_context(&self, thread_id: &str) -> Result<Option<String>, String> {
        self.conn.query_row(
            "SELECT c.context_text FROM turns t LEFT JOIN turn_contexts c ON c.turn_id = t.id
             WHERE t.thread_id = ?1 ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1",
            [thread_id], |row| row.get::<_, Option<String>>(0),
        ).optional().map(Option::flatten).map_err(|e| e.to_string())
    }

    pub fn list_turn_contexts(
        &self,
        thread_id: &str,
    ) -> Result<std::collections::HashMap<String, String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT turn_id, context_text FROM turn_contexts WHERE thread_id = ?1")
            .map_err(|e| format!("查询轮次上下文摘录失败：{e}"))?;
        let rows = stmt
            .query_map(params![thread_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("遍历轮次上下文摘录失败：{e}"))?
            .collect::<Result<std::collections::HashMap<_, _>, _>>()
            .map_err(|e| format!("读取轮次上下文摘录失败：{e}"))?;
        Ok(rows)
    }

    pub fn insert_continuation(&self, cont: &StoredContinuation) -> Result<(), String> {
        if cont.data.is_empty() {
            return Ok(());
        }
        let json = serde_json::to_string(&cont.data)
            .map_err(|e| format!("序列化续接元数据失败：{e}"))?;
        self.conn
            .execute(
                "INSERT INTO provider_continuations (
                    id, thread_id, turn_id, assistant_item_id, segment_id,
                    provider_id, endpoint, protocol, model_id, adapter_version,
                    history_prefix_hash, continuation_json, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    cont.id,
                    cont.thread_id,
                    cont.turn_id,
                    cont.assistant_item_id,
                    cont.segment_id,
                    cont.provider_id,
                    cont.endpoint,
                    cont.protocol.as_str(),
                    cont.model_id,
                    cont.adapter_version,
                    cont.history_prefix_hash,
                    json,
                    cont.created_at,
                ],
            )
            .map_err(|e| format!("写入原生续接表失败：{e}"))?;
        Ok(())
    }

    pub fn list_continuations(&self, thread_id: &str) -> Result<Vec<StoredContinuation>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, thread_id, turn_id, assistant_item_id, segment_id, provider_id, endpoint, protocol, model_id, adapter_version, history_prefix_hash, continuation_json, created_at
                 FROM provider_continuations WHERE thread_id = ?1 ORDER BY rowid ASC",
            )
            .map_err(|e| format!("查询续接记录失败：{e}"))?;
        let rows = stmt
            .query_map(params![thread_id], |row| {
                let proto_str: String = row.get(7)?;
                let cont_raw: String = row.get(11)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    proto_str,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    cont_raw,
                    row.get::<_, i64>(12)?,
                ))
            })
            .map_err(|e| format!("遍历续接记录失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取续接记录失败：{e}"))?;

        let mut list = Vec::with_capacity(rows.len());
        for (
            id,
            thread_id,
            turn_id,
            assistant_item_id,
            segment_id,
            provider_id,
            endpoint,
            proto_str,
            model_id,
            adapter_version,
            history_prefix_hash,
            cont_raw,
            created_at,
        ) in rows
        {
            let Some(protocol) = WireProtocol::from_db(&proto_str) else {
                continue;
            };
            let Ok(data) = serde_json::from_str::<ContinuationData>(&cont_raw) else {
                continue;
            };
            list.push(StoredContinuation {
                id,
                thread_id,
                turn_id,
                assistant_item_id,
                segment_id,
                provider_id,
                endpoint,
                protocol,
                model_id,
                adapter_version,
                history_prefix_hash,
                data,
                created_at,
            });
        }
        Ok(list)
    }

    pub fn load_snapshot(
        &self,
        thread_id: &str,
        latest_seq: u64,
    ) -> Result<Option<ThreadSnapshot>, String> {
        let Some(row) = self.get_thread_row(thread_id)? else {
            return Ok(None);
        };

        let mut turn_stmt = self
            .conn
            .prepare(
                "SELECT id, thread_id, client_command_id, provider_id, model_id, status, error, started_at, finished_at
                 FROM turns WHERE thread_id = ?1 ORDER BY started_at ASC, rowid ASC",
            )
            .map_err(|e| format!("查询会话轮次失败：{e}"))?;
        let turns = turn_stmt
            .query_map(params![thread_id], |r| {
                Ok(TurnRecord {
                    id: r.get(0)?,
                    thread_id: r.get(1)?,
                    client_command_id: r.get(2)?,
                    provider_id: r.get(3)?,
                    model_id: r.get(4)?,
                    status: TurnStatus::from_db(&r.get::<_, String>(5)?),
                    error: r.get(6)?,
                    started_at: r.get(7)?,
                    finished_at: r.get(8)?,
                })
            })
            .map_err(|e| format!("遍历会话轮次失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取会话轮次失败：{e}"))?;

        let mut item_stmt = self
            .conn
            .prepare("SELECT payload_json FROM items WHERE thread_id = ?1 ORDER BY seq_order ASC")
            .map_err(|e| format!("查询会话消息失败：{e}"))?;
        let raw_items = item_stmt
            .query_map(params![thread_id], |r| r.get::<_, String>(0))
            .map_err(|e| format!("遍历会话消息失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取会话消息失败：{e}"))?;

        let mut items = Vec::with_capacity(raw_items.len());
        for raw in raw_items {
            let parsed: ConversationItem =
                serde_json::from_str(&raw).map_err(|e| format!("反序列化消息失败：{e}"))?;
            items.push(parsed);
        }

        let queued_prompts = self.list_queued_prompts(thread_id)?;

        Ok(Some(ThreadSnapshot {
            id: row.id,
            title: row.title,
            scope_label: row.scope_label,
            workspace_root: row.workspace_root,
            worktree_branch: row.worktree_branch,
            worktree_base_root: row.worktree_base_root,
            pinned: row.pinned,
            active_provider_id: row.active_provider_id,
            active_model_id: row.active_model_id,
            pending_model_switch: row.pending_model_switch,
            has_local_history: row.has_local_history,
            turns,
            items,
            queued_prompts,
            todos: row.todos,
            net_file_diffs: Vec::new(),
            latest_seq,
            updated_at: row.updated_at,
            reasoning_effort: row.reasoning_effort,
            approval_mode: row.approval_mode,
            fast_mode: row.fast_mode,
            context_window_override: row.context_window_override,
            context_usage: None,
        }))
    }

    pub fn list_queued_prompts(&self, thread_id: &str) -> Result<Vec<QueuedPromptItem>, String> {
        self.queued_prompts_in_mode(thread_id, None)
    }

    pub(crate) fn queued_prompts_in_mode(
        &self,
        thread_id: &str,
        mode: Option<&str>,
    ) -> Result<Vec<QueuedPromptItem>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT payload_json FROM thread_inbox WHERE thread_id = ?1 AND (?2 IS NULL OR mode = ?2) ORDER BY rowid ASC",
            )
            .map_err(|e| format!("查询会话排队消息失败：{e}"))?;
        let raw_list = stmt
            .query_map(params![thread_id, mode], |r| r.get::<_, String>(0))
            .map_err(|e| format!("遍历会话排队消息失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取会话排队消息失败：{e}"))?;
        let mut out = Vec::with_capacity(raw_list.len());
        for raw in raw_list {
            if let Ok(item) = serde_json::from_str::<QueuedPromptItem>(&raw) {
                out.push(item);
            }
        }
        Ok(out)
    }

    pub fn find_queued_prompt_by_command_id(
        &self,
        thread_id: &str,
        client_command_id: &str,
    ) -> Result<Option<QueuedPromptItem>, String> {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM thread_inbox WHERE thread_id = ?1 AND client_command_id = ?2",
                params![thread_id, client_command_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("按命令标识查询排队消息失败：{e}"))?;
        match raw {
            Some(s) => serde_json::from_str::<QueuedPromptItem>(&s)
                .map(Some)
                .map_err(|e| format!("反序列化排队消息失败：{e}")),
            None => Ok(None),
        }
    }

    pub fn enqueue_prompt_item(
        &self,
        item: &QueuedPromptItem,
    ) -> Result<Vec<QueuedPromptItem>, String> {
        let json =
            serde_json::to_string(item).map_err(|e| format!("序列化排队消息失败：{e}"))?;
        self.conn
            .execute(
                "INSERT INTO thread_inbox (id, thread_id, client_command_id, mode, payload_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(thread_id, client_command_id) DO NOTHING",
                params![
                    item.id,
                    item.thread_id,
                    item.client_command_id,
                    item.mode.as_str(),
                    json,
                    item.created_at,
                ],
            )
            .map_err(|e| format!("写入会话排队消息失败：{e}"))?;
        self.list_queued_prompts(&item.thread_id)
    }

    pub fn cancel_queued_prompt(
        &self,
        thread_id: &str,
        queue_id: &str,
    ) -> Result<(bool, Vec<QueuedPromptItem>), String> {
        let removed = self
            .conn
            .execute(
                "DELETE FROM thread_inbox WHERE id = ?1 AND thread_id = ?2",
                params![queue_id, thread_id],
            )
            .map_err(|e| format!("撤回排队消息失败：{e}"))?;
        let remaining = self.list_queued_prompts(thread_id)?;
        Ok((removed > 0, remaining))
    }

    pub fn pop_steer_prompts(&mut self, thread_id: &str) -> Result<Vec<QueuedPromptItem>, String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启认领插话消息事务失败：{e}"))?;
        let raw_list: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT payload_json FROM thread_inbox WHERE thread_id = ?1 AND mode = 'steer' ORDER BY rowid ASC",
                )
                .map_err(|e| format!("查询待消费插话消息失败：{e}"))?;
            let rows = stmt
                .query_map(params![thread_id], |r| r.get::<_, String>(0))
                .map_err(|e| format!("遍历待消费插话消息失败：{e}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("读取待消费插话消息失败：{e}"))?;
            rows
        };
        if !raw_list.is_empty() {
            tx.execute(
                "DELETE FROM thread_inbox WHERE thread_id = ?1 AND mode = 'steer'",
                params![thread_id],
            )
            .map_err(|e| format!("清理已消费插话消息失败：{e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("提交认领插话消息事务失败：{e}"))?;
        let mut out = Vec::with_capacity(raw_list.len());
        for raw in raw_list {
            if let Ok(p) = serde_json::from_str::<QueuedPromptItem>(&raw) {
                out.push(p);
            }
        }
        Ok(out)
    }

    pub fn pop_next_followup_prompt(
        &mut self,
        thread_id: &str,
    ) -> Result<Option<QueuedPromptItem>, String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启认领后续排队消息事务失败：{e}"))?;
        let found: Option<(String, String)> = tx
            .query_row(
                "SELECT id, payload_json FROM thread_inbox WHERE thread_id = ?1 AND mode = 'followUp' ORDER BY rowid ASC LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("查询下一条排队消息失败：{e}"))?;
        let Some((qid, raw)) = found else {
            return Ok(None);
        };
        tx.execute(
            "DELETE FROM thread_inbox WHERE id = ?1 AND thread_id = ?2",
            params![qid, thread_id],
        )
        .map_err(|e| format!("删除已认领排队消息失败：{e}"))?;
        tx.commit()
            .map_err(|e| format!("提交认领后续排队消息事务失败：{e}"))?;
        let parsed = serde_json::from_str::<QueuedPromptItem>(&raw)
            .map_err(|e| format!("反序列化排队消息失败：{e}"))?;
        Ok(Some(parsed))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn fork_thread_history(
        &mut self,
        source_thread_id: &str,
        new_thread_id: &str,
        new_segment_id: &str,
        custom_title: Option<&str>,
        up_to_turn_id: Option<&str>,
        before_turn: bool,
        mode_override: Option<ForkMode>,
        now_ms: i64,
        mut next_id_fn: impl FnMut(&str) -> String,
    ) -> Result<(), String> {
        let effective_mode = mode_override.unwrap_or_else(|| {
            if before_turn {
                ForkMode::RetryEdit
            } else {
                ForkMode::Inclusive
            }
        });
        let effective_before_turn = matches!(effective_mode, ForkMode::RetryEdit) || before_turn;

        let src_row = self
            .get_thread_row(source_thread_id)?
            .ok_or_else(|| format!("未找到源对话：{source_thread_id}"))?;
        let src_snap = self
            .load_snapshot(source_thread_id, 0)?
            .ok_or_else(|| format!("加载源对话快照失败：{source_thread_id}"))?;
        let items_with_seq = self.list_items_with_seq(source_thread_id)?;
        let turn_contexts = self.list_turn_contexts(source_thread_id)?;

        if effective_mode == ForkMode::SummarySeed {
            let target_turn_id = up_to_turn_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    src_snap
                        .turns
                        .iter()
                        .rev()
                        .find(|t| t.status != TurnStatus::Running)
                        .map(|t| t.id.clone())
                });
            let mut user_excerpt = String::new();
            let mut assistant_excerpt = String::new();
            for (_, item) in &items_with_seq {
                if target_turn_id
                    .as_deref()
                    .map_or(true, |tid| item.turn_id() == Some(tid))
                {
                    match item {
                        ConversationItem::UserMessage { text, .. } if !text.trim().is_empty() => {
                            user_excerpt = text.trim().chars().take(480).collect();
                        }
                        ConversationItem::AssistantMessage { text, .. }
                            if !text.trim().is_empty() =>
                        {
                            assistant_excerpt = text.trim().chars().take(1_600).collect();
                        }
                        _ => {}
                    }
                }
            }
            let summary_seed = format!(
                "【源会话结论摘要（净空分叉背景）】\n- 源主题：{}\n- 前序提问：{}\n- 核心结论：\n{}",
                src_row.title,
                if user_excerpt.is_empty() {
                    "（无文本提问）"
                } else {
                    user_excerpt.as_str()
                },
                if assistant_excerpt.is_empty() {
                    "（无已完成回复）"
                } else {
                    assistant_excerpt.as_str()
                }
            );
            let fork_title = custom_title
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    let base = src_row.title.trim();
                    let stripped = base
                        .strip_suffix(" · 分叉")
                        .or_else(|| base.strip_suffix(" · 摘要分叉"))
                        .unwrap_or(base);
                    format!("{stripped} · 摘要分叉")
                });
            let notice_item = ConversationItem::SystemNotice {
                id: next_id_fn("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: "已携带本轮结论摘要创建净空分叉（剥离早期历史与工具输出以节省上下文空间）"
                    .into(),
                created_at: now_ms,
            };
            let notice_json = serde_json::to_string(&notice_item)
                .map_err(|e| format!("序列化净空分叉提示失败：{e}"))?;

            let tx = self
                .conn
                .transaction()
                .map_err(|e| format!("开启净空分叉事务失败：{e}"))?;
            tx.execute(
                "INSERT INTO threads (
                    id, title, scope_label, workspace_root, worktree_branch, worktree_base_root, pinned, active_provider_id, active_model_id,
                    pending_switch_json, has_local_history, active_segment_id, updated_at, created_at,
                    reasoning_effort, approval_mode, fast_mode, context_window_override, compaction_summary, compaction_cutoff_seq, todos_json
                ) VALUES (?1, ?2, ?3, ?4, ?15, ?16, 0, ?5, ?6, NULL, ?7, ?8, ?9, ?9, ?10, ?11, ?12, ?13, ?14, 1, NULL)",
                params![
                    new_thread_id,
                    fork_title,
                    src_row.scope_label,
                    src_row.workspace_root,
                    src_row.active_provider_id,
                    src_row.active_model_id,
                    i32::from(src_row.has_local_history),
                    new_segment_id,
                    now_ms,
                    src_row.reasoning_effort.as_str(),
                    src_row.approval_mode.as_str(),
                    i32::from(src_row.fast_mode),
                    src_row.context_window_override.map(i64::from),
                    summary_seed,
                    src_row.worktree_branch,
                    src_row.worktree_base_root,
                ],
            )
            .map_err(|e| format!("创建净空分叉会话失败：{e}"))?;
            tx.execute(
                "INSERT INTO history_fts (thread_id, item_id, title, body) VALUES (?1, '', ?2, '')",
                params![new_thread_id, fork_title],
            )
            .map_err(|e| format!("写入净空分叉标题索引失败：{e}"))?;
            tx.execute(
                "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
                 VALUES (?1, ?2, NULL, 1, 'systemNotice', ?3, '', 0, 0, ?4)",
                params![notice_item.id(), new_thread_id, notice_json, now_ms],
            )
            .map_err(|e| format!("写入净空分叉提示消息失败：{e}"))?;
            tx.commit()
                .map_err(|e| format!("提交净空分叉事务失败：{e}"))?;
            return Ok(());
        }

        // Only settled turns (`status != Running`) can be included in a fork
        let settled_turns: Vec<&TurnRecord> = src_snap
            .turns
            .iter()
            .filter(|t| t.status != TurnStatus::Running)
            .collect();

        let included_turns: Vec<&TurnRecord> = match up_to_turn_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(target_tid) => {
                let pos = src_snap
                    .turns
                    .iter()
                    .position(|t| t.id == target_tid)
                    .ok_or_else(|| format!("未在源对话中找到指定轮次：{target_tid}"))?;
                let slice_end = if effective_before_turn { pos } else { pos + 1 };
                src_snap.turns[..slice_end]
                    .iter()
                    .filter(|t| t.status != TurnStatus::Running)
                    .collect()
            }
            None => settled_turns,
        };

        let included_turn_ids: HashSet<&str> =
            included_turns.iter().map(|t| t.id.as_str()).collect();

        // Cutoff seq for turn-less items (like ModelSwitch / manual SystemNotice) when slicing up to a turn
        let max_allowed_seq: Option<i64> = if up_to_turn_id.is_some() {
            if included_turn_ids.is_empty() {
                Some(0)
            } else {
                items_with_seq
                    .iter()
                    .rev()
                    .find(|(_, it)| it.turn_id().is_some_and(|tid| included_turn_ids.contains(tid)))
                    .map(|(seq, _)| *seq)
            }
        } else {
            None
        };

        let mut turn_id_map = std::collections::HashMap::<String, String>::new();
        for tr in &included_turns {
            turn_id_map.insert(tr.id.clone(), next_id_fn("turn"));
        }

        let mut item_id_map = std::collections::HashMap::<String, String>::new();
        let mut filtered_seq_items: Vec<(i64, ConversationItem)> = Vec::new();
        for (seq, item) in items_with_seq {
            let keep = match item.turn_id() {
                Some(tid) => included_turn_ids.contains(tid),
                None => max_allowed_seq.map_or(true, |max_s| seq <= max_s),
            };
            if keep {
                item_id_map.insert(item.id().to_string(), next_id_fn("item"));
                filtered_seq_items.push((seq, item));
            }
        }

        // Preserve compaction summary only if all compacted items remain covered in the forked prefix
        let (forked_summary, forked_cutoff_seq) = match (
            src_row.compaction_summary.as_deref(),
            src_row.compaction_cutoff_seq,
        ) {
            (Some(sum), Some(src_cut)) if max_allowed_seq.map_or(true, |max_s| max_s >= src_cut) => {
                let mapped_cut = filtered_seq_items
                    .iter()
                    .enumerate()
                    .filter(|(_, (old_seq, _))| *old_seq <= src_cut)
                    .map(|(idx, _)| (idx + 1) as i64)
                    .last();
                match mapped_cut {
                    Some(c) => (Some(sum.to_string()), Some(c)),
                    None => (None, None),
                }
            }
            _ => (None, None),
        };

        let fork_title = custom_title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                let base = src_row.title.trim();
                let stripped = base.strip_suffix(" · 分叉").unwrap_or(base);
                format!("{stripped} · 分叉")
            });

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启会话分叉事务失败：{e}"))?;

        let forked_todos_json = if src_row.todos.is_empty() {
            None
        } else {
            serde_json::to_string(&src_row.todos).ok()
        };

        tx.execute(
            "INSERT INTO threads (
                id, title, scope_label, workspace_root, worktree_branch, worktree_base_root, pinned, active_provider_id, active_model_id,
                pending_switch_json, has_local_history, active_segment_id, updated_at, created_at,
                reasoning_effort, approval_mode, fast_mode, context_window_override, compaction_summary, compaction_cutoff_seq, todos_json
            ) VALUES (?1, ?2, ?3, ?4, ?17, ?18, 0, ?5, ?6, NULL, ?7, ?8, ?9, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
            params![
                new_thread_id,
                fork_title,
                src_row.scope_label,
                src_row.workspace_root,
                src_row.active_provider_id,
                src_row.active_model_id,
                i32::from(src_row.has_local_history && !included_turns.is_empty()),
                new_segment_id,
                now_ms,
                src_row.reasoning_effort.as_str(),
                src_row.approval_mode.as_str(),
                i32::from(src_row.fast_mode),
                src_row.context_window_override.map(i64::from),
                forked_summary,
                forked_cutoff_seq,
                forked_todos_json,
                src_row.worktree_branch,
                src_row.worktree_base_root,
            ],
        )
        .map_err(|e| format!("创建分叉会话失败：{e}"))?;

        tx.execute(
            "INSERT INTO history_fts (thread_id, item_id, title, body) VALUES (?1, '', ?2, '')",
            params![new_thread_id, fork_title],
        )
        .map_err(|e| format!("写入分叉会话标题索引失败：{e}"))?;

        for tr in &included_turns {
            let new_tid = turn_id_map.get(&tr.id).unwrap();
            let fork_cmd_id = format!("fork-{new_tid}");
            // Store forked turns under a legacy/prior segment (`fork-prior-seg`) so subsequent turns
            // cleanly compile portable history across any model without requiring non-existent continuations.
            tx.execute(
                "INSERT INTO turns (id, thread_id, client_command_id, provider_id, model_id, segment_id, status, error, started_at, finished_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    new_tid,
                    new_thread_id,
                    fork_cmd_id,
                    tr.provider_id,
                    tr.model_id,
                    "fork-prior-seg",
                    tr.status.as_str(),
                    tr.error,
                    tr.started_at,
                    tr.finished_at,
                ],
            )
            .map_err(|e| format!("克隆分叉会话轮次失败：{e}"))?;

            if let Some(ctx_text) = turn_contexts.get(&tr.id) {
                let (first, steers) = crate::context::split_turn_context(ctx_text);
                let mut cloned = first.to_owned();
                for (old_id, body) in steers {
                    if let Some(new_id) = item_id_map.get(old_id) {
                        cloned.push_str(&format!("{}{new_id}\n{body}", crate::context::ITEM_CONTEXT_MARKER));
                    }
                }
                tx.execute(
                    "INSERT INTO turn_contexts (turn_id, thread_id, context_text) VALUES (?1, ?2, ?3)",
                    params![new_tid, new_thread_id, cloned],
                )
                .map_err(|e| format!("克隆分叉轮次上下文失败：{e}"))?;
            }
        }

        for (idx, (_, mut item)) in filtered_seq_items.into_iter().enumerate() {
            let new_iid = item_id_map.get(item.id()).cloned().unwrap_or_else(|| next_id_fn("item"));
            match &mut item {
                ConversationItem::UserMessage { id, turn_id, .. } => {
                    *id = new_iid.clone();
                    if let Some(mapped) = turn_id_map.get(turn_id) {
                        *turn_id = mapped.clone();
                    }
                }
                ConversationItem::AssistantMessage {
                    id,
                    turn_id,
                    streaming,
                    ..
                } => {
                    *id = new_iid.clone();
                    *streaming = false;
                    if let Some(mapped) = turn_id_map.get(turn_id) {
                        *turn_id = mapped.clone();
                    }
                }
                ConversationItem::Action {
                    id,
                    turn_id,
                    assistant_item_id,
                    operation_id,
                    undo_token,
                    ..
                } => {
                    *id = new_iid.clone();
                    if let Some(mapped) = turn_id_map.get(turn_id) {
                        *turn_id = mapped.clone();
                    }
                    if let Some(aid) = assistant_item_id.as_mut() {
                        if let Some(mapped_aid) = item_id_map.get(aid) {
                            *aid = mapped_aid.clone();
                        }
                    }
                    *operation_id = None;
                    *undo_token = None;
                }
                ConversationItem::Approval {
                    id,
                    turn_id,
                    decision,
                    cancelled,
                    ..
                } => {
                    *id = new_iid.clone();
                    if let Some(mapped) = turn_id_map.get(turn_id) {
                        *turn_id = mapped.clone();
                    }
                    if decision.is_none() {
                        *cancelled = true;
                    }
                }
                ConversationItem::UserInputRequest {
                    id,
                    turn_id,
                    answers,
                    skipped,
                    cancelled,
                    ..
                } => {
                    *id = new_iid.clone();
                    if let Some(mapped) = turn_id_map.get(turn_id) {
                        *turn_id = mapped.clone();
                    }
                    if answers.is_none() && !*skipped {
                        *cancelled = true;
                    }
                }
                ConversationItem::ModelSwitch { id, turn_id, .. }
                | ConversationItem::SystemNotice { id, turn_id, .. } => {
                    *id = new_iid.clone();
                    if let Some(tid) = turn_id.as_mut() {
                        if let Some(mapped) = turn_id_map.get(tid) {
                            *tid = mapped.clone();
                        }
                    }
                }
            }

            let seq_order = (idx + 1) as i64;
            let payload_json =
                serde_json::to_string(&item).map_err(|e| format!("序列化克隆消息失败：{e}"))?;
            let search_body = item.search_body();
            let interrupted = match &item {
                ConversationItem::AssistantMessage { interrupted, .. } => i32::from(*interrupted),
                _ => 0,
            };
            tx.execute(
                "INSERT INTO items (id, thread_id, turn_id, seq_order, kind, payload_json, search_body, streaming, interrupted, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)",
                params![
                    item.id(),
                    new_thread_id,
                    item.turn_id(),
                    seq_order,
                    item.kind_str(),
                    payload_json,
                    search_body,
                    interrupted,
                    item.created_at(),
                ],
            )
            .map_err(|e| format!("写入分叉会话消息失败：{e}"))?;

            if !search_body.trim().is_empty() {
                sync_fts_item_in_tx(&tx, new_thread_id, item.id(), &search_body)?;
            }
        }

        tx.commit()
            .map_err(|e| format!("提交会话分叉事务失败：{e}"))?;
        Ok(())
    }

    pub fn build_history_overview(
        &self,
        running_threads: &HashSet<String>,
        now_ms: i64,
    ) -> Result<HistoryOverview, String> {
        let summaries = self.list_thread_summaries(running_threads)?;
        const DAY_MS: i64 = 86_400_000;
        let today_start = now_ms - (now_ms.rem_euclid(DAY_MS));
        let yesterday_start = today_start - DAY_MS;
        let week_start = today_start - 7 * DAY_MS;

        let mut today = Vec::new();
        let mut yesterday = Vec::new();
        let mut prev7 = Vec::new();
        let mut older = Vec::new();

        for s in summaries {
            if s.updated_at >= today_start {
                today.push(s);
            } else if s.updated_at >= yesterday_start {
                yesterday.push(s);
            } else if s.updated_at >= week_start {
                prev7.push(s);
            } else {
                older.push(s);
            }
        }

        let mut groups = Vec::new();
        for (bucket, threads) in [
            (HistoryBucket::Today, today),
            (HistoryBucket::Yesterday, yesterday),
            (HistoryBucket::Previous7Days, prev7),
            (HistoryBucket::Older, older),
        ] {
            if !threads.is_empty() {
                groups.push(HistoryGroup {
                    bucket,
                    label: bucket.label().to_string(),
                    threads,
                });
            }
        }

        Ok(HistoryOverview { groups })
    }

    pub fn search_history(&self, query: &str, limit: usize) -> Result<HistorySearchResult, String> {
        self.search_history_scoped(query, None, limit)
    }

    pub fn search_history_scoped(
        &self,
        query: &str,
        workspace_root: Option<&str>,
        limit: usize,
    ) -> Result<HistorySearchResult, String> {
        let trimmed = query.trim();
        let max_hits = limit.clamp(1, 100);
        let ws_filter_key = workspace_root
            .map(normalize_workspace_path_key)
            .filter(|k| !k.is_empty());
        let matches_ws = |candidate: &Option<String>| -> bool {
            match ws_filter_key.as_deref() {
                None => true,
                Some(expected) => candidate
                    .as_deref()
                    .map(normalize_workspace_path_key)
                    .is_some_and(|actual| actual == expected),
            }
        };

        if trimmed.is_empty() {
            let summaries = self.list_thread_summaries(&HashSet::new())?;
            let hits = summaries
                .into_iter()
                .filter(|t| matches_ws(&t.workspace_root))
                .take(max_hits)
                .map(|t| HistorySearchHit {
                    thread_id: t.id,
                    thread_title: t.title.clone(),
                    item_id: None,
                    snippet: t.title,
                    scope_label: t.scope_label,
                    workspace_root: t.workspace_root,
                    updated_at: t.updated_at,
                })
                .collect();
            return Ok(HistorySearchResult {
                query: String::new(),
                match_strategy: SearchStrategy::RecentOverview,
                hits,
            });
        }

        let char_count = trimmed.chars().count();
        let has_like_wildcards = trimmed.contains(['%', '_', '\\']);
        let scan_limit = if ws_filter_key.is_some() {
            (max_hits * 6).min(300)
        } else {
            max_hits
        };

        if char_count >= 3 && !has_like_wildcards {
            if let Ok(raw_hits) = self.search_via_fts5(trimmed, scan_limit) {
                let hits: Vec<HistorySearchHit> = raw_hits
                    .into_iter()
                    .filter(|h| matches_ws(&h.workspace_root))
                    .take(max_hits)
                    .collect();
                if !hits.is_empty() {
                    return Ok(HistorySearchResult {
                        query: trimmed.to_string(),
                        match_strategy: SearchStrategy::Fts5Trigram,
                        hits,
                    });
                }
            }
        }

        let raw_fallback = self.search_via_like_fallback(trimmed, scan_limit)?;
        let hits = raw_fallback
            .into_iter()
            .filter(|h| matches_ws(&h.workspace_root))
            .take(max_hits)
            .collect();
        Ok(HistorySearchResult {
            query: trimmed.to_string(),
            match_strategy: SearchStrategy::SubstringFallback,
            hits,
        })
    }

    fn search_via_fts5(
        &self,
        needle: &str,
        max_hits: usize,
    ) -> Result<Vec<HistorySearchHit>, String> {
        let escaped_phrase = format!("\"{}\"", needle.replace('"', "\"\""));
        let mut stmt = self
            .conn
            .prepare(
                "SELECT f.thread_id, f.item_id, t.title, f.body, t.scope_label, t.workspace_root, t.updated_at
                 FROM history_fts f
                 JOIN threads t ON t.id = f.thread_id
                 WHERE history_fts MATCH ?1
                 ORDER BY t.updated_at DESC, CASE WHEN f.item_id != '' THEN 0 ELSE 1 END ASC
                 LIMIT ?2",
            )
            .map_err(|e| format!("准备 FTS5 查询失败：{e}"))?;

        let raw = stmt
            .query_map(params![escaped_phrase, max_hits as i64 * 2], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
            .map_err(|e| format!("执行 FTS5 查询失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取 FTS5 查询结果失败：{e}"))?;

        let mut hits = Vec::new();
        let mut seen = HashSet::new();
        for (thread_id, item_id_raw, title, body, scope_label, workspace_root, updated_at) in raw {
            let source_text = if !body.is_empty() && contains_ignore_case(&body, needle) {
                &body
            } else if contains_ignore_case(&title, needle) {
                &title
            } else {
                continue;
            };
            let key = format!("{thread_id}:{item_id_raw}");
            if !seen.insert(key) {
                continue;
            }
            let snippet = build_snippet(source_text, needle, 28);
            hits.push(HistorySearchHit {
                thread_id,
                thread_title: title,
                item_id: (!item_id_raw.is_empty()).then_some(item_id_raw),
                snippet,
                scope_label,
                workspace_root,
                updated_at,
            });
            if hits.len() >= max_hits {
                break;
            }
        }
        Ok(hits)
    }

    fn search_via_like_fallback(
        &self,
        needle: &str,
        max_hits: usize,
    ) -> Result<Vec<HistorySearchHit>, String> {
        let pattern = format!("%{}%", escape_like(needle));
        let mut hits = Vec::new();
        let mut seen = HashSet::new();

        // 1. Match conversation items first for precise message jump (`item_id`)
        let mut item_stmt = self
            .conn
            .prepare(
                "SELECT i.thread_id, i.id, t.title, i.search_body, t.scope_label, t.workspace_root, t.updated_at
                 FROM items i
                 JOIN threads t ON t.id = i.thread_id
                 WHERE i.search_body != '' AND i.search_body LIKE ?1 ESCAPE '\\'
                 ORDER BY t.updated_at DESC, i.seq_order DESC
                 LIMIT ?2",
            )
            .map_err(|e| format!("准备短词消息检索失败：{e}"))?;

        let item_rows = item_stmt
            .query_map(params![pattern, max_hits as i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })
            .map_err(|e| format!("执行短词消息检索失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取短词消息检索结果失败：{e}"))?;

        for (thread_id, item_id, title, body, scope_label, workspace_root, updated_at) in item_rows {
            if !contains_ignore_case(&body, needle) {
                continue;
            }
            let key = format!("{thread_id}:{item_id}");
            if seen.insert(key) {
                hits.push(HistorySearchHit {
                    thread_id,
                    thread_title: title,
                    item_id: Some(item_id),
                    snippet: build_snippet(&body, needle, 28),
                    scope_label,
                    workspace_root,
                    updated_at,
                });
                if hits.len() >= max_hits {
                    return Ok(hits);
                }
            }
        }

        // 2. Also match thread titles
        let mut title_stmt = self
            .conn
            .prepare(
                "SELECT id, title, scope_label, workspace_root, updated_at
                 FROM threads
                 WHERE title LIKE ?1 ESCAPE '\\'
                 ORDER BY updated_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| format!("准备短词标题检索失败：{e}"))?;

        let title_rows = title_stmt
            .query_map(params![pattern, max_hits as i64], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                ))
            })
            .map_err(|e| format!("执行短词标题检索失败：{e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("读取短词标题结果失败：{e}"))?;

        for (thread_id, title, scope_label, workspace_root, updated_at) in title_rows {
            if !contains_ignore_case(&title, needle) {
                continue;
            }
            let has_thread_hit = hits.iter().any(|h| h.thread_id == thread_id);
            if !has_thread_hit {
                hits.push(HistorySearchHit {
                    thread_id,
                    thread_title: title.clone(),
                    item_id: None,
                    snippet: build_snippet(&title, needle, 28),
                    scope_label,
                    workspace_root,
                    updated_at,
                });
                if hits.len() >= max_hits {
                    break;
                }
            }
        }

        Ok(hits)
    }
}

fn sync_fts_item_in_tx(
    tx: &rusqlite::Transaction<'_>,
    thread_id: &str,
    item_id: &str,
    body: &str,
) -> Result<(), String> {
    tx.execute(
        "DELETE FROM history_fts WHERE thread_id = ?1 AND item_id = ?2",
        params![thread_id, item_id],
    )
    .map_err(|e| format!("清理旧 FTS 条目失败：{e}"))?;
    if body.trim().is_empty() {
        return Ok(());
    }
    let title: String = tx
        .query_row(
            "SELECT title FROM threads WHERE id = ?1",
            params![thread_id],
            |row| row.get(0),
        )
        .unwrap_or_default();
    tx.execute(
        "INSERT INTO history_fts (thread_id, item_id, title, body) VALUES (?1, ?2, ?3, ?4)",
        params![thread_id, item_id, title, body],
    )
    .map_err(|e| format!("写入 FTS 条目失败：{e}"))?;
    Ok(())
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 4);
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            other => out.push(other),
        }
    }
    out
}

fn find_char_match_ignore_case(haystack: &str, needle: &str) -> Option<(usize, usize)> {
    let hay_chars: Vec<char> = haystack.chars().collect();
    let needle_lower: Vec<String> = needle.chars().map(|c| c.to_lowercase().collect()).collect();
    if needle_lower.is_empty() || needle_lower.len() > hay_chars.len() {
        return None;
    }
    for start in 0..=(hay_chars.len() - needle_lower.len()) {
        let matched = hay_chars[start..start + needle_lower.len()]
            .iter()
            .zip(needle_lower.iter())
            .all(|(hc, nl)| hc.to_lowercase().collect::<String>() == *nl);
        if matched {
            return Some((start, needle_lower.len()));
        }
    }
    None
}

fn contains_ignore_case(haystack: &str, needle: &str) -> bool {
    find_char_match_ignore_case(haystack, needle).is_some()
}

pub fn build_snippet(text: &str, needle: &str, radius_chars: usize) -> String {
    let normalized: String = text
        .chars()
        .map(|c| if matches!(c, '\r' | '\n' | '\t') { ' ' } else { c })
        .collect();
    let chars: Vec<char> = normalized.chars().collect();
    let Some((match_start, match_len)) = find_char_match_ignore_case(&normalized, needle) else {
        let preview: String = chars.iter().take(radius_chars * 2).collect();
        return if chars.len() > radius_chars * 2 {
            format!("{preview}…")
        } else {
            preview
        };
    };

    let slice_start = match_start.saturating_sub(radius_chars);
    let slice_end = (match_start + match_len + radius_chars).min(chars.len());
    let mut snippet = String::new();
    if slice_start > 0 {
        snippet.push('…');
    }
    snippet.extend(chars[slice_start..slice_end].iter());
    if slice_end < chars.len() {
        snippet.push('…');
    }
    snippet
}

/// Normalizes a workspace path for consistent storage and display across Windows
/// verbatim (`\\?\`), UNC (`\\?\UNC\`), slash direction, and trailing slashes
/// while preserving drive roots such as `D:\`.
pub fn normalize_workspace_path_display(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let without_verbatim =
        if trimmed.len() >= 8 && trimmed[..8].eq_ignore_ascii_case(r"\\?\UNC\") {
            format!(r"\\{}", &trimmed[8..])
        } else if let Some(rest) = trimmed.strip_prefix(r"\\?\") {
            rest.to_string()
        } else if trimmed.len() >= 8 && trimmed[..8].eq_ignore_ascii_case("//?/UNC/") {
            format!(r"\\{}", &trimmed[8..])
        } else if let Some(rest) = trimmed.strip_prefix("//?/") {
            rest.to_string()
        } else {
            trimmed.to_string()
        };

    let unified = without_verbatim.replace('/', "\\");
    let is_unc = unified.starts_with(r"\\");
    let body = if is_unc {
        unified.trim_start_matches('\\')
    } else {
        unified.as_str()
    };
    let mut collapsed = String::with_capacity(unified.len());
    if is_unc {
        collapsed.push_str(r"\\");
    }
    let mut prev_slash = false;
    for ch in body.chars() {
        if ch == '\\' {
            if !prev_slash {
                collapsed.push('\\');
                prev_slash = true;
            }
        } else {
            collapsed.push(ch);
            prev_slash = false;
        }
    }

    let mut out = collapsed;
    while out.ends_with('\\') {
        if out.len() == 3
            && out.as_bytes()[0].is_ascii_alphabetic()
            && out.as_bytes()[1] == b':'
        {
            break;
        }
        if out == "\\" || out == r"\\" {
            break;
        }
        out.pop();
    }
    out
}

pub fn normalize_workspace_path_key(raw: &str) -> String {
    normalize_workspace_path_display(raw).to_lowercase()
}
