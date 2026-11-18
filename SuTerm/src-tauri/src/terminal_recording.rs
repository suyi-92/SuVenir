use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, File};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Manager, State, WebviewWindow};

const FILE_BUDGET: i64 = 256 * 1024 * 1024;
const TOTAL_BUDGET: i64 = 1024 * 1024 * 1024;
const FRAME_BUDGET: usize = 1024 * 1024;
const FRAME_LIMIT: i64 = 1_000_000;
// JSON escapes expand one decoded control byte to six wire bytes.
const CAST_LINE_BUDGET: usize = FRAME_BUDGET * 6 + 256;
const CAST_FILE_BUDGET: u64 = (FILE_BUDGET * 6 + FRAME_LIMIT * 128) as u64;

#[derive(Default)]
pub struct TerminalRecordings {
    connection: Mutex<RecordingStoreState>,
    leases: Arc<Mutex<HashMap<String, i64>>>,
}

struct RecordingStorage {
    connection: Connection,
    // Keep the stable sidecar locked until the connection itself is dropped.
    _lock: File,
}

#[derive(Default)]
struct RecordingStoreState {
    path: Option<PathBuf>,
    storage: Option<Result<RecordingStorage, String>>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordingSettings {
    file_bytes: i64,
    total_bytes: i64,
    rotate: bool,
    auto_prune: bool,
    retention_days: u32,
    retention_count: usize,
}
impl Default for RecordingSettings {
    fn default() -> Self { Self { file_bytes: FILE_BUDGET, total_bytes: TOTAL_BUDGET, rotate: false, auto_prune: false, retention_days: 30, retention_count: 1000 } }
}
impl RecordingSettings {
    fn validate(&self) -> Result<(), String> {
        if !(1024 * 1024..=FILE_BUDGET).contains(&self.file_bytes)
            || !(self.file_bytes..=TOTAL_BUDGET).contains(&self.total_bytes)
            || !(1..=3650).contains(&self.retention_days) || !(1..=1000).contains(&self.retention_count) {
            return Err("录制设置超出单条1–256MiB、全局不小于单条且不大于1GiB、保留1–3650天/1–1000条范围".into());
        }
        Ok(())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSettingsSnapshot { status: String, raw: Option<String>, settings: RecordingSettings, message: String }

fn read_settings(connection: &Connection) -> Result<RecordingSettingsSnapshot, String> {
    let raw: Option<String> = connection.query_row("SELECT document FROM terminal_recording_settings WHERE id=1", [], |row| row.get(0)).optional().map_err(|e|e.to_string())?;
    let Some(original) = raw.as_ref() else { return Ok(RecordingSettingsSnapshot { status: "ready".into(), raw, settings: RecordingSettings::default(), message: String::new() }); };
    let parsed = serde_json::from_str::<Value>(original).ok().and_then(|document| {
        (document.get("version").and_then(Value::as_u64) == Some(1)).then_some(document)
    }).and_then(|document| serde_json::from_value::<RecordingSettings>(document["settings"].clone()).ok()).filter(|settings| settings.validate().is_ok());
    match parsed {
        Some(settings) => Ok(RecordingSettingsSnapshot { status: "ready".into(), raw, settings, message: String::new() }),
        None => Ok(RecordingSettingsSnapshot { status: "invalid".into(), raw, settings: RecordingSettings::default(), message: "录制策略格式异常或版本较新，原文已保留，策略保存和新录制已暂停。".into() }),
    }
}
fn current_settings(connection: &Connection) -> Result<RecordingSettings, String> {
    let snapshot = read_settings(connection)?;
    if snapshot.status != "ready" { return Err(snapshot.message); }
    Ok(snapshot.settings)
}

struct RecordingLease { leases: Arc<Mutex<HashMap<String, i64>>>, key: String }
impl Drop for RecordingLease { fn drop(&mut self) { if let Ok(mut leases) = self.leases.lock() { leases.remove(&self.key); } } }
static EXPORT_LEASE: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    id: i64,
    title: String,
    created: i64,
    cols: u16,
    rows: u16,
    bytes: i64,
    frames: i64,
    stopped: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecordingFrame {
    sequence: i64,
    time: f64,
    kind: String,
    data: String,
}

fn open_storage(path: PathBuf) -> Result<RecordingStorage, String> {
    if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    let path = match fs::symlink_metadata(&path) {
        Ok(_) => fs::canonicalize(&path).map_err(|e| e.to_string())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let parent = fs::canonicalize(path.parent().ok_or("录制数据库缺少父目录")?).map_err(|e| e.to_string())?;
            parent.join(path.file_name().ok_or("录制数据库文件名无效")?)
        }
        Err(error) => return Err(error.to_string()),
    };
    let mut lock_path = path.as_os_str().to_os_string();
    lock_path.push(".lock");
    let lock = File::options().read(true).write(true).create(true).truncate(false).open(lock_path).map_err(|e|e.to_string())?;
    match lock.try_lock() {
        Ok(()) => {},
        Err(std::fs::TryLockError::WouldBlock) => return Err("录制存储正由另一个 SuTerm 实例使用，此实例的录制功能暂不可用。".into()),
        Err(error) => return Err(format!("录制存储锁不可用。{error}")),
    }
    let connection = Connection::open(path).map_err(|e| e.to_string())?;
    connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS terminal_recording(id INTEGER PRIMARY KEY,title TEXT NOT NULL,created INTEGER NOT NULL,cols INTEGER NOT NULL,rows INTEGER NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,frames INTEGER NOT NULL DEFAULT 0,stopped INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS terminal_recording_frame(recording INTEGER NOT NULL REFERENCES terminal_recording(id) ON DELETE CASCADE,sequence INTEGER NOT NULL,time REAL NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(recording,sequence));
        CREATE TABLE IF NOT EXISTS terminal_recording_settings(id INTEGER PRIMARY KEY CHECK(id=1),document TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS terminal_recording_time ON terminal_recording_frame(recording,time);
        UPDATE terminal_recording SET stopped=1 WHERE stopped=0;")
        .map_err(|e| format!("录制数据库不可用，原文件保留。{e}"))?;
    Ok(RecordingStorage { connection, _lock: lock })
}

impl TerminalRecordings {
    pub fn configure(&self, path: Result<PathBuf, String>) {
        let mut guard = self.connection.lock().unwrap();
        if guard.storage.is_some() { return; }
        guard.storage = Some(match path {
            Ok(path) => { guard.path = Some(path.clone()); open_storage(path) },
            Err(error) => Err(error),
        });
        drop(guard);
        let _ = self.prune(0, 0);
    }

    fn retry_initialization(&self) -> Result<(), String> {
        let mut guard = self.connection.lock().map_err(|_| "录制存储状态不可用")?;
        if matches!(guard.storage, Some(Err(_))) {
            if let Some(path) = guard.path.clone() { guard.storage = Some(open_storage(path)); }
        }
        match guard.storage.as_ref() {
            Some(Ok(_)) => Ok(()),
            Some(Err(error)) => Err(error.clone()),
            None => Err("录制存储尚未初始化".into()),
        }
    }

    pub fn shutdown(&self) {
        if let Ok(mut leases) = self.leases.lock() { leases.retain(|key,_| key.starts_with("export-")); }
        if let Ok(guard) = self.connection.lock() {
            if let Some(Ok(storage)) = guard.storage.as_ref() {
                let _ = storage.connection.execute(
                    "UPDATE terminal_recording SET stopped=1 WHERE stopped=0",
                    [],
                );
            }
        }
    }

    fn access<T>(
        &self,
        action: impl FnOnce(&mut Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self.connection.lock().map_err(|_| "录制存储状态不可用")?;
        match guard.storage.as_mut() {
            Some(Ok(storage)) => action(&mut storage.connection),
            Some(Err(error)) => Err(error.clone()),
            None => Err("录制存储尚未初始化".into()),
        }
    }

    fn set_lease(&self, id: i64, key: &str, acquire: bool) -> Result<(), String> {
        if key.is_empty() || key.len() > 128 || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') { return Err("录制引用标识无效".into()); }
        let mut leases = self.leases.lock().map_err(|_| "录制引用状态不可用")?;
        if acquire {
            if leases.get(key).is_some_and(|existing| *existing != id) || !leases.contains_key(key) && leases.len() >= 128 { return Err("录制引用冲突或数量达到上限".into()); }
            self.access(|connection| connection.query_row("SELECT id FROM terminal_recording WHERE id=?", [id], |_| Ok(())).map_err(|e|e.to_string()))?;
            leases.insert(key.to_owned(), id);
        } else if leases.get(key) == Some(&id) { leases.remove(key); }
        Ok(())
    }
    fn export_lease(&self, id: i64) -> Result<RecordingLease, String> {
        let key = format!("export-{}-{}", std::process::id(), EXPORT_LEASE.fetch_add(1, Ordering::Relaxed));
        self.set_lease(id, &key, true)?;
        Ok(RecordingLease { leases: self.leases.clone(), key })
    }
    fn prune(&self, incoming_bytes: i64, incoming_records: usize) -> Result<usize, String> {
        let leases = self.leases.lock().map_err(|_| "录制引用状态不可用")?;
        let protected: HashSet<i64> = leases.values().copied().collect();
        self.access(|connection| {
            let settings = current_settings(connection)?;
            if !settings.auto_prune { return Ok(0); }
            let cutoff = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e|e.to_string())?.as_secs() as i64 - i64::from(settings.retention_days) * 86_400;
            let transaction = connection.transaction().map_err(|e|e.to_string())?;
            let (mut count, mut bytes): (usize, i64) = transaction.query_row("SELECT COUNT(*),COALESCE(SUM(bytes),0) FROM terminal_recording", [], |row|Ok((row.get(0)?,row.get(1)?))).map_err(|e|e.to_string())?;
            let candidates: Vec<(i64,i64,i64)> = {
                let mut query = transaction.prepare("SELECT id,created,bytes FROM terminal_recording WHERE stopped=1 ORDER BY created,id").map_err(|e|e.to_string())?;
                let rows = query.query_map([], |row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).map_err(|e|e.to_string())?;
                rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?
            };
            let mut removed = 0;
            for (id,created,size) in candidates {
                if protected.contains(&id) { continue; }
                if created >= cutoff && count + incoming_records <= settings.retention_count && bytes + incoming_bytes <= settings.total_bytes { continue; }
                transaction.execute("DELETE FROM terminal_recording WHERE id=? AND stopped=1", [id]).map_err(|e|e.to_string())?;
                removed += 1; count = count.saturating_sub(1); bytes -= size;
            }
            transaction.commit().map_err(|e|e.to_string())?;
            Ok(removed)
        })
    }
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("录制操作由主窗口持有".into());
    }
    Ok(())
}

fn valid_frame(frame: &RecordingFrame) -> Result<(), String> {
    if frame.sequence <= 0
        || !frame.time.is_finite()
        || frame.time < 0.0
        || frame.time > 31_536_000.0
        || !["o", "r", "i"].contains(&frame.kind.as_str())
        || frame.data.len() > FRAME_BUDGET
    {
        return Err("录制帧超出格式或预算".into());
    }
    if frame.kind == "r" {
        let (cols, rows) = frame.data.split_once('x').ok_or("录制尺寸无效")?;
        let size = (cols.parse::<u16>(), rows.parse::<u16>());
        if !matches!(size,(Ok(c),Ok(r)) if (2..=1000).contains(&c) && (1..=1000).contains(&r)) {
            return Err("录制尺寸超出范围".into());
        }
    }
    Ok(())
}

fn append(connection: &mut Connection, id: i64, frames: &[RecordingFrame]) -> Result<(), String> {
    if frames.len() > 128 {
        return Err("单次录制批次超过128帧".into());
    }
    for frame in frames {
        valid_frame(frame)?;
    }
    let settings = current_settings(connection)?;
    let transaction = connection.transaction().map_err(|e| e.to_string())?;
    let (mut bytes, mut count, stopped): (i64, i64, bool) = transaction
        .query_row(
            "SELECT bytes,frames,stopped FROM terminal_recording WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    let mut total: i64 = transaction
        .query_row(
            "SELECT COALESCE(SUM(bytes),0) FROM terminal_recording",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut last_time: f64 = transaction
        .query_row(
            "SELECT COALESCE(MAX(time),0) FROM terminal_recording_frame WHERE recording=?",
            [id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    for frame in frames {
        if frame.sequence <= count {
            let previous: Option<(f64, String, String)> = transaction.query_row("SELECT time,kind,data FROM terminal_recording_frame WHERE recording=? AND sequence=?", params![id,frame.sequence], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e| e.to_string())?;
            if previous == Some((frame.time, frame.kind.clone(), frame.data.clone())) {
                continue;
            }
            return Err("录制重试与已保存帧不一致".into());
        }
        let size = frame.data.len() as i64 + 64;
        if stopped || frame.sequence != count + 1 || frame.time < last_time {
            return Err("录制已结束或帧顺序不正确".into());
        }
        if bytes + size > settings.file_bytes { return Err("RECORDING_FILE_LIMIT: 当前录制达到单条容量预算，已有记录保留".into()); }
        if total + size > settings.total_bytes { return Err("RECORDING_TOTAL_LIMIT: 录制达到全局容量预算，已有记录保留".into()); }
        if count >= FRAME_LIMIT { return Err("RECORDING_FRAME_LIMIT: 录制达到帧数预算，已有记录保留".into()); }
        transaction
            .execute(
                "INSERT INTO terminal_recording_frame VALUES(?,?,?,?,?)",
                params![id, frame.sequence, frame.time, frame.kind, frame.data],
            )
            .map_err(|e| e.to_string())?;
        bytes += size;
        total += size;
        count += 1;
        last_time = frame.time;
    }
    transaction
        .execute(
            "UPDATE terminal_recording SET bytes=?,frames=? WHERE id=?",
            params![bytes, count, id],
        )
        .map_err(|e| e.to_string())?;
    transaction.commit().map_err(|e| e.to_string())
}

fn begin(connection: &Connection, title: &str, cols: u16, rows: u16) -> Result<i64, String> {
    if title.len() > 1024 || !(2..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return Err("录制标题或尺寸无效".into());
    }
    let count: i64 = connection
        .query_row("SELECT COUNT(*) FROM terminal_recording", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count >= 1000 {
        return Err("录制数量达到1000条，请明确移除已有记录后再录制".into());
    }
    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs() as i64;
    connection
        .execute(
            "INSERT INTO terminal_recording(title,created,cols,rows) VALUES(?,?,?,?)",
            params![title, created, cols, rows],
        )
        .map_err(|e| e.to_string())?;
    Ok(connection.last_insert_rowid())
}

#[tauri::command]
pub fn terminal_recording_begin(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
    title: String,
    cols: u16,
    rows: u16,
) -> Result<i64, String> {
    main_only(&window)?;
    state.prune(0, 1)?;
    state.access(|connection| begin(connection, &title, cols, rows))
}

#[tauri::command]
pub fn terminal_recording_append(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
    id: i64,
    frames: Vec<RecordingFrame>,
) -> Result<(), String> {
    main_only(&window)?;
    let result = state.access(|connection| append(connection, id, &frames));
    if result.as_ref().err().is_some_and(|message| message.starts_with("RECORDING_TOTAL_LIMIT:")) {
        let incoming = state.access(|connection| {
            let count: i64 = connection.query_row("SELECT frames FROM terminal_recording WHERE id=?", [id], |row|row.get(0)).map_err(|e|e.to_string())?;
            Ok(frames.iter().filter(|frame|frame.sequence>count).map(|frame|frame.data.len() as i64 + 64).sum())
        })?;
        if state.prune(incoming, 0)? > 0 { return state.access(|connection| append(connection, id, &frames)); }
    }
    result
}

#[tauri::command]
pub fn terminal_recording_stop(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
    id: i64,
) -> Result<(), String> {
    main_only(&window)?;
    state.access(|connection| {
        connection
            .execute("UPDATE terminal_recording SET stopped=1 WHERE id=?", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })?;
    state.prune(0, 0)?;
    Ok(())
}

#[tauri::command]
pub fn terminal_recording_settings(window: WebviewWindow, state: State<'_, TerminalRecordings>) -> Result<RecordingSettingsSnapshot, String> {
    main_only(&window)?;
    state.retry_initialization()?;
    state.access(|connection| read_settings(connection))
}

#[tauri::command]
pub fn terminal_recording_settings_save(window: WebviewWindow, state: State<'_, TerminalRecordings>, settings: RecordingSettings, source_raw: Option<String>) -> Result<RecordingSettingsSnapshot, String> {
    main_only(&window)?; settings.validate()?;
    let mut snapshot = state.access(|connection| {
        let transaction = connection.transaction().map_err(|e|e.to_string())?;
        let current = read_settings(&transaction)?;
        if current.status != "ready" { return Err(current.message); }
        if current.raw != source_raw { return Err("录制策略已在其他窗口改变，当前编辑稿已保留，请重新读取后保存".into()); }
        let raw = serde_json::to_string(&json!({"version":1,"settings":settings})).map_err(|e|e.to_string())?;
        transaction.execute("INSERT INTO terminal_recording_settings(id,document) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET document=excluded.document", [raw]).map_err(|e|e.to_string())?;
        transaction.commit().map_err(|e|e.to_string())?;
        read_settings(connection)
    })?;
    if let Err(error) = state.prune(0, 0) { snapshot.message = format!("录制策略已保存，自动保留策略尚未完成。{error}"); }
    Ok(snapshot)
}

#[tauri::command]
pub fn terminal_recording_lease(window: WebviewWindow, state: State<'_, TerminalRecordings>, id: i64, lease: String, acquire: bool) -> Result<(), String> {
    main_only(&window)?;
    state.set_lease(id, &lease, acquire)
}

#[tauri::command]
pub fn terminal_recording_list(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
) -> Result<Vec<RecordingInfo>, String> {
    main_only(&window)?;
    state.retry_initialization()?;
    let _ = state.prune(0, 0);
    state.access(|connection| {
        let mut query = connection.prepare("SELECT id,title,created,cols,rows,bytes,frames,stopped FROM terminal_recording ORDER BY id DESC LIMIT 1000").map_err(|e|e.to_string())?;
        let rows = query.query_map([], |r| Ok(RecordingInfo{id:r.get(0)?,title:r.get(1)?,created:r.get(2)?,cols:r.get(3)?,rows:r.get(4)?,bytes:r.get(5)?,frames:r.get(6)?,stopped:r.get(7)?})).map_err(|e|e.to_string())?;
        rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
    })
}

#[tauri::command]
pub fn terminal_recording_page(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
    id: i64,
    after: i64,
    before_time: Option<f64>,
) -> Result<Vec<RecordingFrame>, String> {
    main_only(&window)?;
    if after < 0 || before_time.is_some_and(|time| !time.is_finite() || time < 0.0) {
        return Err("录制查询无效".into());
    }
    state.access(|connection| {
        let mut query = connection.prepare("SELECT sequence,time,kind,data FROM terminal_recording_frame WHERE recording=? AND sequence>? AND (? IS NULL OR time<=?) ORDER BY sequence LIMIT 64").map_err(|e|e.to_string())?;
        let mut rows = query.query(params![id,after,before_time,before_time]).map_err(|e|e.to_string())?;
        let mut frames = Vec::new(); let mut bytes = 0;
        while let Some(row) = rows.next().map_err(|e|e.to_string())? {
            let frame = RecordingFrame{sequence:row.get(0).map_err(|e|e.to_string())?,time:row.get(1).map_err(|e|e.to_string())?,kind:row.get(2).map_err(|e|e.to_string())?,data:row.get(3).map_err(|e|e.to_string())?};
            bytes += frame.data.len();
            if bytes > 2*FRAME_BUDGET && !frames.is_empty() { break; }
            frames.push(frame);
        }
        Ok(frames)
    })
}

#[tauri::command]
pub fn terminal_recording_remove(
    window: WebviewWindow,
    state: State<'_, TerminalRecordings>,
    id: i64,
) -> Result<(), String> {
    main_only(&window)?;
    let leases = state.leases.lock().map_err(|_| "录制引用状态不可用")?;
    if leases.values().any(|recording| *recording == id) { return Err("请先关闭此录制的播放器并等待导出完成，再删除".into()); }
    state.access(|connection| {
        let stopped: bool = connection
            .query_row(
                "SELECT stopped FROM terminal_recording WHERE id=?",
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !stopped {
            return Err("请先停止录制再移除".into());
        }
        connection
            .execute("DELETE FROM terminal_recording WHERE id=?", [id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
}

#[tauri::command]
pub async fn terminal_recording_export(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, TerminalRecordings>,
    id: i64,
) -> Result<bool, String> {
    main_only(&window)?;
    let _lease = state.export_lease(id)?;
    let dialog = crate::native_windows::file_dialog(&app)
        .set_title("导出终端录制")
        .add_filter("asciicast", &["cast"])
        .set_file_name(format!("terminal-{id}.cast"));
    let Some(path) = tauri::async_runtime::spawn_blocking(move || dialog.save_file())
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(false);
    };
    let database = state.access(|connection| {
        connection
            .path()
            .map(PathBuf::from)
            .ok_or("录制数据库路径不可用".into())
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = Connection::open_with_flags(database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
        connection.busy_timeout(std::time::Duration::from_secs(2)).map_err(|e|e.to_string())?;
        connection.execute_batch("BEGIN DEFERRED").map_err(|e|e.to_string())?;
        let (title,created,cols,rows):(String,i64,u16,u16) = connection.query_row("SELECT title,created,cols,rows FROM terminal_recording WHERE id=?",[id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).map_err(|e|e.to_string())?;
        let parent = path.parent().ok_or("保存目录无效")?;
        let temporary = tempfile::NamedTempFile::new_in(parent).map_err(|e|e.to_string())?;
        {
            let mut output = BufWriter::new(temporary.as_file());
            writeln!(output,"{}",json!({"version":2,"width":cols,"height":rows,"timestamp":created,"title":title})).map_err(|e|e.to_string())?;
            let mut query = connection.prepare("SELECT time,kind,data FROM terminal_recording_frame WHERE recording=? ORDER BY sequence").map_err(|e|e.to_string())?;
            let mut records = query.query([id]).map_err(|e|e.to_string())?;
            while let Some(row) = records.next().map_err(|e|e.to_string())? {
                let time:f64=row.get(0).map_err(|e|e.to_string())?; let kind:String=row.get(1).map_err(|e|e.to_string())?; let data:String=row.get(2).map_err(|e|e.to_string())?;
                writeln!(output,"{}",json!([time,kind,data])).map_err(|e|e.to_string())?;
            }
            output.flush().map_err(|e|e.to_string())?;
        }
        temporary.as_file().sync_all().map_err(|e|e.to_string())?;
        temporary.persist(path).map_err(|e|e.to_string())?;
        Ok(true)
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn terminal_recording_import(
    window: WebviewWindow,
    app: tauri::AppHandle,
) -> Result<Option<i64>, String> {
    main_only(&window)?;
    let dialog = crate::native_windows::file_dialog(&app)
        .set_title("导入终端录制")
        .add_filter("asciicast", &["cast"]);
    let Some(path) = tauri::async_runtime::spawn_blocking(move || dialog.pick_file())
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let file = File::open(path).map_err(|e| e.to_string())?;
        if file.metadata().map_err(|e| e.to_string())?.len() > CAST_FILE_BUDGET {
            return Err("导入录制JSON超过编码容量预算".into());
        }
        let mut reader = BufReader::new(file);
        let header = read_cast_line(&mut reader)?.ok_or("录制缺少头部")?;
        let header: Value = serde_json::from_str(&header).map_err(|e| e.to_string())?;
        if header["version"] != 2 {
            return Err("当前导入支持asciicast v2".into());
        }
        let cols = header["width"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("录制列数无效")?;
        let rows = header["height"]
            .as_u64()
            .and_then(|n| u16::try_from(n).ok())
            .ok_or("录制行数无效")?;
        let title = header["title"].as_str().unwrap_or("导入录制");
        let state = app.state::<TerminalRecordings>();
        state.prune(0, 1)?;
        let id = state.access(|connection| begin(connection, title, cols, rows))?;
        let result = (|| {
            let mut sequence = 0;
            let mut batch = Vec::new();
            while let Some(line) = read_cast_line(&mut reader)? {
                let event: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
                let array = event
                    .as_array()
                    .filter(|a| a.len() == 3)
                    .ok_or("录制事件格式无效")?;
                let kind = array[1].as_str().ok_or("录制事件类型无效")?;
                sequence += 1;
                let frame = RecordingFrame {
                    sequence,
                    time: array[0].as_f64().ok_or("录制时间无效")?,
                    kind: kind.into(),
                    data: array[2].as_str().ok_or("录制事件正文无效")?.into(),
                };
                valid_frame(&frame)?;
                batch.push(frame);
                if batch.len() == 32 {
                    state.access(|connection| append(connection, id, &batch))?;
                    batch.clear();
                }
            }
            if !batch.is_empty() {
                state.access(|connection| append(connection, id, &batch))?;
            }
            Ok::<(), String>(())
        })();
        state.access(|connection| {
            connection
                .execute("UPDATE terminal_recording SET stopped=1 WHERE id=?", [id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })?;
        if let Err(error) = result {
            return Err(format!("导入中断，已核实的录制{id}保留。{error}"));
        }
        Ok(Some(id))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn read_cast_line(reader: &mut BufReader<File>) -> Result<Option<String>, String> {
    let mut line = String::new();
    let count = reader
        .by_ref()
        .take((CAST_LINE_BUDGET + 1) as u64)
        .read_line(&mut line)
        .map_err(|e| e.to_string())?;
    if count > CAST_LINE_BUDGET {
        return Err("录制JSON单帧超过编码容量预算".into());
    }
    Ok((count > 0).then_some(line))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    fn recording_stopped(store: &TerminalRecordings, id: i64) -> bool {
        store.access(|db| db.query_row("SELECT stopped FROM terminal_recording WHERE id=?", [id], |row| row.get(0)).map_err(|e|e.to_string())).unwrap()
    }

    fn process_fixture(path: &std::path::Path, mode: &str) -> std::process::Child {
        Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "terminal_recording::tests::recording_store_process_fixture", "--nocapture"])
            .env("SUTERM_RECORDING_TEST_DATABASE", path)
            .env("SUTERM_RECORDING_TEST_MODE", mode)
            .stdout(Stdio::null()).stderr(Stdio::inherit()).spawn().unwrap()
    }

    #[test]
    fn recording_store_process_fixture() {
        let Some(path) = std::env::var_os("SUTERM_RECORDING_TEST_DATABASE") else { return; };
        let path = PathBuf::from(path);
        let store = TerminalRecordings::default(); store.configure(Ok(path.clone()));
        if std::env::var("SUTERM_RECORDING_TEST_MODE").as_deref() == Ok("blocked") {
            assert!(store.access(|_|Ok(())).unwrap_err().contains("另一个 SuTerm 实例"));
            store.shutdown();
        } else {
            let id = store.access(|db|begin(db,"crashed-owner",80,24)).unwrap();
            fs::write(path.with_extension("ready"), id.to_string()).unwrap();
            // The parent deliberately kills this process to exercise OS lock release.
            std::thread::sleep(std::time::Duration::from_secs(15));
            panic!("The parent did not stop its recording fixture process");
        }
    }

    #[test]
    fn recording_storage_is_exclusive_for_connection_lifetime() {
        let directory = tempfile::tempdir().unwrap(); let path = directory.path().join("recordings.sqlite3");
        let first = TerminalRecordings::default(); first.configure(Ok(path.clone()));
        let id = first.access(|db|begin(db,"active-owner",80,24)).unwrap();
        first.configure(Ok(path.clone()));
        first.retry_initialization().unwrap();
        assert!(!recording_stopped(&first,id));
        let second = TerminalRecordings::default(); second.configure(Ok(path.clone()));
        assert!(second.access(|_|Ok(())).unwrap_err().contains("另一个 SuTerm 实例"));
        second.shutdown(); assert!(!recording_stopped(&first,id));
        assert!(process_fixture(&path,"blocked").wait().unwrap().success());
        assert!(!recording_stopped(&first,id));
        first.shutdown();
        let after_shutdown = TerminalRecordings::default(); after_shutdown.configure(Ok(path.clone()));
        assert!(after_shutdown.access(|_|Ok(())).unwrap_err().contains("另一个 SuTerm 实例"));
        drop(first);
        second.retry_initialization().unwrap();
        assert!(recording_stopped(&second,id));
        let active = second.access(|db|begin(db,"refreshed-owner",80,24)).unwrap();
        second.retry_initialization().unwrap();
        assert!(!recording_stopped(&second,active));
        assert!(path.with_file_name("recordings.sqlite3.lock").exists());
    }

    #[test]
    fn recording_storage_reopens_after_owner_process_crashes() {
        let directory = tempfile::tempdir().unwrap(); let path = directory.path().join("recordings.sqlite3");
        let mut child = process_fixture(&path,"hold");
        let ready = path.with_extension("ready");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
        while !ready.exists() && std::time::Instant::now() < deadline && child.try_wait().unwrap().is_none() {
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        if !ready.exists() { let _ = child.kill(); let _ = child.wait(); panic!("Recording fixture did not start"); }
        let id: i64 = fs::read_to_string(&ready).unwrap().parse().unwrap();
        let second = TerminalRecordings::default(); second.configure(Ok(path.clone()));
        assert!(second.access(|_|Ok(())).unwrap_err().contains("另一个 SuTerm 实例"));
        second.shutdown();
        let observer = Connection::open(&path).unwrap();
        assert!(!observer.query_row("SELECT stopped FROM terminal_recording WHERE id=?",[id],|row|row.get::<_,bool>(0)).unwrap());
        drop(observer); child.kill().unwrap(); child.wait().unwrap();
        second.retry_initialization().unwrap();
        assert!(recording_stopped(&second,id));
        second.access(|db|begin(db,"new-owner",80,24)).unwrap();
    }

    #[test]
    fn recording_batches_are_ordered_retry_safe_and_persistent() {
        let directory = tempfile::tempdir().unwrap();
        let store = TerminalRecordings::default();
        store.configure(Ok(directory.path().join("recordings.sqlite3")));
        let id = store.access(|db| begin(db, "测试", 80, 24)).unwrap();
        let frame = RecordingFrame {
            sequence: 1,
            time: 0.5,
            kind: "o".into(),
            data: "中😀\u{1b}[31m".into(),
        };
        store.access(|db| append(db, id, &[frame.clone()])).unwrap();
        store.access(|db| append(db, id, &[frame.clone()])).unwrap();
        let mut altered = frame.clone();
        altered.data = "changed".into();
        assert!(store.access(|db| append(db, id, &[altered])).is_err());
        let next = RecordingFrame {
            sequence: 3,
            ..frame
        };
        assert!(store.access(|db| append(db, id, &[next])).is_err());
        store.shutdown();
        store
            .access(|db| {
                assert_eq!(
                    db.query_row(
                        "SELECT frames FROM terminal_recording WHERE id=?",
                        [id],
                        |r| r.get::<_, i64>(0)
                    )
                    .unwrap(),
                    1
                );
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn recording_settings_are_bounded_and_unknown_versions_keep_the_original() {
        let directory = tempfile::tempdir().unwrap();
        let store = TerminalRecordings::default(); store.configure(Ok(directory.path().join("recordings.sqlite3")));
        assert!(!store.access(|db|current_settings(db)).unwrap().auto_prune);
        let mut settings = RecordingSettings::default(); settings.file_bytes = 1024 * 1024; settings.total_bytes = 2 * 1024 * 1024;
        assert!(settings.validate().is_ok()); settings.retention_days = 0; assert!(settings.validate().is_err());
        let original = "{\"version\":999,\"settings\":{\"unrecognized\":true}}";
        store.access(|db| {
            db.execute("INSERT INTO terminal_recording_settings VALUES(1,?)", [original]).unwrap();
            let loaded = read_settings(db).unwrap(); assert_eq!(loaded.status,"invalid"); assert_eq!(loaded.raw.as_deref(),Some(original));
            assert!(current_settings(db).is_err());
            assert_eq!(db.query_row("SELECT document FROM terminal_recording_settings WHERE id=1",[],|row|row.get::<_,String>(0)).unwrap(),original);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn retention_requires_opt_in_and_skips_active_playback_and_export_leases() {
        let directory = tempfile::tempdir().unwrap();
        let store = TerminalRecordings::default(); store.configure(Ok(directory.path().join("recordings.sqlite3")));
        let first = store.access(|db|begin(db,"first",80,24)).unwrap();
        let second = store.access(|db|begin(db,"second",80,24)).unwrap();
        let active = store.access(|db|begin(db,"active",80,24)).unwrap();
        store.access(|db|{ db.execute("UPDATE terminal_recording SET stopped=1 WHERE id IN (?,?)",params![first,second]).unwrap(); Ok(()) }).unwrap();
        assert_eq!(store.prune(0,0).unwrap(),0);
        store.set_lease(first,"play-fixture",true).unwrap();
        let export = store.export_lease(second).unwrap();
        let mut settings = RecordingSettings::default(); settings.auto_prune=true; settings.retention_count=1;
        store.access(|db|{db.execute("INSERT INTO terminal_recording_settings VALUES(1,?)",[json!({"version":1,"settings":settings}).to_string()]).unwrap();Ok(())}).unwrap();
        assert_eq!(store.prune(0,0).unwrap(),0);
        drop(export); assert_eq!(store.prune(0,0).unwrap(),1);
        store.set_lease(first,"play-fixture",false).unwrap(); assert_eq!(store.prune(0,0).unwrap(),1);
        store.access(|db|{ assert_eq!(db.query_row("SELECT id FROM terminal_recording",[],|row|row.get::<_,i64>(0)).unwrap(),active); Ok(()) }).unwrap();
    }

    #[test]
    fn configurable_recording_limits_preserve_the_acknowledged_prefix() {
        let directory = tempfile::tempdir().unwrap();
        let store = TerminalRecordings::default(); store.configure(Ok(directory.path().join("recordings.sqlite3")));
        let mut settings = RecordingSettings::default(); settings.file_bytes=1024*1024; settings.total_bytes=2*1024*1024;
        store.access(|db|{db.execute("INSERT INTO terminal_recording_settings VALUES(1,?)",[json!({"version":1,"settings":settings}).to_string()]).unwrap();Ok(())}).unwrap();
        let id=store.access(|db|begin(db,"bounded",80,24)).unwrap();
        let frame=RecordingFrame{sequence:1,time:0.0,kind:"o".into(),data:"x".repeat(1024*1024-64)};
        store.access(|db|append(db,id,&[frame])).unwrap();
        let rejected=RecordingFrame{sequence:2,time:1.0,kind:"o".into(),data:"overflow".into()};
        assert!(store.access(|db|append(db,id,&[rejected])).unwrap_err().starts_with("RECORDING_FILE_LIMIT:"));
        store.access(|db|{assert_eq!(db.query_row("SELECT frames FROM terminal_recording WHERE id=?",[id],|row|row.get::<_,i64>(0)).unwrap(),1);Ok(())}).unwrap();
    }
}
