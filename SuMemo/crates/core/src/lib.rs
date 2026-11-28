use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use sumemo_protocol::{
    AppSettings, CreateFolderInput, CreateItemInput, EdgeDock, Folder, Item, ItemKind, ItemStatus,
    NoteColor, OpenStickyInput, PatchStickyInput, PinLayer, RenameFolderInput, SearchHit,
    StickyWidgetType, StickyWindowConfig, UpdateItemInput, WorkspaceSnapshot,
};

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn generate_id(prefix: &str) -> String {
    let ts = now_ms();
    let seq = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{ts:x}_{seq:04x}")
}

pub fn strip_markdown_to_plain(md: &str) -> String {
    let mut out = String::with_capacity(md.len());
    for line in md.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            continue;
        }
        // Skip base64/remote image URL payloads while preserving alt text if present
        if trimmed.starts_with("![") {
            if let Some(end_alt) = trimmed.find("](") {
                let alt = trimmed[2..end_alt].trim();
                if !alt.is_empty() {
                    if !out.is_empty() {
                        out.push(' ');
                    }
                    out.push_str(alt);
                }
                continue;
            }
        }
        let cleaned = trimmed
            .trim_start_matches('#')
            .trim_start_matches("- [ ]")
            .trim_start_matches("- [x]")
            .trim_start_matches("- [X]")
            .trim_start_matches('-')
            .trim_start_matches('*')
            .trim_start_matches('>')
            .trim();
        if !cleaned.is_empty() {
            if !out.is_empty() {
                out.push(' ');
            }
            for ch in cleaned.chars() {
                if ch != '`' && ch != '*' && ch != '_' && ch != '=' && ch != '~' {
                    out.push(ch);
                }
            }
        }
    }
    out
}

fn escape_like_pattern(raw: &str) -> String {
    let mut escaped = String::with_capacity(raw.len() + 4);
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            _ => escaped.push(ch),
        }
    }
    escaped
}

fn escape_fts_phrase(raw: &str) -> String {
    let clean = raw.replace('"', "\"\"");
    format!("\"{clean}\"")
}

fn build_snippet(title: &str, plain: &str, query: &str) -> String {
    let source = if plain.trim().is_empty() { title } else { plain };
    let chars: Vec<char> = source.chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    let lower_source = source.to_lowercase();
    let lower_query = query.to_lowercase();
    let start_char = if let Some(byte_idx) = lower_source.find(&lower_query) {
        let char_pos = lower_source[..byte_idx].chars().count();
        char_pos.saturating_sub(18)
    } else {
        0
    };
    let end_char = (start_char + 64).min(chars.len());
    let mut slice: String = chars[start_char..end_char].iter().collect();
    if start_char > 0 {
        slice.insert(0, '…');
    }
    if end_char < chars.len() {
        slice.push('…');
    }
    slice
}

