//! Durable evidence, never an authorization or an executable recovery plan.
//! Writers serialize on a stable OS lock. Each owner holds a separate lease
//! for its entire lifetime, including while a snapshot is atomically replaced.
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

const VERSION: u32 = 1;
const RECORD_LIMIT: usize = 8192;
const BYTE_LIMIT: u64 = 64 * 1024 * 1024;
const RECORD_BYTES: u64 = 128 * 1024;
const SUCCESS_HISTORY: usize = 128;
const RESERVED_RESULT: u64 = 48 * 1024;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn failure(error: impl std::fmt::Display) -> String {
    format!("SFTP 可靠记录不可用，已停止新的文件修改：{error}")
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub host_id: Option<String>,
    pub label: String,
    pub address: String,
    pub port: u16,
    pub user: String,
    pub ssh_alias: Option<String>,
    #[serde(default)]
    pub config_revision: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub owner: String,
    pub job_id: String,
    pub task_id: Option<String>,
    pub attempt_id: String,
    pub batch_id: Option<String>,
    pub kind: String,
    pub target: Target,
    pub source: Option<String>,
    pub destination: Option<String>,
    pub temporary: Option<String>,
    pub state: String,
    pub phase: String,
    pub message: String,
    pub residual: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
    pub acknowledged: bool,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub completed: usize,
    #[serde(default)]
    pub failed: usize,
    #[serde(default)]
    pub skipped: usize,
    pub total: Option<usize>,
    #[serde(default)]
    pub overwrite: bool,
    #[serde(default)]
    pub roots: Vec<RootPair>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootPair {
    pub source: String,
    pub destination: String,
}
impl Record {
    pub fn attention(&self) -> bool {
        !self.acknowledged
            && (self.residual.is_some()
                || matches!(
                    self.state.as_str(),
                    "uncertain" | "interrupted" | "failed" | "partial"
                ))
    }
    fn valid(&self) -> bool {
        valid_id(&self.id)
            && valid_id(&self.owner)
            && valid_id(&self.attempt_id)
            && !self.job_id.is_empty()
            && self.job_id.len() <= 200
            && matches!(
                self.kind.as_str(),
                "upload"
                    | "download"
                    | "batchUpload"
                    | "batchDownload"
                    | "mkdir"
                    | "rename"
                    | "remove"
                    | "rmdir"
                    | "edit"
                    | "chmod"
                    | "recursiveDelete"
                    | "mirrorUpload"
                    | "mirrorDownload"
            )
            && matches!(
                self.state.as_str(),
                "queued"
                    | "scanning"
                    | "transferring"
                    | "completing"
                    | "completed"
                    | "partial"
                    | "cancelled"
                    | "failed"
                    | "paused"
                    | "uncertain"
                    | "interrupted"
                    | "skipped"
            )
            && matches!(
                self.phase.as_str(),
                "accepted"
                    | "temporaryIntent"
                    | "transferring"
                    | "publishIntent"
                    | "mutationIntent"
                    | "cleanupIntent"
                    | "terminal"
            )
            && self.target.port > 0
            && self.target.label.len() <= 4096
            && self.target.address.len() <= 4096
            && self.target.user.len() <= 4096
            && self.message.len() <= 8192
            && self.created_at <= 9_007_199_254_740_991
            && self.updated_at <= 9_007_199_254_740_991
            && self.total.is_none_or(|n| n <= 20_000)
            && self.completed <= 20_000
            && self.failed <= 20_000
            && self.skipped <= 20_000
    }
}
#[derive(Serialize, Deserialize)]
struct Envelope {
    version: u32,
    record: Record,
}
#[derive(Serialize)]
pub struct Page {
    pub records: Vec<Record>,
    pub next: Option<usize>,
    pub issues: Vec<String>,
}

pub struct Store {
    root: PathBuf,
    failed: Mutex<Option<String>>,
    poll: Mutex<(usize, Vec<Record>)>,
    #[cfg(test)]
    _temporary: Option<tempfile::TempDir>,
    #[cfg(test)]
    quota: Mutex<Option<(usize, u64)>>,
    #[cfg(test)]
    fail_phase: Mutex<Option<String>>,
}
struct Lease {
    id: String,
    file: Option<File>,
    path: PathBuf,
}
impl Drop for Lease {
    fn drop(&mut self) {
        self.file.take();
        let _ = fs::remove_file(&self.path);
    }
}
#[derive(Clone)]
pub struct Context {
    pub store: Arc<Store>,
    pub job_id: String,
    pub target: Target,
    lease: Arc<Lease>,
}
#[derive(Clone)]
pub struct Ticket {
    context: Context,
    record: Record,
}

impl Store {
    pub(crate) fn maintenance_directory(&self) -> Result<PathBuf, String> {
        let directory = self.root.join("maintenance-v1");
        fs::create_dir_all(&directory).map_err(failure)?;
        Ok(directory)
    }
    pub(crate) fn recovery(&self) -> Result<std::sync::Arc<crate::sftp_resume::Store>, String> {
        crate::sftp_resume::Store::open(self.root.join("recovery-v1"))
    }
    pub(crate) fn tree_recovery(&self) -> Result<std::sync::Arc<crate::sftp_tree_resume::Store>, String> {
        crate::sftp_tree_resume::Store::open(self.root.join("tree-recovery-v1"))
    }
    #[cfg(test)]
    pub(crate) fn inject_failure(&self, phase: &str) {
        *self.fail_phase.lock().unwrap() = Some(phase.into());
    }
    pub fn open(root: PathBuf) -> Result<Arc<Self>, String> {
        if !root.is_absolute() {
            return Err(failure("记录目录必须为绝对路径"));
        }
        fs::create_dir_all(root.join("leases")).map_err(failure)?;
        let store = Arc::new(Self {
            root,
            failed: Mutex::new(None),
            poll: Mutex::new((0, Vec::new())),
            #[cfg(test)]
            _temporary: None,
            #[cfg(test)]
            quota: Mutex::new(None),
            #[cfg(test)]
            fail_phase: Mutex::new(None),
        });
        Ok(store)
    }
    #[cfg(test)]
    pub fn isolated() -> Arc<Self> {
        let dir = tempfile::tempdir().unwrap();
        let mut store = Self::open(dir.path().to_path_buf()).unwrap();
        Arc::get_mut(&mut store).unwrap()._temporary = Some(dir);
        store
    }
    fn lock(&self) -> Result<File, String> {
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join(".lock"))
            .map_err(failure)?;
        // Contention is bounded and fails closed; a foreign process cannot make
        // us wait forever while holding its lock or while blocked on storage.
        for _ in 0..100 {
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(std::fs::TryLockError::WouldBlock) => {
                    std::thread::sleep(std::time::Duration::from_millis(5))
                }
                Err(e) => return Err(failure(e)),
            }
        }
        Err(failure("记录正被另一窗口使用，请稍后重试"))
    }
    fn alive(&self, owner: &str) -> Result<bool, String> {
        let path = self.root.join("leases").join(format!("{owner}.lock"));
        match OpenOptions::new().read(true).write(true).open(path) {
            Ok(file) => match file.try_lock() {
                Ok(()) => Ok(false),
                Err(std::fs::TryLockError::WouldBlock) => Ok(true),
                Err(e) => Err(failure(e)),
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(e) => Err(failure(e)),
        }
    }
    fn clean_leases(&self) -> Result<(), String> {
        for entry in fs::read_dir(self.root.join("leases"))
            .map_err(failure)?
            .take(RECORD_LIMIT + 17)
        {
            let path = entry.map_err(failure)?.path();
            if path.extension().and_then(|s| s.to_str()) != Some("lock") {
                continue;
            }
            let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if valid_id(id) && !self.alive(id)? {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
    fn scan(&self) -> (Vec<(Record, PathBuf, u64)>, Vec<String>) {
        let mut records = Vec::new();
        let mut issues = Vec::new();
        let entries = match fs::read_dir(&self.root) {
            Ok(v) => v,
            Err(e) => return (records, vec![failure(e)]),
        };
        let mut count = 0;
        let mut bytes = 0u64;
        for (index, entry) in entries.enumerate() {
            if index > RECORD_LIMIT + 128 {
                issues.push(failure("记录目录条目超过上限，原文已保留"));
                break;
            }
            let result = (|| -> Result<_, String> {
                let entry = entry.map_err(failure)?;
                let path = entry.path();
                let pending = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.starts_with(".snapshot-"));
                if pending {
                    count += 1;
                    bytes = bytes.saturating_add(entry.metadata().map_err(failure)?.len());
                    return Err(failure(format!(
                        "发现未完成的日志快照，原文已保留：{}",
                        path.display()
                    )));
                }
                if path.extension().and_then(|s| s.to_str()) != Some("json") {
                    return Ok(None);
                }
                count += 1;
                if count > RECORD_LIMIT {
                    return Err(failure("记录数量超过上限，原文已保留"));
                }
                let meta = entry.metadata().map_err(failure)?;
                bytes = bytes.saturating_add(meta.len());
                if bytes > BYTE_LIMIT {
                    return Err(failure("记录容量超过上限，原文已保留"));
                }
                if !meta.is_file() || meta.len() > RECORD_BYTES {
                    return Err(failure(format!("记录过大或不是文件：{}", path.display())));
                }
                let mut bytes = Vec::new();
                File::open(&path)
                    .map_err(failure)?
                    .take(RECORD_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(failure)?;
                let envelope: Envelope = serde_json::from_slice(&bytes)
                    .map_err(|_| failure(format!("记录损坏，原文已保留：{}", path.display())))?;
                if envelope.version != VERSION {
                    return Err(failure(format!(
                        "记录版本不支持，原文已保留：{}",
                        path.display()
                    )));
                }
                let mut r = envelope.record;
                if !r.valid() || r.id != path.file_stem().unwrap_or_default().to_string_lossy() {
                    return Err(failure(format!(
                        "记录字段无效，原文已保留：{}",
                        path.display()
                    )));
                }
                r.active = self.alive(&r.owner)? && r.phase != "terminal";
                if !r.active && r.phase != "terminal" {
                    r.state = if matches!(r.phase.as_str(), "publishIntent" | "mutationIntent") {
                        "uncertain"
                    } else if r.phase == "cleanupIntent" {
                        "completed"
                    } else {
                        "interrupted"
                    }
                    .into();
                    if r.residual.is_none() && r.phase != "cleanupIntent" {
                        r.residual = r.temporary.clone();
                    }
                }
                Ok(Some((r, path, meta.len())))
            })();
            match result {
                Ok(Some(v)) => records.push(v),
                Ok(None) => {}
                Err(e) => {
                    if issues.len() < 16 {
                        issues.push(e);
                    }
                }
            }
        }
        (records, issues)
    }
    fn save(&self, record: &Record, new_intent: bool) -> Result<(), String> {
        let result = (|| {
            let _lock = self.lock()?;
            if !record.valid() {
                return Err(failure("记录字段超过支持范围"));
            }
            let (mut records, issues) = self.scan();
            if !issues.is_empty() {
                return Err(issues.join("；"));
            }
            // Acknowledgement is monotonic even when an old worker holds an
            // earlier ticket. It is never revoked by a late terminal update.
            let mut candidate = record.clone();
            candidate.acknowledged |= records
                .iter()
                .any(|(r, _, _)| r.id == record.id && r.acknowledged);
            let record = &candidate;
            records.sort_by_key(|(r, _, _)| std::cmp::Reverse(r.updated_at));
            let mut kept = usize::from(!record.active && !record.attention());
            for (r, path, _) in &records {
                if r.id != record.id && !r.active && !r.attention() {
                    kept += 1;
                    if kept > SUCCESS_HISTORY {
                        fs::remove_file(path).map_err(failure)?;
                    }
                }
            }
            let mut retained: Vec<_> = records.iter().filter(|(_, p, _)| p.exists()).collect();
            let envelope = Envelope {
                version: VERSION,
                record: record.clone(),
            };
            let bytes = serde_json::to_vec(&envelope).map_err(failure)?;
            if bytes.len() as u64 > RECORD_BYTES {
                return Err(failure("单项记录超过上限"));
            }
            #[cfg(test)]
            let (record_limit, byte_limit) = self
                .quota
                .lock()
                .unwrap()
                .unwrap_or((RECORD_LIMIT, BYTE_LIMIT));
            #[cfg(not(test))]
            let (record_limit, byte_limit) = (RECORD_LIMIT, BYTE_LIMIT);
            loop {
                let existing = retained.iter().find(|(r, _, _)| r.id == record.id);
                let total: u64 = retained.iter().map(|(_, _, n)| *n).sum();
                let reserve = retained
                    .iter()
                    .filter(|(r, _, _)| r.active && r.id != record.id)
                    .count() as u64
                    * RESERVED_RESULT;
                if retained.len() + usize::from(existing.is_none()) <= record_limit
                    && total.saturating_sub(existing.map_or(0, |(_, _, n)| *n))
                        + bytes.len() as u64
                        + reserve
                        + if new_intent { RESERVED_RESULT } else { 0 }
                        <= byte_limit
                {
                    break;
                }
                let removable = retained
                    .iter()
                    .rev()
                    .find(|(r, _, _)| r.id != record.id && !r.active && !r.attention())
                    .map(|(_, p, _)| p.clone());
                let Some(path) = removable else {
                    return Err(failure("记录容量已满，请先人工核实并处理历史记录"));
                };
                fs::remove_file(&path).map_err(failure)?;
                retained.retain(|(_, p, _)| *p != path);
            }
            #[cfg(test)]
            {
                let mut phase = self.fail_phase.lock().unwrap();
                if phase.as_deref() == Some(&record.phase) {
                    phase.take();
                    return Err(failure("注入日志落盘失败"));
                }
            }
            let mut pending = tempfile::Builder::new()
                .prefix(".snapshot-")
                .tempfile_in(&self.root)
                .map_err(failure)?;
            pending.write_all(&bytes).map_err(failure)?;
            pending.as_file().sync_all().map_err(failure)?;
            pending
                .persist(self.root.join(format!("{}.json", record.id)))
                .map_err(failure)?;
            Ok(())
        })();
        if let Ok(mut failed) = self.failed.lock() {
            *failed = result.as_ref().err().cloned();
        }
        result
    }
    pub fn page(&self, cursor: usize, attention_only: bool) -> Result<Page, String> {
        let _lock = self.lock()?;
        let (mut entries, mut issues) = self.scan();
        if let Some(error) = self.failed.lock().map_err(failure)?.clone() {
            if !issues.contains(&error) {
                issues.push(error);
            }
        }
        entries.retain(|(r, _, _)| !attention_only || r.attention());
        entries.sort_by_key(|(r, _, _)| (std::cmp::Reverse(r.updated_at), r.id.clone()));
        let mut poll = self.poll.lock().map_err(failure)?;
        if cursor == 0 {
            poll.0 = poll.0.wrapping_add(1) % (1usize << 32);
            if poll.0 == 0 {
                poll.0 = 1;
            }
            poll.1 = entries.into_iter().map(|(r, _, _)| r).collect();
        } else if cursor / 16384 != poll.0 {
            return Err("记录分页已刷新，请重新读取第一页".into());
        }
        let start = if cursor == 0 { 0 } else { cursor % 16384 };
        let mut records = Vec::new();
        let mut cost = 0;
        for r in poll.1.iter().skip(start).take(32) {
            let size = serde_json::to_vec(r).map_err(failure)?.len();
            if !records.is_empty() && cost + size > 240 * 1024 {
                break;
            }
            cost += size;
            records.push(r.clone());
        }
        let next = (start + records.len() < poll.1.len())
            .then_some(poll.0 * 16384 + start + records.len());
        Ok(Page {
            records,
            next,
            issues,
        })
    }
    pub fn acknowledge(&self, id: &str) -> Result<(), String> {
        if !valid_id(id) {
            return Err("记录标识无效".into());
        }
        let _lock = self.lock()?;
        let (records, issues) = self.scan();
        if !issues.is_empty() {
            return Err(issues.join("；"));
        }
        let display = records
            .iter()
            .find(|(r, _, _)| r.id == id)
            .ok_or("记录已改变，请刷新")?;
        if display.0.active {
            return Err("此记录仍在执行，请等待结束后再核实".into());
        }
        let mut r = serde_json::from_slice::<Envelope>(&fs::read(&display.1).map_err(failure)?)
            .map_err(failure)?
            .record;
        // Only the annotation changes. Original result, intent, paths and owner
        // remain intact, including an interrupted owner's unresolved intent.
        r.acknowledged = true;
        r.updated_at = now();
        let bytes = serde_json::to_vec(&Envelope {
            version: VERSION,
            record: r,
        })
        .map_err(failure)?;
        let mut pending = tempfile::Builder::new()
            .prefix(".snapshot-")
            .tempfile_in(&self.root)
            .map_err(failure)?;
        pending.write_all(&bytes).map_err(failure)?;
        pending.as_file().sync_all().map_err(failure)?;
        pending
            .persist(self.root.join(format!("{id}.json")))
            .map_err(failure)?;
        let mut processed: Vec<_> = records
            .iter()
            .filter(|(r, _, _)| r.id != id && !r.active && !r.attention())
            .collect();
        processed.sort_by_key(|(r, _, _)| std::cmp::Reverse(r.updated_at));
        for (_, path, _) in processed.into_iter().skip(SUCCESS_HISTORY - 1) {
            fs::remove_file(path).map_err(failure)?;
        }
        Ok(())
    }
}
impl Context {
    pub fn new(store: Arc<Store>, job_id: String, target: Target) -> Result<Self, String> {
        let id = crate::sftp_files::unique();
        if !valid_id(&id) {
            return Err(failure("无法生成记录所有者标识"));
        }
        let path = store.root.join("leases").join(format!("{id}.lock"));
        let lease = {
            let _lock = store.lock()?;
            store.clean_leases()?;
            let file = OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
                .map_err(failure)?;
            file.try_lock().map_err(failure)?;
            Arc::new(Lease {
                id,
                file: Some(file),
                path,
            })
        };
        Ok(Self {
            store,
            job_id,
            target,
            lease,
        })
    }
    pub fn begin(
        &self,
        kind: &str,
        task: Option<&str>,
        batch: Option<&str>,
        source: Option<String>,
        destination: Option<String>,
    ) -> Result<Ticket, String> {
        self.begin_full(kind, task, batch, source, destination, false, Vec::new())
    }
    pub fn begin_full(
        &self,
        kind: &str,
        task: Option<&str>,
        batch: Option<&str>,
        source: Option<String>,
        destination: Option<String>,
        overwrite: bool,
        roots: Vec<RootPair>,
    ) -> Result<Ticket, String> {
        let id = crate::sftp_files::unique();
        let record = Record {
            id: id.clone(),
            owner: self.lease.id.clone(),
            job_id: self.job_id.clone(),
            task_id: task.map(str::to_owned),
            attempt_id: id,
            batch_id: batch.map(str::to_owned),
            kind: kind.into(),
            target: self.target.clone(),
            source,
            destination,
            temporary: None,
            state: if kind.starts_with("batch") {
                "scanning"
            } else {
                "queued"
            }
            .into(),
            phase: "accepted".into(),
            message: String::new(),
            residual: None,
            created_at: now(),
            updated_at: now(),
            acknowledged: false,
            active: true,
            completed: 0,
            failed: 0,
            skipped: 0,
            total: None,
            overwrite,
            roots,
        };
        self.store.save(&record, true)?;
        Ok(Ticket {
            context: self.clone(),
            record,
        })
    }
}
impl Ticket {
    #[cfg(test)]
    pub fn id(&self) -> &str {
        &self.record.id
    }
    pub fn phase(&mut self, phase: &str, temporary: Option<String>) -> Result<(), String> {
        let mut next = self.record.clone();
        next.phase = phase.into();
        next.state = match phase {
            "temporaryIntent" | "transferring" => "transferring",
            "publishIntent" => "completing",
            _ => &next.state,
        }
        .into();
        next.updated_at = now();
        if temporary.is_some() {
            next.temporary = temporary;
        }
        self.context.store.save(&next, true)?;
        self.record = next;
        Ok(())
    }
    pub fn finish(
        &mut self,
        state: &str,
        message: &str,
        residual: Option<String>,
    ) -> Result<(), String> {
        let mut next = self.record.clone();
        next.state = state.into();
        next.phase = "terminal".into();
        next.message = message.chars().take(1024).collect();
        next.residual = residual;
        next.active = false;
        next.updated_at = now();
        self.context.store.save(&next, false)?;
        self.record = next;
        Ok(())
    }
    pub fn published(&mut self, residual: Option<String>) -> Result<(), String> {
        let mut next = self.record.clone();
        next.state = "completed".into();
        next.phase = "cleanupIntent".into();
        next.residual = residual;
        next.updated_at = now();
        self.context.store.save(&next, false)?;
        self.record = next;
        Ok(())
    }
    pub fn summary(
        &mut self,
        state: &str,
        completed: usize,
        failed: usize,
        skipped: usize,
        total: usize,
        message: &str,
        residual: Option<String>,
    ) -> Result<(), String> {
        self.record.completed = completed;
        self.record.failed = failed;
        self.record.skipped = skipped;
        self.record.total = Some(total);
        if matches!(state, "scanning" | "queued" | "transferring") {
            self.record.state = state.into();
            self.record.updated_at = now();
            self.context.store.save(&self.record, false)
        } else {
            self.finish(state, message, residual)
        }
    }
}

#[tauri::command]
pub fn sftp_history(
    state: tauri::State<'_, crate::tool_jobs::ToolJobs>,
    cursor: usize,
    attention_only: bool,
) -> Result<Page, String> {
    state.journal()?.page(cursor, attention_only)
}
#[tauri::command]
pub fn sftp_history_acknowledge(
    state: tauri::State<'_, crate::tool_jobs::ToolJobs>,
    id: String,
) -> Result<(), String> {
    state.journal()?.acknowledge(&id)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn context(store: Arc<Store>) -> Context {
        Context::new(
            store,
            "job".into(),
            Target {
                label: "original host".into(),
                port: 22,
                ..Default::default()
            },
        )
        .unwrap()
    }
    #[test]
    fn complete_target_and_review_survive_late_worker_updates() {
        let s = Store::isolated();
        let mut c = context(s.clone());
        c.target.label = format!("{}尾", "中".repeat(220));
        c.target.host_id = Some("original-id-".repeat(30));
        let expected = c.target.clone();
        let mut t = c
            .begin(
                "rename",
                None,
                None,
                Some("/source".into()),
                Some("/destination".into()),
            )
            .unwrap();
        t.finish("completed", "first", None).unwrap();
        s.acknowledge(t.id()).unwrap();
        t.finish("completed", "late", None).unwrap();
        let r = s.page(0, false).unwrap().records.remove(0);
        assert!(r.acknowledged);
        assert_eq!(r.target.label, expected.label);
        assert_eq!(r.target.host_id, expected.host_id);
    }
    #[test]
    fn attempts_keep_residuals_and_both_rename_paths() {
        let store = Store::isolated();
        let c = context(store.clone());
        let mut a = c
            .begin("upload", Some("task"), None, None, Some("/to".into()))
            .unwrap();
        a.phase("temporaryIntent", Some("/part-one".into()))
            .unwrap();
        a.finish("failed", "cleanup denied", Some("/part-one".into()))
            .unwrap();
        let mut b = c
            .begin("upload", Some("task"), None, None, Some("/to".into()))
            .unwrap();
        b.finish("completed", "", None).unwrap();
        let _r = c
            .begin(
                "rename",
                None,
                None,
                Some("/old".into()),
                Some("/new".into()),
            )
            .unwrap();
        let p = store.page(0, false).unwrap();
        assert_eq!(p.records.len(), 3);
        assert_ne!(a.id(), b.id());
        assert!(p
            .records
            .iter()
            .any(|r| r.residual.as_deref() == Some("/part-one")));
        assert!(p.records.iter().any(
            |r| r.source.as_deref() == Some("/old") && r.destination.as_deref() == Some("/new")
        ));
    }
    #[test]
    fn corruption_preserves_original_and_blocks_intent() {
        let store = Store::isolated();
        let path = store.root.join("bad.json");
        fs::write(&path, b"{truncated").unwrap();
        assert!(context(store.clone())
            .begin("remove", None, None, Some("/file".into()), None)
            .is_err());
        assert_eq!(fs::read(path).unwrap(), b"{truncated");
        assert!(!store.page(0, false).unwrap().issues.is_empty());
    }
    #[test]
    fn lease_survives_atomic_snapshot_replacement() {
        let store = Store::isolated();
        let mut t = context(store.clone())
            .begin(
                "rename",
                None,
                None,
                Some("/old".into()),
                Some("/new".into()),
            )
            .unwrap();
        t.phase("mutationIntent", None).unwrap();
        let other = Store::open(store.root.clone()).unwrap();
        assert!(other.page(0, false).unwrap().records[0].active);
        assert!(other.acknowledge(t.id()).is_err());
        drop(t);
        let r = other.page(0, false).unwrap().records.remove(0);
        assert!(!r.active);
        assert_eq!(r.state, "uncertain");
        other.acknowledge(&r.id).unwrap();
        assert!(other.page(0, false).unwrap().records[0].acknowledged);
    }
    #[test]
    fn review_preserves_raw_result_and_cannot_race_active_cleanup() {
        let s = Store::isolated();
        let mut t = context(s.clone())
            .begin("upload", None, None, None, Some("/target".into()))
            .unwrap();
        t.phase("publishIntent", Some("/part".into())).unwrap();
        t.published(Some("/part".into())).unwrap();
        assert!(s.acknowledge(t.id()).is_err());
        let id = t.id().to_owned();
        drop(t);
        s.acknowledge(&id).unwrap();
        let raw: Envelope =
            serde_json::from_slice(&fs::read(s.root.join(format!("{id}.json"))).unwrap()).unwrap();
        assert_eq!(raw.record.phase, "cleanupIntent");
        assert_eq!(raw.record.state, "completed");
        assert_eq!(raw.record.residual.as_deref(), Some("/part"));
        assert!(raw.record.acknowledged);
    }
    #[test]
    fn unknown_versions_and_semantic_damage_keep_other_records_visible() {
        for damage in ["version", "kind", "port"] {
            let s = Store::isolated();
            let c = context(s.clone());
            let mut a = c
                .begin("mkdir", None, None, Some("/a".into()), None)
                .unwrap();
            a.finish("completed", "", None).unwrap();
            let mut b = c
                .begin("mkdir", None, None, Some("/b".into()), None)
                .unwrap();
            b.finish("completed", "", None).unwrap();
            let path = s.root.join(format!("{}.json", b.id()));
            let mut value: serde_json::Value =
                serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
            match damage {
                "version" => value["version"] = 2.into(),
                "kind" => value["record"]["kind"] = "futureKind".into(),
                _ => value["record"]["target"]["port"] = 0.into(),
            };
            let bytes = serde_json::to_vec(&value).unwrap();
            fs::write(&path, &bytes).unwrap();
            let p = s.page(0, false).unwrap();
            assert_eq!(p.records.len(), 1);
            assert!(!p.issues.is_empty());
            assert!(c
                .begin("remove", None, None, Some("/no".into()), None)
                .is_err());
            assert_eq!(fs::read(path).unwrap(), bytes);
        }
    }
    #[test]
    fn contention_and_capacity_are_retryable_after_release() {
        let s = Store::isolated();
        let c = context(s.clone());
        {
            let _lock = s.lock().unwrap();
            assert!(c
                .begin("remove", None, None, Some("/no".into()), None)
                .err()
                .unwrap()
                .contains("另一窗口"));
        }
        let mut t = c
            .begin("remove", None, None, Some("/yes".into()), None)
            .unwrap();
        t.finish("failed", "pinned", Some("/part".into())).unwrap();
        *s.quota.lock().unwrap() = Some((1, BYTE_LIMIT));
        assert!(c
            .begin("mkdir", None, None, Some("/full".into()), None)
            .is_err());
        *s.quota.lock().unwrap() = None;
        assert!(c
            .begin("mkdir", None, None, Some("/after".into()), None)
            .is_ok());
    }
    #[test]
    fn unconfirmed_attempts_survive_success_pruning_and_snapshot_pages() {
        let s = Store::isolated();
        let c = context(s.clone());
        let mut pinned = c
            .begin("upload", Some("task"), None, None, Some("/dest".into()))
            .unwrap();
        pinned
            .finish("failed", "residual", Some("/part".into()))
            .unwrap();
        for _ in 0..132 {
            let mut t = c
                .begin("mkdir", None, None, Some("/dir".into()), None)
                .unwrap();
            t.finish("completed", "", None).unwrap();
        }
        let mut p = s.page(0, false).unwrap();
        let mut records = p.records;
        let expected_next = p.next;
        let mut extra = c
            .begin("mkdir", None, None, Some("/later".into()), None)
            .unwrap();
        extra.finish("completed", "", None).unwrap();
        while let Some(next) = p.next {
            p = s.page(next, false).unwrap();
            records.extend(p.records.clone());
        }
        assert!(expected_next.is_some());
        assert_eq!(records.len(), 129);
        assert!(records.iter().any(|r| r.id == pinned.id()));
        assert_eq!(
            records.iter().filter(|r| r.state == "completed").count(),
            128
        );
    }
    #[test]
    fn failed_confirmation_preserves_intent_on_disk_and_releases_lease() {
        let s = Store::isolated();
        let mut t = context(s.clone())
            .begin("upload", None, None, None, Some("/target".into()))
            .unwrap();
        t.phase("publishIntent", Some("/part".into())).unwrap();
        s.inject_failure("cleanupIntent");
        assert!(t.published(Some("/part".into())).is_err());
        drop(t);
        let p = s.page(0, false).unwrap();
        assert_eq!(p.records[0].state, "uncertain");
        assert!(!p.records[0].active);
        assert_eq!(p.records[0].temporary.as_deref(), Some("/part"));
    }
    #[test]
    fn orphaned_internal_snapshot_is_reported_and_never_promoted() {
        let s = Store::isolated();
        let path = s.root.join(".snapshot-orphan");
        fs::write(&path, b"unfinished").unwrap();
        assert!(context(s.clone())
            .begin("remove", None, None, Some("/no".into()), None)
            .is_err());
        assert!(!s.page(0, false).unwrap().issues.is_empty());
        assert_eq!(fs::read(path).unwrap(), b"unfinished");
    }
}
