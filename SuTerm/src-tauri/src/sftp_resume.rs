//! Recovery metadata is separate from audit history. A saved path never grants
//! access: recovery always claims a record and asks the native picker again.
use crate::sftp_journal::{Context, Target};
use crate::sftp_recovery_read::{
    read_error, RecoveryReadError, READ_RECORD_CHANGED, READ_STORE_BUSY,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

const VERSION: u32 = 1;
const LIMIT: usize = 1024;
const BYTES: u64 = 16 * 1024 * 1024;
const RECORD_BYTES: u64 = 64 * 1024;
const RESULT_RESERVE: u64 = 16 * 1024;
fn fail(e: impl std::fmt::Display) -> String {
    format!("SFTP 可靠记录不可用（恢复资料）：{e}")
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn id_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn digest_ok(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
pub fn hex(hash: &Sha256) -> String {
    format!("{:x}", hash.clone().finalize())
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Seed {
    pub temporary: String,
    pub offset: u64,
    pub prefix_sha256: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub root_id: String,
    pub parent_id: Option<String>,
    pub job_id: String,
    pub task_id: String,
    pub direction: String,
    pub target: Target,
    pub source: Option<String>,
    pub destination: Option<String>,
    pub temporary: Option<String>,
    pub total: Option<u64>,
    pub sha256: Option<String>,
    pub offset: u64,
    pub prefix_sha256: Option<String>,
    pub state: String,
    pub phase: String,
    pub message: String,
    pub updated_at: u64,
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub retired: bool,
    #[serde(default)]
    pub seed: Option<Seed>,
}
impl Record {
    pub fn seed(&self) -> Option<Seed> {
        self.seed
            .clone()
            .or_else(|| {
                Some(Seed {
                    temporary: self.temporary.clone()?,
                    offset: self.offset,
                    prefix_sha256: self.prefix_sha256.clone()?,
                })
            })
            .filter(|s| s.offset > 0)
    }
    pub fn terminal(&self) -> bool {
        self.retired
            || matches!(
                self.state.as_str(),
                "completed" | "abandoned" | "superseded"
            )
    }
    fn valid(&self) -> bool {
        id_ok(&self.id)
            && id_ok(&self.root_id)
            && self.parent_id.as_deref().is_none_or(id_ok)
            && !self.job_id.is_empty()
            && self.job_id.len() <= 200
            && id_ok(&self.task_id)
            && matches!(self.direction.as_str(), "upload" | "download")
            && self.target.port > 0
            && [&self.source, &self.destination, &self.temporary]
                .iter()
                .all(|s| {
                    s.as_ref()
                        .is_none_or(|s| s.len() <= 16384 && !s.contains('\0'))
                })
            && self.sha256.as_deref().is_none_or(digest_ok)
            && self.prefix_sha256.as_deref().is_none_or(digest_ok)
            && self.seed.as_ref().is_none_or(|s| {
                !s.temporary.is_empty()
                    && s.temporary.len() <= 16384
                    && !s.temporary.contains('\0')
                    && digest_ok(&s.prefix_sha256)
                    && self.total.is_some_and(|n| s.offset <= n)
                    && self.sha256.is_some()
            })
            && self
                .total
                .is_none_or(|n| n <= 9_007_199_254_740_991 && self.offset <= n)
            && self.offset <= 9_007_199_254_740_991
            && (self.offset == 0
                || self.sha256.is_some()
                    && self.prefix_sha256.is_some()
                    && self.temporary.is_some())
            && matches!(
                self.state.as_str(),
                "preparing"
                    | "transferring"
                    | "paused"
                    | "interrupted"
                    | "failed"
                    | "uncertain"
                    | "completed"
                    | "abandoned"
                    | "superseded"
            )
            && matches!(
                self.phase.as_str(),
                "accepted"
                    | "baseline"
                    | "temporaryIntent"
                    | "transferring"
                    | "publishing"
                    | "terminal"
            )
            && self.message.len() <= 8192
            && self.updated_at <= 9_007_199_254_740_991
            && self.target.label.len() <= 4096
            && self.target.address.len() <= 4096
            && self.target.user.len() <= 4096
    }
    pub fn same_target(&self, target: &Target) -> bool {
        self.target.host_id == target.host_id
            && self.target.address == target.address
            && self.target.port == target.port
            && self.target.user == target.user
            && self.target.ssh_alias == target.ssh_alias
            && self.target.config_revision.as_ref().is_none_or(|revision| crate::ssh::checkpoint_revision_matches(revision,target.config_revision.as_deref(),target))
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
}
pub struct Session {
    pub record: Record,
    store: Arc<Store>,
    _claim: Arc<File>,
}
impl Store {
    pub fn open(root: PathBuf) -> Result<Arc<Self>, String> {
        if !root.is_absolute() {
            return Err(fail("恢复目录必须是绝对路径"));
        }
        fs::create_dir_all(root.join("claims")).map_err(fail)?;
        Ok(Arc::new(Self { root }))
    }
    fn lock(&self) -> Result<File, String> {
        self.lock_with_busy(&fail("恢复资料正在更新或被占用，请稍后重试"))
    }
    fn read_lock(&self) -> Result<File, String> {
        self.lock_with_busy(READ_STORE_BUSY)
    }
    fn lock_with_busy(&self, busy: &str) -> Result<File, String> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join(".lock"))
            .map_err(fail)?;
        for _ in 0..100 {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(std::fs::TryLockError::WouldBlock) => {
                    std::thread::sleep(std::time::Duration::from_millis(5))
                }
                Err(e) => return Err(fail(e)),
            }
        }
        Err(busy.into())
    }
    fn claim_file(&self, id: &str) -> Result<File, String> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join("claims").join(format!("{id}.lock")))
            .map_err(fail)?;
        match file.try_lock() {
            Ok(()) => {}
            Err(std::fs::TryLockError::WouldBlock) => {
                return Err(fail("此传输有活动任务或已被认领"));
            }
            Err(error) => return Err(fail(error)),
        }
        Ok(file)
    }
    fn active_claim(&self, id: &str) -> Result<bool, String> {
        let file = match OpenOptions::new()
            .read(true)
            .write(true)
            .open(self.root.join("claims").join(format!("{id}.lock")))
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(fail(e)),
        };
        match file.try_lock() {
            Ok(()) => Ok(false),
            Err(std::fs::TryLockError::WouldBlock) => Ok(true),
            Err(e) => Err(fail(e)),
        }
    }
    fn clean_claims_locked(&self) -> Result<(), String> {
        for (i, entry) in fs::read_dir(self.root.join("claims"))
            .map_err(fail)?
            .enumerate()
        {
            if i > LIMIT * 2 + 128 {
                return Err(fail("恢复认领句柄达到上限，请先关闭已结束的连接"));
            }
            let path = entry.map_err(fail)?.path();
            let id = path
                .file_stem()
                .and_then(|s| s.to_str())
                .ok_or_else(|| fail("恢复认领文件名无效"))?;
            if !id_ok(id) || path.extension().and_then(|s| s.to_str()) != Some("lock") {
                return Err(fail("恢复认领目录存在异常条目"));
            }
            if !self.root.join(format!("{id}.json")).exists() {
                let file = OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&path)
                    .map_err(fail)?;
                match file.try_lock() {
                    Ok(()) => {
                        drop(file);
                        fs::remove_file(path).map_err(fail)?;
                    }
                    Err(std::fs::TryLockError::WouldBlock) => {}
                    Err(error) => return Err(fail(error)),
                }
            }
        }
        Ok(())
    }
    fn scan(&self) -> (Vec<(Record, u64)>, Vec<String>) {
        let mut records = Vec::new();
        let mut issues = Vec::new();
        let mut bytes = 0u64;
        let entries = match fs::read_dir(&self.root) {
            Ok(v) => v,
            Err(e) => return (records, vec![fail(e)]),
        };
        for (i, entry) in entries.enumerate() {
            if i > LIMIT + 128 {
                issues.push(fail("恢复目录条目超限，已保留原文"));
                break;
            }
            let result = (|| -> Result<Option<(Record, u64)>, String> {
                let path = entry.map_err(fail)?.path();
                if path
                    .file_name()
                    .and_then(|p| p.to_str())
                    .is_some_and(|p| p.starts_with(".snapshot-"))
                {
                    return Err(fail("恢复快照未完成，已保留原文"));
                }
                if path.extension().and_then(|p| p.to_str()) != Some("json") {
                    return Ok(None);
                }
                let meta = fs::symlink_metadata(&path).map_err(fail)?;
                bytes = bytes.saturating_add(meta.len());
                if !meta.is_file()
                    || meta.file_type().is_symlink()
                    || meta.len() > RECORD_BYTES
                    || bytes > BYTES
                    || records.len() >= LIMIT
                {
                    return Err(fail("恢复资料容量/格式超限，已保留原文"));
                }
                let mut raw = Vec::new();
                File::open(&path)
                    .map_err(fail)?
                    .take(RECORD_BYTES + 1)
                    .read_to_end(&mut raw)
                    .map_err(fail)?;
                let envelope: Envelope = serde_json::from_slice(&raw)
                    .map_err(|_| fail(format!("恢复资料损坏，已保留：{}", path.display())))?;
                if envelope.version != VERSION {
                    return Err(fail("恢复资料版本不支持，已保留原文"));
                }
                let mut r = envelope.record;
                if !r.valid() || path.file_stem().unwrap_or_default().to_string_lossy() != r.root_id
                {
                    return Err(fail("恢复资料字段无效，已保留原文"));
                }
                r.active = !r.terminal() && self.active_claim(&r.root_id)?;
                if !r.active && !r.terminal() && r.state != "uncertain" {
                    r.state = if r.phase == "publishing" {
                        "uncertain"
                    } else {
                        "interrupted"
                    }
                    .into();
                }
                Ok(Some((r, meta.len())))
            })();
            match result {
                Ok(Some(r)) => records.push(r),
                Ok(None) => {}
                Err(e) => {
                    if issues.len() < 16 {
                        issues.push(e)
                    }
                }
            }
        }
        (records, issues)
    }
    fn write_locked(&self, r: &Record) -> Result<(), String> {
        self.clean_claims_locked()?;
        if !r.valid() {
            return Err(fail("恢复资料字段无效或超限"));
        }
        let (mut records, issues) = self.scan();
        if !issues.is_empty() {
            return Err(issues.join("；"));
        }
        records.sort_by_key(|(r, _)| std::cmp::Reverse(r.updated_at));
        let mut kept = usize::from(r.terminal());
        for (old, _) in &records {
            if old.root_id != r.root_id && old.terminal() {
                kept += 1;
                if kept > 128 {
                    fs::remove_file(self.root.join(format!("{}.json", old.root_id)))
                        .map_err(fail)?;
                }
            }
        }
        records.retain(|(old, _)| self.root.join(format!("{}.json", old.root_id)).exists());
        let mut persisted = r.clone();
        persisted.active = false;
        let raw = serde_json::to_vec(&Envelope {
            version: VERSION,
            record: persisted,
        })
        .map_err(fail)?;
        let previous = records.iter().find(|(old, _)| old.root_id == r.root_id);
        if previous.is_some_and(|(old, _)| {
            old.id != r.id && r.parent_id.as_deref() != Some(old.id.as_str())
        }) {
            return Err(fail("恢复资格已由新尝试承接，拒绝旧写入者"));
        }
        let reserve = records
            .iter()
            .filter(|(old, _)| old.root_id != r.root_id && !old.terminal())
            .count() as u64
            * RESULT_RESERVE;
        if raw.len() as u64 > RECORD_BYTES
            || records.len() + usize::from(previous.is_none()) > LIMIT
            || records
                .iter()
                .map(|(_, n)| n)
                .sum::<u64>()
                .saturating_sub(previous.map_or(0, |(_, n)| *n))
                + raw.len() as u64
                + reserve
                + if r.terminal() { 0 } else { RESULT_RESERVE }
                > BYTES
        {
            return Err(fail("恢复资料已满，请显式放弃不再需要的恢复资格"));
        }
        let mut tmp = tempfile::Builder::new()
            .prefix(".snapshot-")
            .tempfile_in(&self.root)
            .map_err(fail)?;
        tmp.write_all(&raw).map_err(fail)?;
        tmp.as_file().sync_all().map_err(fail)?;
        tmp.persist(self.root.join(format!("{}.json", r.root_id)))
            .map_err(fail)?;
        Ok(())
    }
    pub fn create(
        self: &Arc<Self>,
        context: &Context,
        task_id: &str,
        direction: &str,
        source: Option<String>,
        destination: Option<String>,
        parent: Option<&Session>,
    ) -> Result<Session, String> {
        let _lock = self.lock()?;
        let id = crate::sftp_files::unique();
        let root_id = parent.map_or_else(|| id.clone(), |s| s.record.root_id.clone());
        let claim = match parent {
            Some(s) => s._claim.clone(),
            None => Arc::new(self.claim_file(&root_id)?),
        };
        let seed = parent.and_then(|s| s.record.seed());
        let record = Record {
            id,
            root_id,
            parent_id: parent.map(|s| s.record.id.clone()),
            job_id: context.job_id.clone(),
            task_id: task_id.into(),
            direction: direction.into(),
            target: context.target.clone(),
            source,
            destination,
            temporary: parent.and_then(|s| s.record.temporary.clone()),
            total: parent.and_then(|s| s.record.total),
            sha256: parent.and_then(|s| s.record.sha256.clone()),
            offset: parent.map_or(0, |s| s.record.offset),
            prefix_sha256: parent.and_then(|s| s.record.prefix_sha256.clone()),
            state: "preparing".into(),
            phase: "accepted".into(),
            message: String::new(),
            updated_at: now(),
            active: true,
            retired: false,
            seed,
        };
        self.write_locked(&record)?;
        Ok(Session {
            record,
            store: self.clone(),
            _claim: claim,
        })
    }
    pub fn claim(self: &Arc<Self>, id: &str, allow_uncertain: bool) -> Result<Session, String> {
        if !id_ok(id) {
            return Err(fail("恢复标识无效"));
        }
        let _lock = self.lock()?;
        let (records, issues) = self.scan();
        if !issues.is_empty() {
            return Err(issues.join("；"));
        }
        let r = records
            .into_iter()
            .find(|(r, _)| r.id == id)
            .ok_or("恢复资料已变化，请刷新")?
            .0;
        if r.active || r.terminal() || r.state == "uncertain" && !allow_uncertain {
            return Err("此传输正在执行、已结束或发布待核实；不能自动续传或重放".into());
        }
        let claim = Arc::new(self.claim_file(&r.root_id)?);
        Ok(Session {
            record: r,
            store: self.clone(),
            _claim: claim,
        })
    }
    pub fn page(&self, cursor: usize) -> Result<Page, String> {
        let _lock = self.read_lock()?;
        let (mut records, issues) = self.scan();
        records.sort_by_key(|(r, _)| (std::cmp::Reverse(r.updated_at), r.id.clone()));
        if cursor > records.len() {
            return Err(READ_RECORD_CHANGED.into());
        }
        let mut page = Vec::new();
        let mut cost = 0;
        for (r, _) in records.iter().skip(cursor).take(32) {
            let mut view = r.clone();
            if let Some(seed) = r.seed() {
                if seed.offset > view.offset {
                    view.offset = seed.offset;
                    view.prefix_sha256 = Some(seed.prefix_sha256);
                    view.temporary = Some(seed.temporary);
                }
            }
            let n = serde_json::to_vec(&view).map_err(fail)?.len();
            if !page.is_empty() && cost + n > 240 * 1024 {
                break;
            }
            cost += n;
            page.push(view);
        }
        let next = (cursor + page.len() < records.len()).then_some(cursor + page.len());
        Ok(Page {
            records: page,
            next,
            issues,
        })
    }
}
impl Session {
    pub fn change(&mut self, update: impl FnOnce(&mut Record)) -> Result<(), String> {
        let mut next = self.record.clone();
        update(&mut next);
        next.updated_at = now();
        next.active = true;
        let _lock = self.store.lock()?;
        self.store.write_locked(&next)?;
        self.record = next;
        Ok(())
    }
    pub fn state(&mut self, state: &str, message: &str) -> Result<(), String> {
        if self.record.state == "uncertain" && state != "uncertain" {
            return Ok(());
        }
        self.change(|r| {
            r.state = state.into();
            r.message = message.chars().take(1024).collect();
            if r.terminal() {
                r.phase = "terminal".into();
            }
        })
    }
    pub fn checkpoint(&mut self, offset: u64, hash: &Sha256) -> Result<(), String> {
        let digest = hex(hash);
        self.change(|r| {
            r.offset = offset;
            r.prefix_sha256 = Some(digest);
            r.phase = "transferring".into();
            r.state = "transferring".into();
        })
    }
}