const SCHEMA_SQL: &str = r#"
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'folder',
    color TEXT NOT NULL DEFAULT 'default',
    sort_order REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'note',
    title TEXT NOT NULL DEFAULT '',
    content_md TEXT NOT NULL DEFAULT '',
    plain_text TEXT NOT NULL DEFAULT '',
    folder_id TEXT NOT NULL DEFAULT 'inbox' REFERENCES folders(id) ON DELETE RESTRICT,
    parent_id TEXT REFERENCES items(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'open',
    importance INTEGER NOT NULL DEFAULT 0,
    urgency INTEGER NOT NULL DEFAULT 0,
    start_at INTEGER,
    due_at INTEGER,
    all_day INTEGER NOT NULL DEFAULT 0,
    rrule TEXT,
    lunar_rule TEXT,
    color_token TEXT NOT NULL DEFAULT 'default',
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    sort_order REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER,
    trashed_at INTEGER,
    sync_version INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_items_folder ON items(folder_id);
CREATE INDEX IF NOT EXISTS idx_items_kind_status ON items(kind, status, trashed_at);
CREATE INDEX IF NOT EXISTS idx_items_due ON items(due_at);

CREATE TABLE IF NOT EXISTS tags (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS item_tags (
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (item_id, tag_id)
);

CREATE TABLE IF NOT EXISTS sticky_windows (
    id TEXT PRIMARY KEY,
    widget_type TEXT NOT NULL DEFAULT 'board',
    target_item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
    target_folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    title TEXT NOT NULL DEFAULT 'SuMemo 贴条',
    color_token TEXT NOT NULL DEFAULT 'default',
    pos_x REAL NOT NULL DEFAULT -1,
    pos_y REAL NOT NULL DEFAULT -1,
    width REAL NOT NULL DEFAULT 380,
    height REAL NOT NULL DEFAULT 680,
    monitor_id TEXT,
    pin_layer TEXT NOT NULL DEFAULT 'normal',
    click_through INTEGER NOT NULL DEFAULT 0,
    edge_dock TEXT NOT NULL DEFAULT 'none',
    opacity REAL NOT NULL DEFAULT 0.94,
    collapsed INTEGER NOT NULL DEFAULT 0,
    visible INTEGER NOT NULL DEFAULT 1,
    tabs_json TEXT,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    trigger_at INTEGER NOT NULL,
    offset_minutes INTEGER NOT NULL DEFAULT 0,
    channel TEXT NOT NULL DEFAULT 'toast',
    state TEXT NOT NULL DEFAULT 'pending',
    snooze_until INTEGER
);

CREATE TABLE IF NOT EXISTS item_revisions (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    content_md TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS focus_sessions (
    id TEXT PRIMARY KEY,
    item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
    planned_seconds INTEGER NOT NULL,
    actual_seconds INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    outcome TEXT NOT NULL DEFAULT 'completed'
);

CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
    title,
    plain_text,
    content='items',
    content_rowid='rowid',
    tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
    INSERT INTO items_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
END;

CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, plain_text) VALUES ('delete', old.rowid, old.title, old.plain_text);
END;

CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE ON items BEGIN
    INSERT INTO items_fts(items_fts, rowid, title, plain_text) VALUES ('delete', old.rowid, old.title, old.plain_text);
    INSERT INTO items_fts(rowid, title, plain_text) VALUES (new.rowid, new.title, new.plain_text);
END;
"#;

pub struct SuMemoStore {
    conn: Mutex<Connection>,
    revision: AtomicU64,
    db_path: Option<PathBuf>,
}

impl SuMemoStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create SuMemo data directory: {e}"))?;
        }
        let conn = Connection::open(&path)
            .map_err(|e| format!("Failed to open SQLite database {}: {e}", path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(|e| format!("Failed to enable WAL mode: {e}"))?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| format!("Failed to configure synchronous pragma: {e}"))?;
        conn.pragma_update(None, "busy_timeout", 5000_i64)
            .map_err(|e| format!("Failed to configure busy_timeout: {e}"))?;
        Self::init_with_conn(conn, Some(path))
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("Failed to open in-memory SQLite: {e}"))?;
        Self::init_with_conn(conn, None)
    }

    fn init_with_conn(conn: Connection, db_path: Option<PathBuf>) -> Result<Self, String> {
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("Failed to initialize SuMemo schema: {e}"))?;
        // Safe incremental column migration for existing databases
        let mut has_tabs_json = false;
        {
            let mut stmt = conn
                .prepare("PRAGMA table_info(sticky_windows)")
                .map_err(|e| format!("Failed to inspect sticky_windows schema: {e}"))?;
            let cols = stmt
                .query_map([], |r| r.get::<_, String>(1))
                .map_err(|e| format!("Failed to read sticky_windows columns: {e}"))?;
            for col in cols {
                if col.map_err(|e| format!("Column decode error: {e}"))? == "tabs_json" {
                    has_tabs_json = true;
                    break;
                }
            }
        }
        if !has_tabs_json {
            conn.execute("ALTER TABLE sticky_windows ADD COLUMN tabs_json TEXT", [])
                .map_err(|e| format!("Failed to migrate sticky_windows.tabs_json: {e}"))?;
        }
        let store = Self {
            conn: Mutex::new(conn),
            revision: AtomicU64::new(1),
            db_path,
        };
        store.ensure_seed_data()?;
        Ok(store)
    }

    pub fn db_path(&self) -> Option<&Path> {
        self.db_path.as_deref()
    }

    pub fn current_revision(&self) -> u64 {
        self.revision.load(Ordering::SeqCst)
    }

    fn bump_revision(&self) -> u64 {
        self.revision.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn ensure_seed_data(&self) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let folder_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM folders", [], |r| r.get(0))
            .map_err(|e| format!("Failed to count folders: {e}"))?;
        let now = now_ms();
        if folder_count == 0 {
            let defaults = [
                ("inbox", "收集箱", "inbox", "default", 0.0_f64),
                ("work", "工作项目", "briefcase", "sky", 10.0_f64),
                ("life", "日常灵感", "sparkles", "amber", 20.0_f64),
            ];
            for (id, name, icon, color, sort_order) in defaults {
                conn.execute(
                    "INSERT INTO folders (id, name, icon, color, sort_order, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![id, name, icon, color, sort_order, now, now],
                )
                .map_err(|e| format!("Failed to seed default folder {id}: {e}"))?;
            }
        }

        let item_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM items", [], |r| r.get(0))
            .map_err(|e| format!("Failed to count items: {e}"))?;
        if item_count == 0 {
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed to begin seed transaction: {e}"))?;
            let today_due = now + 4 * 3600 * 1000;
            let tomorrow_due = now + 26 * 3600 * 1000;

            let seed_items: [(&str, &str, &str, &str, &str, bool, bool, Option<i64>, &str, bool, &[&str]); 4] = [
                (
                    "item_welcome_note",
                    "note",
                    "欢迎使用 SuMemo 桌面便签",
                    "把常用的便签、待办和四象限直接贴在 Windows 桌面上：\n\n- 点击右上角 **贴到桌面** 即可弹出无边框多标签桌面大贴条\n- 贴片支持贴桌面底层（不占任务栏）、置顶、鼠标穿透与透明度调节\n- 按 `Ctrl+K` 毫秒秒搜中文便签与待办，按 `Alt+N` 一键唤起贴条\n\n- [ ] 试试在正文中直接点击勾选框，或另起一行输入 `[] ` 加空格\n- [ ] 选中任意文字体验悬浮格式条，或直接 `Ctrl+V` 粘贴截图",
                    "inbox",
                    true,
                    false,
                    None,
                    "amber",
                    true,
                    &["指南", "桌面贴片"],
                ),
                (
                    "item_q1_demo",
                    "todo",
                    "确认今日核心交付并勾选完成",
                    "重要且紧急的任务会自动落入四象限第一象限（立即行动）。",
                    "work",
                    true,
                    true,
                    Some(today_due),
                    "rose",
                    false,
                    &["重点", "今日"],
                ),
                (
                    "item_q2_demo",
                    "todo",
                    "规划本周日历与四象限节奏",
                    "重要但不紧急的长期事项建议固定时间块推进。",
                    "work",
                    true,
                    false,
                    Some(tomorrow_due),
                    "sage",
                    false,
                    &["规划"],
                ),
                (
                    "item_q3_demo",
                    "todo",
                    "整理桌面贴片透明度与纸色卡",
                    "可在便签属性或贴片设置中切换 12 种护眼纸色与 5 套 SuKit 主题。",
                    "life",
                    false,
                    true,
                    Some(today_due),
                    "sky",
                    false,
                    &["外观"],
                ),
            ];

            for (idx, (id, kind, title, md, folder_id, imp, urg, due, color, pinned, tags)) in
                seed_items.iter().enumerate()
            {
                let plain = strip_markdown_to_plain(md);
                let sort_order = (idx as f64) * 10.0;
                tx.execute(
                    "INSERT INTO items (
                        id, kind, title, content_md, plain_text, folder_id, status,
                        importance, urgency, due_at, color_token, pinned, sort_order,
                        created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                    params![
                        id,
                        kind,
                        title,
                        md,
                        plain,
                        folder_id,
                        if *imp { 1 } else { 0 },
                        if *urg { 1 } else { 0 },
                        due,
                        color,
                        if *pinned { 1 } else { 0 },
                        sort_order,
                        now,
                        now
                    ],
                )
                .map_err(|e| format!("Failed to seed item {id}: {e}"))?;

                for tag_name in *tags {
                    Self::attach_tag_tx(&tx, id, tag_name)?;
                }
            }
            tx.commit()
                .map_err(|e| format!("Failed to commit seed transaction: {e}"))?;
        }
        Ok(())
    }

    fn attach_tag_tx(tx: &Connection, item_id: &str, raw_name: &str) -> Result<(), String> {
        let name = raw_name.trim();
        if name.is_empty() {
            return Ok(());
        }
        let existing_id: Option<String> = tx
            .query_row(
                "SELECT id FROM tags WHERE name = ?1 COLLATE NOCASE",
                params![name],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to query tag {name}: {e}"))?;
        let tag_id = match existing_id {
            Some(id) => id,
            None => {
                let id = generate_id("tag");
                tx.execute(
                    "INSERT INTO tags (id, name) VALUES (?1, ?2)",
                    params![id, name],
                )
                .map_err(|e| format!("Failed to insert tag {name}: {e}"))?;
                id
            }
        };
        tx.execute(
            "INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?1, ?2)",
            params![item_id, tag_id],
        )
        .map_err(|e| format!("Failed to link tag {name}: {e}"))?;
        Ok(())
    }

    fn replace_item_tags_tx(
        tx: &Connection,
        item_id: &str,
        tags: &[String],
    ) -> Result<(), String> {
        tx.execute("DELETE FROM item_tags WHERE item_id = ?1", params![item_id])
            .map_err(|e| format!("Failed to clear item tags: {e}"))?;
        for tag in tags {
            Self::attach_tag_tx(tx, item_id, tag)?;
        }
        Ok(())
    }

    fn load_tags_map(conn: &Connection) -> Result<HashMap<String, Vec<String>>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT it.item_id, t.name
                 FROM item_tags it
                 JOIN tags t ON t.id = it.tag_id
                 ORDER BY t.name COLLATE NOCASE ASC",
            )
            .map_err(|e| format!("Failed to prepare tag map query: {e}"))?;
        let mut map: HashMap<String, Vec<String>> = HashMap::new();
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| format!("Failed to read tag map: {e}"))?;
        for row in rows {
            let (item_id, name) = row.map_err(|e| format!("Failed to decode tag row: {e}"))?;
            map.entry(item_id).or_default().push(name);
        }
        Ok(map)
    }

    fn query_item_by_id(conn: &Connection, id: &str) -> Result<Option<Item>, String> {
        let mut tags_map = Self::load_tags_map(conn)?;
        conn.query_row(
            "SELECT id, kind, title, content_md, folder_id, parent_id, status,
                    importance, urgency, start_at, due_at, all_day, color_token,
                    pinned, archived, sort_order, created_at, updated_at,
                    completed_at, trashed_at, sync_version
             FROM items WHERE id = ?1",
            params![id],
            |row| {
                let item_id: String = row.get(0)?;
                Ok(Item {
                    tags: tags_map.remove(&item_id).unwrap_or_default(),
                    id: item_id,
                    kind: ItemKind::from_db(&row.get::<_, String>(1)?),
                    title: row.get(2)?,
                    content_md: row.get(3)?,
                    folder_id: row.get(4)?,
                    parent_id: row.get(5)?,
                    status: ItemStatus::from_db(&row.get::<_, String>(6)?),
                    importance: row.get::<_, i64>(7)? != 0,
                    urgency: row.get::<_, i64>(8)? != 0,
                    start_at: row.get(9)?,
                    due_at: row.get(10)?,
                    all_day: row.get::<_, i64>(11)? != 0,
                    color_token: NoteColor::from_db(&row.get::<_, String>(12)?),
                    pinned: row.get::<_, i64>(13)? != 0,
                    archived: row.get::<_, i64>(14)? != 0,
                    sort_order: row.get(15)?,
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                    completed_at: row.get(18)?,
                    trashed_at: row.get(19)?,
                    sync_version: row.get(20)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to read item {id}: {e}"))
    }

    fn query_settings_inner(conn: &Connection) -> Result<AppSettings, String> {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM app_settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to load settings: {e}"))?;
        match raw {
            Some(json) => serde_json::from_str(&json)
                .map_err(|e| format!("Failed to parse app settings: {e}")),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        Self::query_settings_inner(&conn)
    }

    pub fn update_settings(&self, settings: AppSettings) -> Result<(AppSettings, u64), String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let json = serde_json::to_string(&settings)
            .map_err(|e| format!("Failed to serialize settings: {e}"))?;
        conn.execute(
            "INSERT INTO app_settings (key, value_json) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
            params![json],
        )
        .map_err(|e| format!("Failed to persist settings: {e}"))?;
        let rev = self.bump_revision();
        Ok((settings, rev))
    }

    pub fn snapshot(&self) -> Result<WorkspaceSnapshot, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let mut folders = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, name, icon, color, sort_order, created_at, updated_at
                     FROM folders ORDER BY sort_order ASC, created_at ASC",
                )
                .map_err(|e| format!("Failed to prepare folders query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(Folder {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        icon: row.get(2)?,
                        color: row.get(3)?,
                        sort_order: row.get(4)?,
                        created_at: row.get(5)?,
                        updated_at: row.get(6)?,
                    })
                })
                .map_err(|e| format!("Failed to query folders: {e}"))?;
            for row in rows {
                folders.push(row.map_err(|e| format!("Failed to decode folder: {e}"))?);
            }
        }

        let mut tags_map = Self::load_tags_map(&conn)?;
        let mut items = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT id, kind, title, content_md, folder_id, parent_id, status,
                            importance, urgency, start_at, due_at, all_day, color_token,
                            pinned, archived, sort_order, created_at, updated_at,
                            completed_at, trashed_at, sync_version
                     FROM items
                     ORDER BY pinned DESC, sort_order ASC, updated_at DESC",
                )
                .map_err(|e| format!("Failed to prepare items query: {e}"))?;
            let rows = stmt
                .query_map([], |row| {
                    let item_id: String = row.get(0)?;
                    Ok(Item {
                        tags: tags_map.remove(&item_id).unwrap_or_default(),
                        id: item_id,
                        kind: ItemKind::from_db(&row.get::<_, String>(1)?),
                        title: row.get(2)?,
                        content_md: row.get(3)?,
                        folder_id: row.get(4)?,
                        parent_id: row.get(5)?,
                        status: ItemStatus::from_db(&row.get::<_, String>(6)?),
                        importance: row.get::<_, i64>(7)? != 0,
                        urgency: row.get::<_, i64>(8)? != 0,
                        start_at: row.get(9)?,
                        due_at: row.get(10)?,
                        all_day: row.get::<_, i64>(11)? != 0,
                        color_token: NoteColor::from_db(&row.get::<_, String>(12)?),
                        pinned: row.get::<_, i64>(13)? != 0,
                        archived: row.get::<_, i64>(14)? != 0,
                        sort_order: row.get(15)?,
                        created_at: row.get(16)?,
                        updated_at: row.get(17)?,
                        completed_at: row.get(18)?,
                        trashed_at: row.get(19)?,
                        sync_version: row.get(20)?,
                    })
                })
                .map_err(|e| format!("Failed to query items: {e}"))?;
            for row in rows {
                items.push(row.map_err(|e| format!("Failed to decode item: {e}"))?);
            }
        }

        let mut all_tags = Vec::new();
        {
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT t.name
                     FROM tags t
                     JOIN item_tags it ON it.tag_id = t.id
                     JOIN items i ON i.id = it.item_id
                     WHERE i.trashed_at IS NULL
                     ORDER BY t.name COLLATE NOCASE ASC",
                )
                .map_err(|e| format!("Failed to prepare tags query: {e}"))?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| format!("Failed to query tags: {e}"))?;
            for row in rows {
                all_tags.push(row.map_err(|e| format!("Failed to decode tag: {e}"))?);
            }
        }

        let sticky_windows = Self::list_sticky_windows_inner(&conn)?;
        let settings = Self::query_settings_inner(&conn)?;

        Ok(WorkspaceSnapshot {
            revision: self.current_revision(),
            folders,
            items,
            tags: all_tags,
            sticky_windows,
            settings,
        })
    }

    pub fn create_item(&self, input: CreateItemInput) -> Result<(Item, u64), String> {
        let mut conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to begin create_item transaction: {e}"))?;
        let id = generate_id("item");
        let now = now_ms();
        let kind = input.kind.unwrap_or(ItemKind::Note);
        let title = input.title.trim().to_string();
        let content_md = input.content_md.unwrap_or_default();
        let plain_text = strip_markdown_to_plain(&content_md);
        let folder_id = input.folder_id.unwrap_or_else(|| "inbox".to_string());
        let importance = input.importance.unwrap_or(false);
        let urgency = input.urgency.unwrap_or(false);
        let all_day = input.all_day.unwrap_or(false);
        let color_token = input.color_token.unwrap_or(NoteColor::Default);
        let pinned = input.pinned.unwrap_or(false);
        let min_sort: Option<f64> = tx
            .query_row("SELECT MIN(sort_order) FROM items", [], |r| r.get(0))
            .optional()
            .map_err(|e| format!("Failed to query sort order: {e}"))?
            .flatten();
        let sort_order = min_sort.unwrap_or(10.0) - 10.0;

        tx.execute(
            "INSERT INTO items (
                id, kind, title, content_md, plain_text, folder_id, parent_id, status,
                importance, urgency, start_at, due_at, all_day, color_token, pinned,
                archived, sort_order, created_at, updated_at, sync_version
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, ?15, ?16, ?17, 1)",
            params![
                id,
                kind.as_str(),
                title,
                content_md,
                plain_text,
                folder_id,
                input.parent_id,
                if importance { 1 } else { 0 },
                if urgency { 1 } else { 0 },
                input.start_at,
                input.due_at,
                if all_day { 1 } else { 0 },
                color_token.as_str(),
                if pinned { 1 } else { 0 },
                sort_order,
                now,
                now
            ],
        )
        .map_err(|e| format!("Failed to insert item: {e}"))?;

        if let Some(tags) = &input.tags {
            Self::replace_item_tags_tx(&tx, &id, tags)?;
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit create_item: {e}"))?;
        let item = Self::query_item_by_id(&conn, &id)?
            .ok_or_else(|| "Created item missing on readback".to_string())?;
        let rev = self.bump_revision();
        Ok((item, rev))
    }

    pub fn update_item(&self, input: UpdateItemInput) -> Result<(Item, u64), String> {
        let mut conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let existing = Self::query_item_by_id(&conn, &input.id)?
            .ok_or_else(|| format!("Item not found: {}", input.id))?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to begin update_item transaction: {e}"))?;
        let now = now_ms();

        let kind = input.kind.unwrap_or(existing.kind);
        let has_title_update = input.title.is_some();
        let title = input.title.unwrap_or(existing.title);
        let content_md = input.content_md.unwrap_or(existing.content_md);
        let plain_text = strip_markdown_to_plain(&content_md);
        let folder_id = input.folder_id.unwrap_or(existing.folder_id);
        let status = input.status.unwrap_or(existing.status);
        let importance = input.importance.unwrap_or(existing.importance);
        let urgency = input.urgency.unwrap_or(existing.urgency);
        let start_at = input.start_at.unwrap_or(existing.start_at);
        let due_at = input.due_at.unwrap_or(existing.due_at);
        let all_day = input.all_day.unwrap_or(existing.all_day);
        let color_token = input.color_token.unwrap_or(existing.color_token);
        let pinned = input.pinned.unwrap_or(existing.pinned);
        let archived = input.archived.unwrap_or(existing.archived);
        let sort_order = input.sort_order.unwrap_or(existing.sort_order);
        let completed_at = match status {
            ItemStatus::Done => existing.completed_at.or(Some(now)),
            ItemStatus::Open | ItemStatus::Cancelled => None,
        };

        tx.execute(
            "UPDATE items SET
                kind = ?2,
                title = ?3,
                content_md = ?4,
                plain_text = ?5,
                folder_id = ?6,
                status = ?7,
                importance = ?8,
                urgency = ?9,
                start_at = ?10,
                due_at = ?11,
                all_day = ?12,
                color_token = ?13,
                pinned = ?14,
                archived = ?15,
                sort_order = ?16,
                updated_at = ?17,
                completed_at = ?18,
                sync_version = sync_version + 1
             WHERE id = ?1",
            params![
                input.id,
                kind.as_str(),
                title,
                content_md,
                plain_text,
                folder_id,
                status.as_str(),
                if importance { 1 } else { 0 },
                if urgency { 1 } else { 0 },
                start_at,
                due_at,
                if all_day { 1 } else { 0 },
                color_token.as_str(),
                if pinned { 1 } else { 0 },
                if archived { 1 } else { 0 },
                sort_order,
                now,
                completed_at
            ],
        )
        .map_err(|e| format!("Failed to update item {}: {e}", input.id))?;

        if let Some(tags) = &input.tags {
            Self::replace_item_tags_tx(&tx, &input.id, tags)?;
        }
        if input.color_token.is_some() {
            tx.execute(
                "UPDATE sticky_windows SET color_token = ?2, updated_at = ?3 WHERE target_item_id = ?1",
                params![input.id, color_token.as_str(), now],
            )
            .map_err(|e| format!("Failed to sync sticky window color for item {}: {e}", input.id))?;
        }
        if has_title_update && !title.trim().is_empty() {
            tx.execute(
                "UPDATE sticky_windows SET title = ?2, updated_at = ?3 WHERE target_item_id = ?1",
                params![input.id, title.trim(), now],
            )
            .map_err(|e| format!("Failed to sync sticky window title for item {}: {e}", input.id))?;
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit update_item: {e}"))?;
        let item = Self::query_item_by_id(&conn, &input.id)?
            .ok_or_else(|| "Updated item missing on readback".to_string())?;
        let rev = self.bump_revision();
        Ok((item, rev))
    }

    pub fn trash_item(&self, id: &str) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let now = now_ms();
        let affected = conn
            .execute(
                "UPDATE items SET trashed_at = ?2, updated_at = ?2, sync_version = sync_version + 1 WHERE id = ?1",
                params![id, now],
            )
            .map_err(|e| format!("Failed to trash item {id}: {e}"))?;
        if affected == 0 {
            return Err(format!("Item not found: {id}"));
        }
        Ok(self.bump_revision())
    }

    pub fn restore_item(&self, id: &str) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let now = now_ms();
        let affected = conn
            .execute(
                "UPDATE items SET trashed_at = NULL, updated_at = ?2, sync_version = sync_version + 1 WHERE id = ?1",
                params![id, now],
            )
            .map_err(|e| format!("Failed to restore item {id}: {e}"))?;
        if affected == 0 {
            return Err(format!("Item not found: {id}"));
        }
        Ok(self.bump_revision())
    }

    pub fn purge_item(&self, id: &str) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        conn.execute("DELETE FROM items WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to purge item {id}: {e}"))?;
        Ok(self.bump_revision())
    }

    pub fn empty_trash(&self) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        conn.execute("DELETE FROM items WHERE trashed_at IS NOT NULL", [])
            .map_err(|e| format!("Failed to empty trash: {e}"))?;
        Ok(self.bump_revision())
    }

    pub fn create_folder(&self, input: CreateFolderInput) -> Result<(Folder, u64), String> {
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("Folder name cannot be empty".to_string());
        }
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let id = generate_id("folder");
        let now = now_ms();
        let icon = input.icon.unwrap_or_else(|| "folder".to_string());
        let color = input.color.unwrap_or_else(|| "default".to_string());
        let max_sort: f64 = conn
            .query_row("SELECT COALESCE(MAX(sort_order), 0) FROM folders", [], |r| {
                r.get(0)
            })
            .unwrap_or(0.0);
        let sort_order = max_sort + 10.0;
        conn.execute(
            "INSERT INTO folders (id, name, icon, color, sort_order, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, name, icon, color, sort_order, now, now],
        )
        .map_err(|e| format!("Failed to create folder: {e}"))?;
        let folder = Folder {
            id,
            name,
            icon,
            color,
            sort_order,
            created_at: now,
            updated_at: now,
        };
        let rev = self.bump_revision();
        Ok((folder, rev))
    }

    pub fn rename_folder(&self, input: RenameFolderInput) -> Result<(Folder, u64), String> {
        if input.id == "inbox" {
            return Err("默认收集箱不可重命名".to_string());
        }
        let name = input.name.trim().to_string();
        if name.is_empty() {
            return Err("清单名称不能为空".to_string());
        }
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let now = now_ms();
        let affected = conn
            .execute(
                "UPDATE folders SET name = ?2, updated_at = ?3 WHERE id = ?1",
                params![input.id, name, now],
            )
            .map_err(|e| format!("Failed to rename folder {}: {e}", input.id))?;
        if affected == 0 {
            return Err(format!("Folder not found: {}", input.id));
        }
        let _ = conn.execute(
            "UPDATE sticky_windows SET title = ?2, updated_at = ?3 WHERE target_folder_id = ?1",
            params![input.id, name, now],
        );
        let folder = conn
            .query_row(
                "SELECT id, name, icon, color, sort_order, created_at, updated_at FROM folders WHERE id = ?1",
                params![input.id],
                |r| {
                    Ok(Folder {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        icon: r.get(2)?,
                        color: r.get(3)?,
                        sort_order: r.get(4)?,
                        created_at: r.get(5)?,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .map_err(|e| format!("Failed to query renamed folder {}: {e}", input.id))?;
        let rev = self.bump_revision();
        Ok((folder, rev))
    }

    pub fn delete_folder(&self, id: &str) -> Result<u64, String> {
        if id == "inbox" {
            return Err("默认收集箱不可删除".to_string());
        }
        let mut conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to begin delete_folder transaction: {e}"))?;
        tx.execute(
            "UPDATE items SET folder_id = 'inbox' WHERE folder_id = ?1",
            params![id],
        )
        .map_err(|e| format!("Failed to move folder items to inbox: {e}"))?;
        tx.execute("DELETE FROM folders WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete folder {id}: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed to commit delete_folder: {e}"))?;
        Ok(self.bump_revision())
    }

    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>, String> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let cap = limit.clamp(1, 100) as i64;
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let mut seen = HashSet::new();
        let mut hits = Vec::new();

        // FTS5 trigram fast path for queries with >= 3 characters
        if q.chars().count() >= 3 {
            let fts_expr = escape_fts_phrase(q);
            let mut stmt = conn
                .prepare(
                    "SELECT i.id, i.kind, i.title, i.plain_text, i.folder_id, i.status, i.updated_at
                     FROM items_fts f
                     JOIN items i ON i.rowid = f.rowid
                     WHERE items_fts MATCH ?1 AND i.trashed_at IS NULL
                     ORDER BY i.pinned DESC, i.updated_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| format!("Failed to prepare FTS5 search: {e}"))?;
            let rows = stmt
                .query_map(params![fts_expr, cap], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                })
                .map_err(|e| format!("Failed to execute FTS5 search: {e}"))?;
            for row in rows {
                let (id, kind, title, plain, folder_id, status, updated_at) =
                    row.map_err(|e| format!("Failed to read FTS5 hit: {e}"))?;
                if seen.insert(id.clone()) {
                    hits.push(SearchHit {
                        item_id: id,
                        kind: ItemKind::from_db(&kind),
                        snippet: build_snippet(&title, &plain, q),
                        title,
                        folder_id,
                        status: ItemStatus::from_db(&status),
                        updated_at,
                    });
                }
            }
        }

        // Fallback & tag matching (also covers 1-2 char Chinese short terms)
        if (hits.len() as i64) < cap {
            let pattern = format!("%{}%", escape_like_pattern(q));
            let remaining = cap - hits.len() as i64;
            let mut stmt = conn
                .prepare(
                    "SELECT DISTINCT i.id, i.kind, i.title, i.plain_text, i.folder_id, i.status, i.updated_at
                     FROM items i
                     LEFT JOIN item_tags it ON it.item_id = i.id
                     LEFT JOIN tags t ON t.id = it.tag_id
                     WHERE i.trashed_at IS NULL
                       AND (
                           i.title LIKE ?1 ESCAPE '\\'
                           OR i.plain_text LIKE ?1 ESCAPE '\\'
                           OR t.name LIKE ?1 ESCAPE '\\'
                       )
                     ORDER BY i.pinned DESC, i.updated_at DESC
                     LIMIT ?2",
                )
                .map_err(|e| format!("Failed to prepare LIKE search: {e}"))?;
            let rows = stmt
                .query_map(params![pattern, remaining + seen.len() as i64], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                })
                .map_err(|e| format!("Failed to execute LIKE search: {e}"))?;
            for row in rows {
                if hits.len() as i64 >= cap {
                    break;
                }
                let (id, kind, title, plain, folder_id, status, updated_at) =
                    row.map_err(|e| format!("Failed to read LIKE hit: {e}"))?;
                if seen.insert(id.clone()) {
                    hits.push(SearchHit {
                        item_id: id,
                        kind: ItemKind::from_db(&kind),
                        snippet: build_snippet(&title, &plain, q),
                        title,
                        folder_id,
                        status: ItemStatus::from_db(&status),
                        updated_at,
                    });
                }
            }
        }

        Ok(hits)
    }

    fn list_sticky_windows_inner(conn: &Connection) -> Result<Vec<StickyWindowConfig>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, widget_type, target_item_id, target_folder_id, title, color_token,
                        pos_x, pos_y, width, height, monitor_id, pin_layer, click_through,
                        edge_dock, opacity, collapsed, visible, tabs_json, updated_at
                 FROM sticky_windows ORDER BY updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare sticky_windows query: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(StickyWindowConfig {
                    id: row.get(0)?,
                    widget_type: StickyWidgetType::from_db(&row.get::<_, String>(1)?),
                    target_item_id: row.get(2)?,
                    target_folder_id: row.get(3)?,
                    title: row.get(4)?,
                    color_token: NoteColor::from_db(&row.get::<_, String>(5)?),
                    x: row.get(6)?,
                    y: row.get(7)?,
                    width: row.get(8)?,
                    height: row.get(9)?,
                    monitor_id: row.get(10)?,
                    pin_layer: PinLayer::from_db(&row.get::<_, String>(11)?),
                    click_through: row.get::<_, i64>(12)? != 0,
                    edge_dock: EdgeDock::from_db(&row.get::<_, String>(13)?),
                    opacity: row.get(14)?,
                    collapsed: row.get::<_, i64>(15)? != 0,
                    visible: row.get::<_, i64>(16)? != 0,
                    tabs_json: row.get(17)?,
                    updated_at: row.get(18)?,
                })
            })
            .map_err(|e| format!("Failed to query sticky_windows: {e}"))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| format!("Failed to decode sticky_window: {e}"))?);
        }
        Ok(out)
    }

    pub fn list_sticky_windows(&self) -> Result<Vec<StickyWindowConfig>, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        Self::list_sticky_windows_inner(&conn)
    }

    pub fn upsert_sticky_window(
        &self,
        input: OpenStickyInput,
    ) -> Result<(StickyWindowConfig, u64), String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let now = now_ms();
        let existing_for_item: Option<String> = if input.id.is_none() {
            if let Some(ref item_id) = input.target_item_id {
                conn.query_row(
                    "SELECT id FROM sticky_windows WHERE widget_type = 'note' AND target_item_id = ?1 LIMIT 1",
                    params![item_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("Failed to check existing sticky window: {e}"))?
            } else {
                None
            }
        } else {
            None
        };

        let id = input
            .id
            .or(existing_for_item)
            .unwrap_or_else(|| generate_id("sticky"));

        let existing = Self::list_sticky_windows_inner(&conn)?
            .into_iter()
            .find(|w| w.id == id);

        let default_title = match input.widget_type {
            StickyWidgetType::Note => "便签贴片",
            StickyWidgetType::TodoView => "桌面待办",
            StickyWidgetType::Quadrant => "四象限",
            StickyWidgetType::Calendar => "桌面日历",
            StickyWidgetType::Countdown => "倒数日",
            StickyWidgetType::Board => "桌面看板",
        };
        let settings = Self::query_settings_inner(&conn)?;
        let count_offset = (Self::list_sticky_windows_inner(&conn)?.len() as f64 % 6.0) * 28.0;

        let config = StickyWindowConfig {
            id: id.clone(),
            widget_type: input.widget_type,
            target_item_id: input
                .target_item_id
                .or_else(|| existing.as_ref().and_then(|e| e.target_item_id.clone())),
            target_folder_id: input
                .target_folder_id
                .or_else(|| existing.as_ref().and_then(|e| e.target_folder_id.clone())),
            title: input.title.unwrap_or_else(|| {
                existing
                    .as_ref()
                    .map(|e| e.title.clone())
                    .unwrap_or_else(|| default_title.to_string())
            }),
            color_token: input
                .color_token
                .or_else(|| existing.as_ref().map(|e| e.color_token))
                .unwrap_or(NoteColor::Default),
            x: input
                .x
                .or_else(|| existing.as_ref().map(|e| e.x))
                .unwrap_or(match input.widget_type {
                    StickyWidgetType::Board => -1.0,
                    _ => 140.0 + count_offset,
                }),
            y: input
                .y
                .or_else(|| existing.as_ref().map(|e| e.y))
                .unwrap_or(match input.widget_type {
                    StickyWidgetType::Board => -1.0,
                    _ => 120.0 + count_offset,
                }),
            width: input
                .width
                .or_else(|| existing.as_ref().map(|e| e.width))
                .unwrap_or(match input.widget_type {
                    StickyWidgetType::Board => 380.0,
                    StickyWidgetType::Quadrant => 460.0,
                    StickyWidgetType::Note => 330.0,
                    _ => 336.0,
                }),
            height: input
                .height
                .or_else(|| existing.as_ref().map(|e| e.height))
                .unwrap_or(match input.widget_type {
                    StickyWidgetType::Board => 680.0,
                    StickyWidgetType::Quadrant => 440.0,
                    StickyWidgetType::Calendar => 470.0,
                    StickyWidgetType::Note => 400.0,
                    _ => 430.0,
                }),
            monitor_id: existing.as_ref().and_then(|e| e.monitor_id.clone()),
            pin_layer: input
                .pin_layer
                .or_else(|| existing.as_ref().map(|e| e.pin_layer))
                .unwrap_or(settings.default_pin_layer),
            click_through: existing.as_ref().map(|e| e.click_through).unwrap_or(false),
            edge_dock: existing
                .as_ref()
                .map(|e| e.edge_dock)
                .unwrap_or(EdgeDock::None),
            opacity: input
                .opacity
                .or_else(|| existing.as_ref().map(|e| e.opacity))
                .unwrap_or(0.90)
                .clamp(0.0, 1.0),
            collapsed: existing.as_ref().map(|e| e.collapsed).unwrap_or(false),
            visible: true,
            tabs_json: input
                .tabs_json
                .or_else(|| existing.as_ref().and_then(|e| e.tabs_json.clone())),
            updated_at: now,
        };

        conn.execute(
            "INSERT INTO sticky_windows (
                id, widget_type, target_item_id, target_folder_id, title, color_token,
                pos_x, pos_y, width, height, monitor_id, pin_layer, click_through,
                edge_dock, opacity, collapsed, visible, tabs_json, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
            ON CONFLICT(id) DO UPDATE SET
                widget_type = excluded.widget_type,
                target_item_id = excluded.target_item_id,
                target_folder_id = excluded.target_folder_id,
                title = excluded.title,
                color_token = excluded.color_token,
                pos_x = excluded.pos_x,
                pos_y = excluded.pos_y,
                width = excluded.width,
                height = excluded.height,
                monitor_id = excluded.monitor_id,
                pin_layer = excluded.pin_layer,
                click_through = excluded.click_through,
                edge_dock = excluded.edge_dock,
                opacity = excluded.opacity,
                collapsed = excluded.collapsed,
                visible = excluded.visible,
                tabs_json = excluded.tabs_json,
                updated_at = excluded.updated_at",
            params![
                config.id,
                config.widget_type.as_str(),
                config.target_item_id,
                config.target_folder_id,
                config.title,
                config.color_token.as_str(),
                config.x,
                config.y,
                config.width,
                config.height,
                config.monitor_id,
                config.pin_layer.as_str(),
                if config.click_through { 1 } else { 0 },
                config.edge_dock.as_str(),
                config.opacity,
                if config.collapsed { 1 } else { 0 },
                if config.visible { 1 } else { 0 },
                config.tabs_json,
                config.updated_at
            ],
        )
        .map_err(|e| format!("Failed to upsert sticky window: {e}"))?;

        let rev = self.bump_revision();
        Ok((config, rev))
    }

    pub fn patch_sticky_window(
        &self,
        patch: PatchStickyInput,
    ) -> Result<(StickyWindowConfig, u64), String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let mut config = Self::list_sticky_windows_inner(&conn)?
            .into_iter()
            .find(|w| w.id == patch.id)
            .ok_or_else(|| format!("Sticky window not found: {}", patch.id))?;
        let now = now_ms();
        if let Some(title) = patch.title {
            config.title = title;
        }
        let patched_color = patch.color_token;
        if let Some(color) = patched_color {
            config.color_token = color;
        }
        if let Some(x) = patch.x {
            config.x = x;
        }
        if let Some(y) = patch.y {
            config.y = y;
        }
        if let Some(width) = patch.width {
            config.width = width.clamp(220.0, 1400.0);
        }
        if let Some(height) = patch.height {
            config.height = height.clamp(120.0, 1200.0);
        }
        if let Some(monitor_id) = patch.monitor_id {
            config.monitor_id = monitor_id;
        }
        if let Some(pin_layer) = patch.pin_layer {
            config.pin_layer = pin_layer;
        }
        if let Some(click_through) = patch.click_through {
            config.click_through = click_through;
        }
        if let Some(edge_dock) = patch.edge_dock {
            config.edge_dock = edge_dock;
        }
        if let Some(opacity) = patch.opacity {
            config.opacity = opacity.clamp(0.0, 1.0);
        }
        if let Some(collapsed) = patch.collapsed {
            config.collapsed = collapsed;
        }
        if let Some(visible) = patch.visible {
            config.visible = visible;
        }
        if let Some(tabs_json) = patch.tabs_json {
            config.tabs_json = tabs_json;
        }
        config.updated_at = now;

        conn.execute(
            "UPDATE sticky_windows SET
                title = ?2,
                color_token = ?3,
                pos_x = ?4,
                pos_y = ?5,
                width = ?6,
                height = ?7,
                monitor_id = ?8,
                pin_layer = ?9,
                click_through = ?10,
                edge_dock = ?11,
                opacity = ?12,
                collapsed = ?13,
                visible = ?14,
                tabs_json = ?15,
                updated_at = ?16
             WHERE id = ?1",
            params![
                config.id,
                config.title,
                config.color_token.as_str(),
                config.x,
                config.y,
                config.width,
                config.height,
                config.monitor_id,
                config.pin_layer.as_str(),
                if config.click_through { 1 } else { 0 },
                config.edge_dock.as_str(),
                config.opacity,
                if config.collapsed { 1 } else { 0 },
                if config.visible { 1 } else { 0 },
                config.tabs_json,
                config.updated_at
            ],
        )
        .map_err(|e| format!("Failed to update sticky window {}: {e}", config.id))?;

        if let (Some(color), Some(target_item_id)) =
            (patched_color, config.target_item_id.as_deref())
        {
            conn.execute(
                "UPDATE items SET color_token = ?2, updated_at = ?3, sync_version = sync_version + 1 WHERE id = ?1",
                params![target_item_id, color.as_str(), now],
            )
            .map_err(|e| format!("Failed to sync item color from sticky {}: {e}", config.id))?;
        }

        let rev = self.bump_revision();
        Ok((config, rev))
    }

    pub fn delete_sticky_window(&self, id: &str) -> Result<u64, String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        conn.execute("DELETE FROM sticky_windows WHERE id = ?1", params![id])
            .map_err(|e| format!("Failed to delete sticky window {id}: {e}"))?;
        Ok(self.bump_revision())
    }

    pub fn unlock_all_click_through(&self) -> Result<(Vec<StickyWindowConfig>, u64), String> {
        let conn = self.conn.lock().map_err(|_| "Store lock poisoned".to_string())?;
        let now = now_ms();
        conn.execute(
            "UPDATE sticky_windows SET click_through = 0, updated_at = ?1 WHERE click_through != 0",
            params![now],
        )
        .map_err(|e| format!("Failed to unlock click-through windows: {e}"))?;
        let windows = Self::list_sticky_windows_inner(&conn)?;
        let rev = self.bump_revision();
        Ok((windows, rev))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_defaults_and_supports_item_crud() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let snap = store.snapshot().expect("snapshot");
        assert!(snap.folders.iter().any(|f| f.id == "inbox"));
        assert!(snap.items.len() >= 4);

        let (created, rev1) = store
            .create_item(CreateItemInput {
                kind: Some(ItemKind::Todo),
                title: "提交发版检查单".to_string(),
                content_md: Some("- [ ] 跑完 Cargo 单测\n- [ ] 检查四象限拖拽".to_string()),
                folder_id: Some("work".to_string()),
                importance: Some(true),
                urgency: Some(true),
                color_token: Some(NoteColor::Rose),
                tags: Some(vec!["发布".to_string(), "重点".to_string()]),
                ..Default::default()
            })
            .expect("create item");
        assert!(rev1 > snap.revision);
        assert_eq!(created.kind, ItemKind::Todo);
        assert!(created.importance && created.urgency);
        assert_eq!(created.tags, vec!["发布".to_string(), "重点".to_string()]);

        let (updated, rev2) = store
            .update_item(UpdateItemInput {
                id: created.id.clone(),
                kind: None,
                title: Some("提交发版检查单（已完成）".to_string()),
                content_md: None,
                folder_id: None,
                status: Some(ItemStatus::Done),
                importance: None,
                urgency: Some(false),
                start_at: None,
                due_at: None,
                all_day: None,
                color_token: Some(NoteColor::Sage),
                pinned: Some(true),
                archived: None,
                sort_order: None,
                tags: None,
                origin_window_id: None,
            })
            .expect("update item");
        assert!(rev2 > rev1);
        assert_eq!(updated.status, ItemStatus::Done);
        assert!(updated.completed_at.is_some());
        assert!(!updated.urgency);
        assert_eq!(updated.color_token, NoteColor::Sage);
        assert!(updated.pinned);
    }

    #[test]
    fn searches_chinese_long_and_short_terms() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let (created, _) = store
            .create_item(CreateItemInput {
                kind: Some(ItemKind::Note),
                title: "财务报销与发票归档".to_string(),
                content_md: Some("月底前提交差旅车票和电子发票。".to_string()),
                tags: Some(vec!["财务".to_string()]),
                ..Default::default()
            })
            .expect("create item");

        // 3+ chars -> FTS5 trigram path
        let long_hits = store.search("电子发票", 20).expect("long search");
        assert!(long_hits.iter().any(|h| h.item_id == created.id));

        // 1-2 chars -> parameterized LIKE fallback
        let short_hits = store.search("税", 20).expect("empty short search");
        assert!(!short_hits.iter().any(|h| h.item_id == created.id));

        let hit_two = store.search("发票", 20).expect("2-char search");
        assert!(hit_two.iter().any(|h| h.item_id == created.id));

        let hit_one = store.search("票", 20).expect("1-char search");
        assert!(hit_one.iter().any(|h| h.item_id == created.id));

        // Tag match
        let tag_hits = store.search("财务", 20).expect("tag search");
        assert!(tag_hits.iter().any(|h| h.item_id == created.id));
    }

    #[test]
    fn trash_restore_and_purge_lifecycle() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let (created, _) = store
            .create_item(CreateItemInput {
                title: "临时草稿便签".to_string(),
                ..Default::default()
            })
            .expect("create item");

        store.trash_item(&created.id).expect("trash");
        assert!(store.search("临时草稿", 10).expect("search").is_empty());

        store.restore_item(&created.id).expect("restore");
        assert_eq!(store.search("临时草稿", 10).expect("search").len(), 1);

        store.trash_item(&created.id).expect("trash again");
        store.empty_trash().expect("empty trash");
        let snap = store.snapshot().expect("snapshot");
        assert!(!snap.items.iter().any(|i| i.id == created.id));
    }

    #[test]
    fn sticky_windows_persist_and_unlock_click_through() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let (win, _) = store
            .upsert_sticky_window(OpenStickyInput {
                id: None,
                widget_type: StickyWidgetType::Note,
                target_item_id: Some("item_welcome_note".to_string()),
                target_folder_id: None,
                title: Some("欢迎便签".to_string()),
                color_token: Some(NoteColor::Amber),
                x: Some(240.0),
                y: Some(180.0),
                width: Some(340.0),
                height: Some(380.0),
                pin_layer: Some(PinLayer::DesktopEmbed),
                opacity: Some(0.9),
                tabs_json: Some("{\"activeTabId\":\"today\"}".to_string()),
                origin_window_id: None,
            })
            .expect("upsert sticky");
        assert_eq!(win.pin_layer, PinLayer::DesktopEmbed);
        assert!(!win.click_through);
        assert_eq!(win.tabs_json.as_deref(), Some("{\"activeTabId\":\"today\"}"));

        let (patched, _) = store
            .patch_sticky_window(PatchStickyInput {
                id: win.id.clone(),
                title: None,
                color_token: None,
                x: None,
                y: None,
                width: None,
                height: None,
                monitor_id: None,
                pin_layer: Some(PinLayer::AlwaysOnTop),
                click_through: Some(true),
                edge_dock: Some(EdgeDock::Right),
                opacity: Some(0.30),
                collapsed: Some(false),
                visible: Some(true),
                tabs_json: None,
                origin_window_id: None,
            })
            .expect("patch sticky");
        assert_eq!(patched.pin_layer, PinLayer::AlwaysOnTop);
        assert!(patched.click_through);
        assert_eq!(patched.edge_dock, EdgeDock::Right);

        let (unlocked, _) = store.unlock_all_click_through().expect("unlock all");
        assert!(unlocked.iter().all(|w| !w.click_through));
    }

    #[test]
    fn folder_deletion_moves_items_to_inbox() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let (folder, _) = store
            .create_folder(CreateFolderInput {
                name: "临时专题".to_string(),
                icon: None,
                color: None,
                origin_window_id: None,
            })
            .expect("create folder");
        let (item, _) = store
            .create_item(CreateItemInput {
                title: "专题记录".to_string(),
                folder_id: Some(folder.id.clone()),
                ..Default::default()
            })
            .expect("create item");

        assert!(store.delete_folder("inbox").is_err());
        store.delete_folder(&folder.id).expect("delete folder");
        let snap = store.snapshot().expect("snapshot");
        let moved = snap.items.iter().find(|i| i.id == item.id).expect("item kept");
        assert_eq!(moved.folder_id, "inbox");
    }

    #[test]
    fn folder_rename_updates_name_and_guards_inbox() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        assert!(store
            .rename_folder(RenameFolderInput {
                id: "inbox".to_string(),
                name: "改名收集箱".to_string(),
                origin_window_id: None,
            })
            .is_err());

        let (folder, _) = store
            .create_folder(CreateFolderInput {
                name: "原清单名".to_string(),
                icon: None,
                color: None,
                origin_window_id: None,
            })
            .expect("create folder");
        let (renamed, _) = store
            .rename_folder(RenameFolderInput {
                id: folder.id.clone(),
                name: "  研发冲刺清单  ".to_string(),
                origin_window_id: None,
            })
            .expect("rename folder");
        assert_eq!(renamed.name, "研发冲刺清单");
        let snap = store.snapshot().expect("snapshot");
        assert!(snap.folders.iter().any(|f| f.id == folder.id && f.name == "研发冲刺清单"));
    }

    #[test]
    fn bidirectional_item_and_sticky_color_sync() {
        let store = SuMemoStore::open_in_memory().expect("open memory store");
        let (item, _) = store
            .create_item(CreateItemInput {
                kind: Some(ItemKind::Todo),
                title: "天枢发布".to_string(),
                color_token: Some(NoteColor::Berry),
                ..Default::default()
            })
            .expect("create item");
        let (win, _) = store
            .upsert_sticky_window(OpenStickyInput {
                id: None,
                widget_type: StickyWidgetType::Note,
                target_item_id: Some(item.id.clone()),
                target_folder_id: None,
                title: Some(item.title.clone()),
                color_token: Some(item.color_token),
                x: Some(120.0),
                y: Some(120.0),
                width: Some(330.0),
                height: Some(400.0),
                pin_layer: Some(PinLayer::Normal),
                opacity: Some(0.9),
                tabs_json: None,
                origin_window_id: None,
            })
            .expect("open sticky");

        // 1. Updating item color in MainApp syncs sticky_windows.color_token
        store
            .update_item(UpdateItemInput {
                id: item.id.clone(),
                kind: None,
                title: None,
                content_md: None,
                folder_id: None,
                status: None,
                importance: None,
                urgency: None,
                start_at: None,
                due_at: None,
                all_day: None,
                color_token: Some(NoteColor::Rose),
                pinned: None,
                archived: None,
                sort_order: None,
                tags: None,
                origin_window_id: None,
            })
            .expect("update item color");
        let snap1 = store.snapshot().expect("snapshot 1");
        let synced_win = snap1.sticky_windows.iter().find(|w| w.id == win.id).unwrap();
        assert_eq!(synced_win.color_token, NoteColor::Rose);

        // 2. Patching sticky color in StickyApp syncs items.color_token
        store
            .patch_sticky_window(PatchStickyInput {
                id: win.id.clone(),
                title: None,
                color_token: Some(NoteColor::Mint),
                x: None,
                y: None,
                width: None,
                height: None,
                monitor_id: None,
                pin_layer: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                collapsed: None,
                visible: None,
                tabs_json: None,
                origin_window_id: None,
            })
            .expect("patch sticky color");
        let snap2 = store.snapshot().expect("snapshot 2");
        let synced_item = snap2.items.iter().find(|i| i.id == item.id).unwrap();
        assert_eq!(synced_item.color_token, NoteColor::Mint);
    }
}