#[tauri::command]
pub fn sftp_recoveries(
    state: tauri::State<'_, crate::tool_jobs::ToolJobs>,
    cursor: Option<usize>,
) -> Result<Page, RecoveryReadError> {
    (|| state.journal()?.recovery()?.page(cursor.unwrap_or(0)))().map_err(read_error)
}
#[tauri::command]
pub fn sftp_recovery_abandon(
    state: tauri::State<'_, crate::tool_jobs::ToolJobs>,
    recovery_id: String,
) -> Result<(), String> {
    let mut s = state.journal()?.recovery()?.claim(&recovery_id, true)?;
    s.change(|r| {
        r.retired = true;
        if r.state != "uncertain" {
            r.state = "abandoned".into();
            r.phase = "terminal".into();
        }
        r.message
            .push_str("；用户已放弃恢复资格，临时文件保留，未自动删除");
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, Arc<Store>, Context) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("recovery-v1")).unwrap();
        let context = Context::new(
            crate::sftp_journal::Store::isolated(),
            "resume-test".into(),
            Target {
                port: 22,
                address: "fixture".into(),
                ..Default::default()
            },
        )
        .unwrap();
        (dir, store, context)
    }
    #[test]
    fn read_contract_busy_changed_and_real_lock_failure_are_distinct() {
        let (_dir, store, _context) = fixture();
        let held = store.lock().unwrap();
        let error = store.page(0).err().unwrap();
        assert_eq!(read_error(error).code, "storeBusy");
        drop(held);
        assert!(store.page(0).is_ok());
        assert_eq!(
            read_error(store.page(1).err().unwrap()).code,
            "recordChanged"
        );

        fs::remove_file(store.root.join(".lock")).unwrap();
        fs::create_dir(store.root.join(".lock")).unwrap();
        let error = read_error(store.page(0).err().unwrap());
        assert_eq!(error.code, "unavailable");
        assert!(!error.message.contains("被占用"));
    }
    #[test]
    fn read_contract_claim_filesystem_failure_is_not_activity() {
        let (_dir, store, _context) = fixture();
        fs::create_dir(store.root.join("claims/bad.lock")).unwrap();
        let error = store.claim_file("bad").err().unwrap();
        assert!(!error.contains("有活动任务"));
        assert!(store.active_claim("bad").is_err());
    }
    fn transfer(store: &Arc<Store>, context: &Context) -> Session {
        store
            .create(
                context,
                "task",
                "upload",
                Some("source".into()),
                Some("/target".into()),
                None,
            )
            .unwrap()
    }
    fn seed(session: &mut Session) {
        let mut hash = Sha256::new();
        hash.update(b"prefix");
        session
            .change(|r| {
                r.total = Some(6);
                r.sha256 = Some(hex(&hash));
                r.temporary = Some("/old.part".into());
            })
            .unwrap();
        session.checkpoint(6, &hash).unwrap();
    }
    #[test]
    fn root_claim_is_exclusive_and_released_after_owner_exits() {
        let (_dir, store, context) = fixture();
        let owner = transfer(&store, &context);
        let id = owner.record.id.clone();
        let second = Store::open(store.root.clone()).unwrap();
        assert!(second.claim(&id, false).is_err());
        assert!(second.page(0).unwrap().records[0].active);
        drop(owner);
        let resumed = second.claim(&id, false).unwrap();
        assert_eq!(resumed.record.state, "interrupted");
        assert!(store.claim(&id, false).is_err());
    }
    #[test]
    fn atomic_head_adoption_never_reactivates_parent_and_keeps_seed() {
        let (_dir, store, context) = fixture();
        let mut old = transfer(&store, &context);
        seed(&mut old);
        let old_id = old.record.id.clone();
        let mut child = store
            .create(
                &context,
                "task2",
                "upload",
                old.record.source.clone(),
                old.record.destination.clone(),
                Some(&old),
            )
            .unwrap();
        let child_id = child.record.id.clone();
        assert_eq!(child.record.root_id, old.record.root_id);
        child
            .change(|r| {
                r.temporary = Some("/new.part".into());
                r.offset = 0;
                r.prefix_sha256 = Some(hex(&Sha256::new()));
                r.phase = "temporaryIntent".into();
            })
            .unwrap();
        assert!(old.state("failed", "late writer").is_err());
        drop(old);
        drop(child);
        assert!(store.claim(&old_id, false).is_err());
        let child = store.claim(&child_id, false).unwrap();
        assert_eq!(child.record.seed().unwrap().offset, 6);
        let view = store.page(0).unwrap().records.remove(0);
        assert_eq!(view.offset, 6);
        assert_eq!(view.temporary.as_deref(), Some("/old.part"));
        drop(child);
        let mut child = store.claim(&child_id, false).unwrap();
        child.state("abandoned", "explicit").unwrap();
        drop(child);
        for i in 0..130 {
            let mut record = transfer(&store, &context);
            record.state("completed", &format!("done{i}")).unwrap();
        }
        assert!(store.claim(&old_id, false).is_err());
        assert!(store.claim(&child_id, false).is_err());
    }
    #[test]
    fn uncertain_is_not_replayed_or_erased_by_generic_stop() {
        let (_dir, store, context) = fixture();
        let mut s = transfer(&store, &context);
        let id = s.record.id.clone();
        s.change(|r| {
            r.phase = "publishing".into();
        })
        .unwrap();
        drop(s);
        assert!(store.claim(&id, false).is_err());
        let mut uncertain = store.claim(&id, true).unwrap();
        uncertain.state("abandoned", "late cancel").unwrap();
        assert_eq!(uncertain.record.state, "uncertain");
        uncertain.change(|r| r.retired = true).unwrap();
        drop(uncertain);
        let r = store.page(0).unwrap().records.remove(0);
        assert_eq!(r.state, "uncertain");
        assert!(r.retired);
        assert!(store.claim(&id, true).is_err());
    }
    #[test]
    fn corruption_and_future_versions_preserve_raw_and_block_new_intents() {
        let (_dir, store, context) = fixture();
        let s = transfer(&store, &context);
        let path = store.root.join(format!("{}.json", s.record.root_id));
        drop(s);
        let mut envelope: serde_json::Value =
            serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        envelope["version"] = 2.into();
        let raw = serde_json::to_vec(&envelope).unwrap();
        fs::write(&path, &raw).unwrap();
        assert!(!store.page(0).unwrap().issues.is_empty());
        assert!(store
            .create(&context, "t2", "upload", None, None, None)
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
        fs::write(&path, b"{broken").unwrap();
        assert!(store
            .create(&context, "t3", "upload", None, None, None)
            .is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{broken");
    }
    #[test]
    fn unconfirmed_checkpoints_are_not_inferred_from_partial_size() {
        let (dir, store, context) = fixture();
        let mut s = transfer(&store, &context);
        seed(&mut s);
        let path = dir.path().join("partial");
        fs::write(&path, b"prefixEXTRA-UNCONFIRMED").unwrap();
        s.change(|r| r.temporary = Some(path.display().to_string()))
            .unwrap();
        let id = s.record.id.clone();
        let part = s.record.temporary.clone();
        drop(s);
        let loaded = store.claim(&id, false).unwrap();
        assert_eq!(loaded.record.offset, 6);
        assert_eq!(loaded.record.temporary, part);
        assert!(loaded.record.sha256.is_some());
        assert_eq!(fs::read(path).unwrap(), b"prefixEXTRA-UNCONFIRMED");
    }
    #[test]
    fn bounded_capacity_and_snapshot_damage_stop_before_new_record() {
        let (_dir, store, context) = fixture();
        let s = transfer(&store, &context);
        let template = s.record.clone();
        drop(s);
        for i in 1..LIMIT {
            let mut r = template.clone();
            r.id = format!("capacity-{i}");
            r.root_id = r.id.clone();
            fs::write(
                store.root.join(format!("{}.json", r.root_id)),
                serde_json::to_vec(&Envelope {
                    version: VERSION,
                    record: r,
                })
                .unwrap(),
            )
            .unwrap();
        }
        assert!(store
            .create(&context, "next", "upload", None, None, None)
            .is_err());
        assert_eq!(store.page(0).unwrap().issues.len(), 0);
        fs::write(store.root.join(".snapshot-interrupted"), b"original").unwrap();
        assert!(!store.page(0).unwrap().issues.is_empty());
        assert_eq!(
            fs::read(store.root.join(".snapshot-interrupted")).unwrap(),
            b"original"
        );
    }
    #[test]
    fn stale_claim_files_are_cleaned_without_removing_live_locks() {
        let (_dir, store, context) = fixture();
        let s = transfer(&store, &context);
        let live = s.record.root_id.clone();
        File::create(store.root.join("claims/orphan.lock")).unwrap();
        let mut next = transfer(&store, &context);
        next.state("completed", "done").unwrap();
        assert!(!store.root.join("claims/orphan.lock").exists());
        assert!(store
            .root
            .join("claims")
            .join(format!("{live}.lock"))
            .exists());
        assert!(store.claim(&s.record.id, false).is_err());
    }
}
