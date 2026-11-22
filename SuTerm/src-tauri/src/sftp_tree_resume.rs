//! A directory batch owns one recovery claim. Paths here are evidence, never
//! filesystem authority. Immutable plans, paged ACKs and the active checkpoint
//! have separate atomic commits; byte checkpoints never serialize the manifest.
use crate::sftp_journal::{Context, Target};
use crate::sftp_recovery_read::{
    read_message, READ_RECORD_CHANGED, READ_SNAPSHOT_UPDATING, READ_STORE_BUSY,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

pub const VERSION: u32 = 1;
pub const BATCH_LIMIT: usize = 1024;
pub const ITEM_LIMIT: usize = 20_000;
pub const PLAN_BYTES: u64 = 96 * 1024 * 1024;
pub const PROGRESS_BYTES: u64 = 128 * 1024 * 1024;
pub const CHECKPOINT_BYTES: u64 = 512 * 1024;
pub const DIFFERENCE_BYTES: u64 = 96 * 1024 * 1024;
pub const DIFFERENCE_LIMIT: usize = ITEM_LIMIT * 2 + 64;
pub const TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
// This covers the largest legal head, a checkpoint and an atomic replacement.
pub const RESULT_RESERVE: u64 = 16 * 1024 * 1024;
const HEAD_BYTES: u64 = 8 * 1024 * 1024;
const PAGE_ITEMS: usize = 128;
const PAGE_BYTES: u64 = 16 * 1024 * 1024;
const BATCH_FILES: usize = 1024;
const SAFE_INTEGER: u64 = 9_007_199_254_740_991;
pub const WAIT_CANCELLED: &str = "SFTP_TREE_WRITER_WAIT_CANCELLED";
pub const WRITER_BUSY: &str = "SFTP_TREE_WRITER_BUSY";

pub fn wait_cancelled(message: &str) -> bool {
    message.contains(WAIT_CANCELLED)
}
pub fn writer_busy(message: &str) -> bool {
    message.starts_with(WRITER_BUSY)
}

#[derive(Clone)]
pub struct Cancellation {
    alive: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
}
impl Cancellation {
    pub fn new(alive: Arc<AtomicBool>, cancelled: Arc<AtomicBool>) -> Self {
        Self { alive, cancelled }
    }
    fn check(&self, ignore_explicit_cancel: bool) -> Result<(), String> {
        if !self.alive.load(Ordering::Acquire)
            || !ignore_explicit_cancel && self.cancelled.load(Ordering::Acquire)
        {
            Err(WAIT_CANCELLED.into())
        } else {
            Ok(())
        }
    }
}

fn fail(error: impl std::fmt::Display) -> String {
    format!("SFTP 目录恢复资料不可用，已停止新的文件修改：{error}")
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}
fn text_ok(value: &str, limit: usize) -> bool {
    value.len() <= limit && !value.contains('\0')
}
fn path_ok(value: &str) -> bool {
    !value.is_empty() && text_ok(value, 65_536)
}
fn relative_ok(value: &str) -> bool {
    text_ok(value, 32_768)
        && (value.is_empty()
            || value
                .split('/')
                .all(|p| !p.is_empty() && p != "." && p != ".."))
}
fn absolute_remote(value: &str) -> bool {
    value.starts_with('/')
        && crate::sftp_protocol::path(value).is_ok()
        && value.split('/').all(|part| part != "." && part != "..")
}
fn remote_join(root: &str, suffix: &str) -> String {
    if suffix.is_empty() {
        root.to_string()
    } else {
        format!("{}/{suffix}", root.trim_end_matches('/'))
    }
}
fn hash_ok(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
fn hash(raw: &[u8]) -> String {
    format!("{:x}", Sha256::digest(raw))
}
fn terminal_node(state: &str) -> bool {
    matches!(state, "completed" | "skipped" | "failed" | "cancelled")
}
fn intent(phase: &str) -> bool {
    matches!(phase, "publishing" | "mkdirIntent")
}
fn checkpoint_pending(cp: &Checkpoint, progress: &[Progress]) -> bool {
    progress.get(cp.index).is_some_and(|p| {
        if intent(&cp.phase) {
            p.state != "completed"
        } else {
            !terminal_node(&p.state)
        }
    })
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootSpec {
    pub id: String,
    pub local: String,
    pub remote: String,
    pub relative: String,
    pub identity: (u64, u64),
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub state: String,
    pub bytes: u64,
    pub message: String,
    pub residual: Option<String>,
    #[serde(default)]
    pub identity: Option<(u64, u64)>,
}
impl Progress {
    fn valid(&self) -> bool {
        matches!(
            self.state.as_str(),
            "scanned"
                | "pending"
                | "queued"
                | "preparing"
                | "baseline"
                | "verifying"
                | "transferring"
                | "completed"
                | "skipped"
                | "failed"
                | "cancelled"
                | "uncertain"
                | "paused"
                | "interrupted"
                | "completing"
        ) && self.bytes <= SAFE_INTEGER
            && text_ok(&self.message, 8192)
            && self.residual.as_deref().is_none_or(path_ok)
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeSpec {
    pub root: usize,
    pub remote: String,
    pub relative: String,
    pub kind: String,
    pub parent: Option<usize>,
    pub depth: usize,
    pub stamp: Option<crate::sftp_local::Stamp>,
    pub size: Option<u64>,
    pub modified: Option<u32>,
    pub sha256: Option<String>,
    pub initial: Progress,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub upload: bool,
    pub roots: Vec<RootSpec>,
    pub nodes: Vec<NodeSpec>,
}
impl Plan {
    fn mapped_node(&self, node: &NodeSpec) -> bool {
        let Some(root) = self.roots.get(node.root) else {
            return false;
        };
        if !absolute_remote(&root.remote) || !absolute_remote(&node.remote) {
            return false;
        }
        let suffix = if self.upload {
            if !root.relative.is_empty() {
                return false;
            }
            node.relative.as_str()
        } else {
            if !relative_ok(&root.relative)
                || crate::sftp_local::Grant::components(&root.relative).is_err()
            {
                return false;
            }
            if node.relative == root.relative {
                ""
            } else if root.relative.is_empty() {
                node.relative.as_str()
            } else {
                let Some(suffix) = node
                    .relative
                    .strip_prefix(&root.relative)
                    .and_then(|tail| tail.strip_prefix('/'))
                    .filter(|tail| !tail.is_empty())
                else {
                    return false;
                };
                suffix
            }
        };
        if node.remote != remote_join(&root.remote, suffix) {
            return false;
        }
        if let Some(parent) = node.parent {
            let Some(parent) = self.nodes.get(parent) else {
                return false;
            };
            let Some(name) = node
                .relative
                .rsplit('/')
                .next()
                .filter(|name| !name.is_empty())
            else {
                return false;
            };
            if node.remote != remote_join(&parent.remote, name) {
                return false;
            }
        }
        true
    }
    fn valid(&self, sealed: bool) -> bool {
        if self.roots.is_empty() || self.roots.len() > 64 || self.nodes.len() > ITEM_LIMIT {
            return false;
        }
        let mut roots = HashSet::new();
        if !self.roots.iter().all(|r| {
            id_ok(&r.id)
                && roots.insert(r.id.as_str())
                && path_ok(&r.local)
                && crate::sftp_protocol::path(&r.remote).is_ok()
                && text_ok(&r.relative, 32_768)
                && (!self.upload || r.relative.is_empty())
        }) {
            return false;
        }
        let mut paths = HashSet::new();
        self.nodes.iter().enumerate().all(|(index, n)| {
            let diagnostic = matches!(n.initial.state.as_str(), "failed" | "skipped" | "cancelled");
            let strict = !diagnostic || n.sha256.is_some();
            n.root < self.roots.len()
                && crate::sftp_protocol::path(&n.remote).is_ok()
                && text_ok(&n.relative, 32_768)
                && !n.kind.is_empty()
                && text_ok(&n.kind, 64)
                && (!strict
                    || relative_ok(&n.relative) && paths.insert((n.root, n.relative.as_str())))
                && n.depth <= 64
                && n.parent.is_none_or(|p| {
                    p < index
                        && self.nodes[p].root == n.root
                        && self.nodes[p].kind == "directory"
                        && n.depth == self.nodes[p].depth + 1
                        && (!strict
                            || n.relative.rsplit_once('/').map_or("", |v| v.0)
                                == self.nodes[p].relative)
                })
                && (n.parent.is_some() || n.depth == 0)
                && n.size.is_none_or(|v| v <= SAFE_INTEGER)
                && n.sha256.as_deref().is_none_or(hash_ok)
                && n.initial.valid()
                && (self.upload
                    || n.kind != "directory"
                    || n.initial.state != "completed"
                    || n.initial.identity.is_some())
                && (!strict || crate::sftp_local::Grant::components(&n.relative).is_ok())
                && (!strict || self.mapped_node(n))
                && (!sealed
                    || !self.upload
                    || diagnostic
                    || !matches!(n.kind.as_str(), "file" | "directory")
                    || n.stamp.is_some())
                && n.size.is_none_or(|size| n.initial.bytes <= size)
                && (!sealed
                    || n.kind != "file"
                    || matches!(n.initial.state.as_str(), "failed" | "skipped" | "cancelled")
                    || n.size.is_some() && n.sha256.is_some())
        })
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub index: usize,
    pub temporary: Option<String>,
    pub offset: u64,
    pub prefix_sha256: Option<String>,
    pub sha256: Option<String>,
    pub total: Option<u64>,
    pub phase: String,
    #[serde(default)]
    pub seed: Option<crate::sftp_resume::Seed>,
}
impl Checkpoint {
    pub fn seed(&self) -> Option<crate::sftp_resume::Seed> {
        self.seed
            .clone()
            .or_else(|| {
                Some(crate::sftp_resume::Seed {
                    temporary: self.temporary.clone()?,
                    offset: self.offset,
                    prefix_sha256: self.prefix_sha256.clone()?,
                })
            })
            .filter(|s| s.offset > 0)
    }
    fn valid(&self, plan: &Plan) -> bool {
        let Some(node) = plan.nodes.get(self.index) else {
            return false;
        };
        self.temporary.as_deref().is_none_or(path_ok)
            && self.offset <= SAFE_INTEGER
            && self
                .total
                .is_none_or(|n| n <= SAFE_INTEGER && self.offset <= n)
            && self.total == node.size
            && self.sha256 == node.sha256
            && self.prefix_sha256.as_deref().is_none_or(hash_ok)
            && matches!(
                self.phase.as_str(),
                "accepted"
                    | "baseline"
                    | "temporaryIntent"
                    | "copying"
                    | "transferring"
                    | "verifying"
                    | "publishing"
                    | "mkdirIntent"
                    | "terminal"
            )
            && (self.offset == 0
                || self.temporary.is_some()
                    && self.prefix_sha256.is_some()
                    && self.sha256.is_some())
            && self.seed.as_ref().is_none_or(|s| {
                path_ok(&s.temporary)
                    && s.offset > 0
                    && self.total.is_some_and(|n| s.offset <= n)
                    && hash_ok(&s.prefix_sha256)
                    && self.sha256.is_some()
            })
            && (self.phase != "mkdirIntent" || node.kind == "directory")
            && (self.phase != "publishing" || node.kind == "file")
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    pub index: usize,
    pub path: String,
    pub message: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub root_id: String,
    pub parent_id: Option<String>,
    pub job_id: String,
    pub name: String,
    pub direction: String,
    pub target: Target,
    pub state: String,
    pub phase: String,
    pub message: String,
    pub updated_at: u64,
    pub active: bool,
    pub retired: bool,
    pub sealed: bool,
    pub total_items: usize,
    pub completed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub bytes: u64,
    pub total_bytes: Option<u64>,
    pub current_path: Option<String>,
    pub uncertain_path: Option<String>,
    pub residual: Option<String>,
    pub differences: usize,
    pub roots: Vec<RootSpec>,
}
impl Record {
    pub fn terminal(&self) -> bool {
        self.retired
            || matches!(
                self.state.as_str(),
                "completed" | "abandoned" | "superseded"
            )
    }
    pub fn same_target(&self, target: &Target) -> bool {
        self.target.host_id == target.host_id
            && self.target.address == target.address
            && self.target.port == target.port
            && self.target.user == target.user
            && self.target.ssh_alias == target.ssh_alias
            && self.target.config_revision.as_ref().is_none_or(|revision| crate::ssh::checkpoint_revision_matches(revision,target.config_revision.as_deref(),target))
    }
    fn valid(&self) -> bool {
        id_ok(&self.id)
            && id_ok(&self.root_id)
            && self.parent_id.as_deref().is_none_or(id_ok)
            && path_ok(&self.job_id)
            && self.job_id.len() <= 200
            && text_ok(&self.name, 8192)
            && matches!(self.direction.as_str(), "upload" | "download")
            && self.target.port > 0
            && text_ok(&self.target.label, 4096)
            && text_ok(&self.target.address, 4096)
            && text_ok(&self.target.user, 4096)
            && self
                .target
                .host_id
                .as_deref()
                .is_none_or(|s| text_ok(s, 4096))
            && self
                .target
                .ssh_alias
                .as_deref()
                .is_none_or(|s| text_ok(s, 4096))
            && matches!(
                self.state.as_str(),
                "scanning"
                    | "preparing"
                    | "baseline"
                    | "verifying"
                    | "queued"
                    | "transferring"
                    | "paused"
                    | "interrupted"
                    | "failed"
                    | "partial"
                    | "cancelled"
                    | "uncertain"
                    | "completed"
                    | "abandoned"
                    | "superseded"
                    | "blocked"
            )
            && matches!(
                self.phase.as_str(),
                "accepted"
                    | "scanning"
                    | "baseline"
                    | "sealed"
                    | "verifying"
                    | "preflight"
                    | "blocked"
                    | "temporaryIntent"
                    | "copying"
                    | "transferring"
                    | "publishing"
                    | "mkdirIntent"
                    | "terminal"
            )
            && text_ok(&self.message, 8192)
            && self.updated_at <= SAFE_INTEGER
            && self.total_items <= ITEM_LIMIT
            && self
                .completed
                .checked_add(self.skipped)
                .and_then(|n| n.checked_add(self.failed))
                .is_some_and(|n| n <= self.total_items)
            && self.bytes <= SAFE_INTEGER
            && self.total_bytes.is_none_or(|n| n <= SAFE_INTEGER)
            && [&self.current_path, &self.uncertain_path, &self.residual]
                .into_iter()
                .all(|s| s.as_deref().is_none_or(path_ok))
            && self.differences <= DIFFERENCE_LIMIT
            && (1..=64).contains(&self.roots.len())
    }
}
#[derive(Serialize)]
pub struct Page {
    pub records: Vec<Record>,
    pub next: Option<usize>,
    pub issues: Vec<String>,
}
#[derive(Clone)]
pub struct Snapshot {
    pub record: Record,
    pub plan: Plan,
    pub progress: Vec<Progress>,
    pub checkpoint: Option<Checkpoint>,
    pub differences: Vec<Difference>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
struct Blob {
    file: String,
    bytes: u64,
    sha256: String,
}
impl Blob {
    fn valid(&self, prefix: &str, limit: u64) -> bool {
        self.file.starts_with(prefix)
            && self.file.ends_with(".json")
            && self.file.len() < 256
            && self
                .file
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            && self.bytes <= limit
            && hash_ok(&self.sha256)
    }
}
#[derive(Clone, Deserialize, Serialize)]
struct Head {
    version: u32,
    record: Record,
    plan: Blob,
    #[serde(default)]
    pages: BTreeMap<usize, Blob>,
    differences: Option<Blob>,
    resolved_checkpoint: Option<usize>,
    rejected_checkpoint: Option<usize>,
    checkpoint_progress: Option<(usize, u64)>,
    integrity: String,
}
impl Head {
    fn references(&self, blob: &Blob) -> bool {
        self.plan.file == blob.file
            || self.pages.values().any(|value| value.file == blob.file)
            || self
                .differences
                .as_ref()
                .is_some_and(|value| value.file == blob.file)
    }
    fn digest(&self) -> Result<String, String> {
        Ok(hash(
            &serde_json::to_vec(&(
                self.version,
                &self.record,
                &self.plan,
                &self.pages,
                &self.differences,
                self.resolved_checkpoint,
                self.rejected_checkpoint,
                self.checkpoint_progress,
            ))
            .map_err(fail)?,
        ))
    }
}
#[derive(Clone, Deserialize, Serialize)]
struct CheckpointEnvelope {
    version: u32,
    root_id: String,
    plan: String,
    updated_at: u64,
    sha256: String,
    path: String,
    progress_bytes: u64,
    checkpoint: Checkpoint,
}
#[derive(Deserialize, Serialize)]
struct ProgressPage {
    version: u32,
    start: usize,
    progress: Vec<Progress>,
}
pub struct Store {
    root: PathBuf,
    // Plans and ACK pages are immutable. A cached digest is used only while
    // size, creation and modification metadata remain identical. Opening a
    // store starts with an empty cache and verifies every referenced byte.
    checked: Mutex<HashMap<PathBuf, Fingerprint>>,
    #[cfg(test)]
    quota: std::sync::Mutex<Option<u64>>,
    #[cfg(test)]
    fail_phase: std::sync::Mutex<Option<String>>,
    #[cfg(test)]
    page_pause: Mutex<Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>>,
    #[cfg(test)]
    create_pause: Mutex<Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>>,
    #[cfg(test)]
    read_pause: Mutex<Option<(Arc<std::sync::Barrier>, Arc<std::sync::Barrier>)>>,
    #[cfg(test)]
    writer_blocked: Mutex<Option<Arc<std::sync::Barrier>>>,
}
pub struct Session {
    pub record: Record,
    pub plan: Plan,
    pub progress: Vec<Progress>,
    pub checkpoint: Option<Checkpoint>,
    pub differences: Vec<Difference>,
    store: Arc<Store>,
    head: Head,
    _claim: File,
    // A failed disk write poisons this owner, even if an in-memory caller retries.
    poisoned: bool,
    cancellation: Option<Cancellation>,
}
struct Inventory {
    heads: Vec<Head>,
    bytes: u64,
    issues: Vec<String>,
}
#[derive(PartialEq, Eq)]
struct Fingerprint {
    bytes: u64,
    modified: Option<SystemTime>,
    created: Option<SystemTime>,
}

// Only a NotFound from an exact immutable reference can be explained by a
// committed replacement. Invalid bytes and all other I/O remain real faults.
struct SnapshotLoadError {
    message: String,
    missing: Option<Blob>,
}
impl From<String> for SnapshotLoadError {
    fn from(message: String) -> Self {
        Self {
            message,
            missing: None,
        }
    }
}
impl SnapshotLoadError {
    fn io(error: std::io::Error, blob: &Blob) -> Self {
        Self {
            missing: (error.kind() == std::io::ErrorKind::NotFound).then(|| blob.clone()),
            message: fail(error),
        }
    }
}

impl Store {
    pub fn open(root: PathBuf) -> Result<Arc<Self>, String> {
        if !root.is_absolute() {
            return Err(fail("目录必须为绝对路径"));
        }
        fs::create_dir_all(root.join("claims")).map_err(fail)?;
        // tempfile's Windows atomic replacement receives its destination as-is.
        // Keep the verbatim path returned by canonicalize so a valid deep app
        // data directory does not hit the legacy Win32 MAX_PATH boundary.
        let root = fs::canonicalize(root).map_err(fail)?;
        Ok(Arc::new(Self {
            root,
            checked: Mutex::new(HashMap::new()),
            #[cfg(test)]
            quota: std::sync::Mutex::new(None),
            #[cfg(test)]
            fail_phase: std::sync::Mutex::new(None),
            #[cfg(test)]
            page_pause: Mutex::new(None),
            #[cfg(test)]
            create_pause: Mutex::new(None),
            #[cfg(test)]
            read_pause: Mutex::new(None),
            #[cfg(test)]
            writer_blocked: Mutex::new(None),
        }))
    }
    fn lock(&self) -> Result<File, String> {
        self.lock_with_busy(&fail("目录恢复资料正在更新或被占用，请稍后重试"))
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
    fn directory(&self, root_id: &str) -> PathBuf {
        self.root.join(format!("{root_id}.tree"))
    }
    fn writer_lock(
        &self,
        cancellation: Option<&Cancellation>,
        ignore_explicit_cancel: bool,
    ) -> Result<File, String> {
        if let Some(policy) = cancellation {
            policy.check(ignore_explicit_cancel)?;
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join(".lock"))
            .map_err(fail)?;
        let mut attempts = 0;
        #[cfg(test)]
        let mut notified = false;
        loop {
            if let Some(policy) = cancellation {
                policy.check(ignore_explicit_cancel)?;
            }
            match file.try_lock() {
                Ok(()) => {
                    if let Some(policy) = cancellation {
                        policy.check(ignore_explicit_cancel)?;
                    }
                    return Ok(file);
                }
                Err(std::fs::TryLockError::WouldBlock) => {
                    #[cfg(test)]
                    if !notified {
                        notified = true;
                        let barrier = self.writer_blocked.lock().unwrap().clone();
                        if let Some(barrier) = barrier {
                            barrier.wait();
                        }
                    }
                    if cancellation.is_none() {
                        attempts += 1;
                        if attempts >= 100 {
                            return Err(format!(
                                "{WRITER_BUSY}：目录恢复资料正在更新或被占用，请稍后重试"
                            ));
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(error) => return Err(fail(error)),
            }
        }
    }
    fn claim_file(&self, root_id: &str) -> Result<File, String> {
        self.try_claim_file(root_id)?
            .ok_or_else(|| fail("此目录批次有活动任务或已被认领"))
    }
    fn try_claim_file(&self, root_id: &str) -> Result<Option<File>, String> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join("claims").join(format!("{root_id}.lock")))
            .map_err(fail)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(file)),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(error) => Err(fail(error)),
        }
    }
    fn active(&self, root_id: &str) -> Result<bool, String> {
        let file = match OpenOptions::new()
            .read(true)
            .write(true)
            .open(self.root.join("claims").join(format!("{root_id}.lock")))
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
    fn read_json<T: DeserializeOwned>(&self, path: &Path, limit: u64) -> Result<T, String> {
        let meta = fs::symlink_metadata(path).map_err(fail)?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > limit {
            return Err(fail(format!(
                "资料类型或大小无效，保留原文：{}",
                path.display()
            )));
        }
        let mut raw = Vec::new();
        File::open(path)
            .map_err(fail)?
            .take(limit + 1)
            .read_to_end(&mut raw)
            .map_err(fail)?;
        if raw.len() as u64 > limit {
            return Err(fail("资料大小超限，保留原文"));
        }
        serde_json::from_slice(&raw).map_err(|_| {
            fail(format!(
                "资料损坏或版本不支持，保留原文：{}",
                path.display()
            ))
        })
    }
    fn read_snapshot_blob<T: DeserializeOwned>(
        &self,
        dir: &Path,
        blob: &Blob,
        limit: u64,
    ) -> Result<T, SnapshotLoadError> {
        let path = dir.join(&blob.file);
        let meta =
            fs::symlink_metadata(&path).map_err(|error| SnapshotLoadError::io(error, blob))?;
        if !meta.is_file()
            || meta.file_type().is_symlink()
            || meta.len() != blob.bytes
            || meta.len() > limit
        {
            return Err(fail("资料文件大小或类型变化，已保留原文").into());
        }
        let mut raw = Vec::new();
        File::open(&path)
            .map_err(|error| SnapshotLoadError::io(error, blob))?
            .take(limit + 1)
            .read_to_end(&mut raw)
            .map_err(fail)?;
        if raw.len() as u64 != blob.bytes || hash(&raw) != blob.sha256 {
            return Err(fail("资料摘要不匹配，已保留原文").into());
        }
        self.checked
            .lock()
            .map_err(|_| fail("摘要缓存不可用"))?
            .insert(
                path,
                Fingerprint {
                    bytes: meta.len(),
                    modified: meta.modified().ok(),
                    created: meta.created().ok(),
                },
            );
        serde_json::from_slice(&raw).map_err(|_| fail("资料损坏，已保留原文").into())
    }
    fn verify_blob(&self, dir: &Path, blob: &Blob) -> Result<(), String> {
        let path = dir.join(&blob.file);
        let meta = fs::symlink_metadata(&path).map_err(fail)?;
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() != blob.bytes {
            return Err(fail("已提交资料文件的类型或大小变化，保留原文"));
        }
        let fingerprint = Fingerprint {
            bytes: meta.len(),
            modified: meta.modified().ok(),
            created: meta.created().ok(),
        };
        if self
            .checked
            .lock()
            .map_err(|_| fail("摘要缓存不可用"))?
            .get(&path)
            == Some(&fingerprint)
        {
            return Ok(());
        }
        let mut digest = Sha256::new();
        let mut file = File::open(&path).map_err(fail)?;
        let mut buffer = [0u8; 64 * 1024];
        let mut length = 0u64;
        loop {
            let n = file.read(&mut buffer).map_err(fail)?;
            if n == 0 {
                break;
            }
            length += n as u64;
            if length > blob.bytes {
                return Err(fail("资料在校验期间变大，保留原文"));
            }
            digest.update(&buffer[..n]);
        }
        if length != blob.bytes || format!("{:x}", digest.finalize()) != blob.sha256 {
            return Err(fail("已提交资料摘要不匹配，保留原文"));
        }
        self.checked
            .lock()
            .map_err(|_| fail("摘要缓存不可用"))?
            .insert(path, fingerprint);
        Ok(())
    }
    fn read_head(&self, root_id: &str) -> Result<Head, String> {
        let head: Head = self.read_json(&self.directory(root_id).join("head.json"), HEAD_BYTES)?;
        if head.version != VERSION
            || !head.record.valid()
            || head.record.root_id != root_id
            || head.integrity != head.digest()?
            || !head.plan.valid("plan-", PLAN_BYTES)
            || head.pages.len() > ITEM_LIMIT.div_ceil(PAGE_ITEMS)
            || head.pages.iter().any(|(page, blob)| {
                *page >= head.record.total_items.div_ceil(PAGE_ITEMS)
                    || !blob.valid("progress-", PAGE_BYTES)
            })
            || head
                .resolved_checkpoint
                .is_some_and(|i| i >= head.record.total_items)
            || head
                .rejected_checkpoint
                .is_some_and(|i| i >= head.record.total_items)
            || head
                .checkpoint_progress
                .is_some_and(|(i, n)| i >= head.record.total_items || n > SAFE_INTEGER)
            || head
                .differences
                .as_ref()
                .is_some_and(|b| !b.valid("differences-", DIFFERENCE_BYTES))
        {
            return Err(fail("目录恢复资料字段或版本无效，已保留原文"));
        }
        Ok(head)
    }
    fn checkpoint_for(&self, head: &Head) -> Result<Option<CheckpointEnvelope>, String> {
        let path = self.directory(&head.record.root_id).join("checkpoint.json");
        if !path.try_exists().map_err(fail)? {
            return Ok(None);
        }
        let cp: CheckpointEnvelope = self.read_json(&path, CHECKPOINT_BYTES)?;
        if cp.version != VERSION
            || cp.root_id != head.record.root_id
            || cp.plan != head.plan.file
            || cp.updated_at > SAFE_INTEGER
            || !path_ok(&cp.path)
            || cp.progress_bytes > SAFE_INTEGER
            || cp.checkpoint.total.is_some_and(|n| cp.progress_bytes > n)
            || cp.sha256
                != hash(
                    &serde_json::to_vec(&(&cp.checkpoint, &cp.path, cp.progress_bytes))
                        .map_err(fail)?,
                )
        {
            return Err(fail("活动检查点版本或清单不匹配，已保留原文"));
        }
        Ok(Some(cp))
    }
    fn scan(&self) -> Inventory {
        let mut inventory = Inventory {
            heads: Vec::new(),
            bytes: 0,
            issues: Vec::new(),
        };
        let entries = match fs::read_dir(&self.root) {
            Ok(v) => v,
            Err(e) => {
                inventory.issues.push(fail(e));
                return inventory;
            }
        };
        for (index, entry) in entries.enumerate() {
            let result = (|| -> Result<(), String> {
                if index > BATCH_LIMIT + 16 {
                    return Err(fail("目录恢复条目超限，保留原文"));
                }
                let entry = entry.map_err(fail)?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if name == ".lock" || name == "claims" {
                    return Ok(());
                }
                let staging = name
                    .strip_prefix(".staging-")
                    .filter(|id| id_ok(id))
                    .is_some();
                let Some(id) = name
                    .strip_suffix(".tree")
                    .filter(|id| id_ok(id))
                    .or_else(|| staging.then_some(""))
                else {
                    return Err(fail(format!("未知恢复资料条目，保留原文：{name}")));
                };
                let meta = fs::symlink_metadata(entry.path()).map_err(fail)?;
                if !meta.is_dir() || meta.file_type().is_symlink() {
                    return Err(fail("恢复批次目录不是实际目录，保留原文"));
                }
                let head = if staging {
                    None
                } else {
                    Some(self.read_head(id)?)
                };
                let mut seen = HashSet::new();
                for (file_index, file) in fs::read_dir(entry.path()).map_err(fail)?.enumerate() {
                    if file_index >= BATCH_FILES {
                        return Err(fail("单批次资料条目超限"));
                    }
                    let file = file.map_err(fail)?;
                    let name = file.file_name().to_string_lossy().into_owned();
                    let meta = fs::symlink_metadata(file.path()).map_err(fail)?;
                    if !meta.is_file() || meta.file_type().is_symlink() {
                        return Err(fail("恢复资料包含非法条目，已保留原文"));
                    }
                    let limit = if name.starts_with("plan-") || name.starts_with(".snapshot-") {
                        PLAN_BYTES
                    } else if name.starts_with("progress-") {
                        PAGE_BYTES
                    } else if name.starts_with("differences-") {
                        DIFFERENCE_BYTES
                    } else if name == "head.json" {
                        HEAD_BYTES
                    } else if name == "checkpoint.json" {
                        CHECKPOINT_BYTES
                    } else {
                        return Err(fail("批次包含未知资料文件，保留原文"));
                    };
                    if meta.len() > limit {
                        return Err(fail("批次资料文件超限，保留原文"));
                    }
                    inventory.bytes = inventory.bytes.saturating_add(meta.len());
                    if inventory.bytes > self.budget() {
                        return Err(fail("目录恢复总量超限，保留原文"));
                    }
                    seen.insert(name);
                }
                // Neither an interrupted atomic temporary nor an unpublished
                // initial staging directory can grant recovery authority.
                // Preserve and charge them without invalidating an older ACK.
                let Some(head) = head else {
                    return Ok(());
                };
                if !seen.contains(&head.plan.file)
                    || head.pages.values().any(|b| !seen.contains(&b.file))
                    || head
                        .differences
                        .as_ref()
                        .is_some_and(|b| !seen.contains(&b.file))
                {
                    return Err(fail("目录恢复资料缺少已提交文件，保留原文"));
                }
                if let Some(cp) = self.checkpoint_for(&head)? {
                    if cp.checkpoint.index >= head.record.total_items {
                        return Err(fail("活动检查点索引超出封存清单，保留原文"));
                    }
                }
                inventory.heads.push(head);
                Ok(())
            })();
            if let Err(error) = result {
                if inventory.issues.len() < 16 {
                    inventory.issues.push(error);
                }
            }
            if index > BATCH_LIMIT + 16 {
                break;
            }
        }
        if inventory.heads.len() > BATCH_LIMIT {
            inventory.issues.push(fail("目录恢复批次数超限"));
        }
        inventory
    }
    fn budget(&self) -> u64 {
        #[cfg(test)]
        if let Some(n) = *self.quota.lock().unwrap() {
            return n;
        }
        TOTAL_BYTES
    }
    fn capacity(
        &self,
        inventory: &Inventory,
        extra: u64,
        new_batch: bool,
        ending: bool,
    ) -> Result<(), String> {
        if !inventory.issues.is_empty() {
            return Err(inventory.issues.join("；"));
        }
        let active = inventory
            .heads
            .iter()
            .filter(|h| !h.record.terminal())
            .count();
        let reserved = active
            .saturating_add(usize::from(new_batch))
            .saturating_sub(usize::from(ending));
        if inventory.heads.len() + usize::from(new_batch) > BATCH_LIMIT
            || inventory
                .bytes
                .saturating_add(extra)
                .saturating_add(reserved as u64 * RESULT_RESERVE)
                > self.budget()
        {
            return Err(fail("目录恢复资料容量不足；保留现有资料并停止新的文件修改"));
        }
        Ok(())
    }
    fn atomic(&self, dir: &Path, name: &str, raw: &[u8], phase: &str) -> Result<(), String> {
        #[cfg(test)]
        if self.fail_phase.lock().unwrap().as_deref() == Some(phase) {
            return Err(fail(format!("injected {phase}")));
        }
        #[cfg(not(test))]
        let _ = phase;
        let mut temp = tempfile::Builder::new()
            .prefix(".snapshot-")
            .tempfile_in(dir)
            .map_err(fail)?;
        temp.write_all(raw).map_err(fail)?;
        temp.as_file().sync_all().map_err(fail)?;
        temp.persist(dir.join(name)).map_err(fail)?;
        Ok(())
    }
    fn blob<T: Serialize>(
        &self,
        dir: &Path,
        prefix: &str,
        value: &T,
        limit: u64,
    ) -> Result<Blob, String> {
        let raw = serde_json::to_vec(value).map_err(fail)?;
        if raw.len() as u64 > limit {
            return Err(fail("目录恢复资料单文件超限"));
        }
        let file = format!("{prefix}-{}.json", crate::sftp_files::unique());
        self.atomic(dir, &file, &raw, prefix)?;
        let meta = fs::metadata(dir.join(&file)).map_err(fail)?;
        self.checked
            .lock()
            .map_err(|_| fail("摘要缓存不可用"))?
            .insert(
                dir.join(&file),
                Fingerprint {
                    bytes: meta.len(),
                    modified: meta.modified().ok(),
                    created: meta.created().ok(),
                },
            );
        Ok(Blob {
            file,
            bytes: raw.len() as u64,
            sha256: hash(&raw),
        })
    }
    fn discard(&self, path: PathBuf) {
        if let Ok(mut cache) = self.checked.lock() {
            cache.remove(&path);
        }
        let _ = fs::remove_file(path);
    }
    fn load(&self, head: Head, owned_claim: bool) -> Result<Snapshot, String> {
        self.load_with_checkpoint(head, owned_claim, |head| self.checkpoint_for(head))
            .map_err(|error| error.message)
    }
    fn load_fixed(
        &self,
        head: Head,
        owned_claim: bool,
        checkpoint: Option<CheckpointEnvelope>,
    ) -> Result<Snapshot, SnapshotLoadError> {
        self.load_with_checkpoint(head, owned_claim, |_| Ok(checkpoint))
    }
    fn load_with_checkpoint(
        &self,
        head: Head,
        owned_claim: bool,
        checkpoint: impl FnOnce(&Head) -> Result<Option<CheckpointEnvelope>, String>,
    ) -> Result<Snapshot, SnapshotLoadError> {
        let dir = self.directory(&head.record.root_id);
        let plan: Plan = self.read_snapshot_blob(&dir, &head.plan, PLAN_BYTES)?;
        if !plan.valid(head.record.sealed)
            || plan.nodes.len() != head.record.total_items
            || plan.upload != (head.record.direction == "upload")
            || serde_json::to_vec(&plan.roots).map_err(fail)?
                != serde_json::to_vec(&head.record.roots).map_err(fail)?
        {
            return Err(fail("封存计划与批次摘要不匹配，已保留原文").into());
        }
        let mut progress: Vec<Progress> = plan.nodes.iter().map(|n| n.initial.clone()).collect();
        let mut progress_bytes = 0u64;
        for (page, blob) in &head.pages {
            progress_bytes += blob.bytes;
            if progress_bytes > PROGRESS_BYTES {
                return Err(fail("目录进度总量超限").into());
            }
            let data: ProgressPage = self.read_snapshot_blob(&dir, blob, PAGE_BYTES)?;
            let start = page * PAGE_ITEMS;
            let end = (start + PAGE_ITEMS).min(progress.len());
            if data.version != VERSION
                || data.start != start
                || data.progress.len() != end - start
                || data.progress.iter().enumerate().any(|(i, p)| {
                    !p.valid()
                        || plan.nodes[start + i].size.is_some_and(|n| p.bytes > n)
                        || !plan.upload
                            && plan.nodes[start + i].kind == "directory"
                            && p.state == "completed"
                            && p.identity.is_none()
                })
            {
                return Err(fail("目录进度页损坏或版本不支持，已保留原文").into());
            }
            progress[start..end].clone_from_slice(&data.progress);
        }
        let differences: Vec<Difference> = match &head.differences {
            Some(blob) => self.read_snapshot_blob(&dir, blob, DIFFERENCE_BYTES)?,
            None => Vec::new(),
        };
        if !differences_valid(&differences, plan.nodes.len())
            || differences.len() != head.record.differences
        {
            return Err(fail("目录差异资料无效，已保留原文").into());
        }
        let mut cp = checkpoint(&head)?;
        if cp
            .as_ref()
            .is_some_and(|cp| !head.record.sealed || !cp.checkpoint.valid(&plan))
        {
            return Err(fail("活动检查点不属于封存计划，已保留原文").into());
        }
        if let Some(index) = head.rejected_checkpoint {
            if plan.nodes[index].kind != "directory" || progress[index].state != "failed" {
                return Err(fail("明确目录拒绝ACK与项目结果不匹配，已保留原文").into());
            }
            if cp.as_ref().is_some_and(|cp| cp.checkpoint.index == index) {
                if head.resolved_checkpoint != Some(index)
                    || cp.as_ref().unwrap().checkpoint.phase != "mkdirIntent"
                {
                    return Err(fail("明确目录拒绝ACK与活动意图不匹配，已保留原文").into());
                }
                cp = None;
            }
        }
        let mut record = head.record;
        let mut expected = record.clone();
        summarize(&mut expected, &plan, &progress)?;
        if record.completed != expected.completed
            || record.skipped != expected.skipped
            || record.failed != expected.failed
            || record.bytes != expected.bytes
            || record.total_bytes != expected.total_bytes
        {
            return Err(fail("目录进度统计与ACK不匹配，已保留原文").into());
        }
        record.active = !owned_claim && !record.terminal() && self.active(&record.root_id)?;
        let checkpoint = cp.map(|cp| {
            record.updated_at = record.updated_at.max(cp.updated_at);
            cp.checkpoint
        });
        effective(&mut record, &plan, &progress, checkpoint.as_ref());
        Ok(Snapshot {
            record,
            plan,
            progress,
            checkpoint,
            differences,
        })
    }
    fn validate_for_create(
        &self,
        root_id: &str,
        cancellation: Option<&Cancellation>,
    ) -> Result<(), String> {
        let (mut head, pin) = {
            let _lock = self.writer_lock(cancellation, false)?;
            let head = self.read_head(root_id)?;
            let pin = if self.active(root_id)? {
                None
            } else {
                // Another list/detail reader can acquire the root lease
                // without the global lock. Only WouldBlock proves that race.
                self.try_claim_file(root_id)?
            };
            (head, pin)
        };
        #[cfg(test)]
        {
            let pause = self.create_pause.lock().unwrap().clone();
            if let Some((entered, release)) = pause {
                entered.wait();
                release.wait();
            }
        }
        let dir = self.directory(root_id);
        if pin.is_some() {
            // The root lease, rather than the global lock, pins these exact
            // dynamic page references throughout expensive validation.
            self.verify_blob(&dir, &head.plan)?;
            for blob in head.pages.values().chain(head.differences.iter()) {
                self.verify_blob(&dir, blob)?;
            }
            return Ok(());
        }
        // Only the exclusive live owner validates/replaces its dynamic ACK
        // pages. Never traverse those unpinned references from another task.
        // Its plan is immutable after sealing; the sole roots-only -> sealed
        // replacement is handled by bounded authoritative-head re-reads.
        for _ in 0..3 {
            let validated = self.verify_blob(&dir, &head.plan);
            let current = {
                let _lock = self.writer_lock(cancellation, false)?;
                self.read_head(root_id)?
            };
            if current.plan == head.plan {
                return validated;
            }
            head = current;
        }
        Err("活动目录批次正在封存计划，请稍后重试创建新批次".into())
    }
    #[cfg(test)]
    pub fn create(
        self: &Arc<Self>,
        context: &Context,
        name: String,
        plan: Plan,
    ) -> Result<Session, String> {
        self.create_controlled(context, name, plan, None)
    }
    pub fn create_controlled(
        self: &Arc<Self>,
        context: &Context,
        name: String,
        plan: Plan,
        cancellation: Option<Cancellation>,
    ) -> Result<Session, String> {
        if !plan.nodes.is_empty() || !plan.valid(false) {
            return Err(fail("新批次必须先保存仅含根映射的未封存计划"));
        }
        // Do expensive immutable validation before taking the shared writer
        // lock. A browser or a new batch must not stall a live checkpoint.
        let before = {
            let _lock = self.writer_lock(cancellation.as_ref(), false)?;
            self.scan()
        };
        if !before.issues.is_empty() {
            return Err(before.issues.join("；"));
        }
        for head in &before.heads {
            self.validate_for_create(&head.record.root_id, cancellation.as_ref())?;
        }
        let _lock = self.writer_lock(cancellation.as_ref(), false)?;
        let inventory = self.scan();
        let raw = serde_json::to_vec(&plan).map_err(fail)?;
        self.capacity(&inventory, raw.len() as u64 + HEAD_BYTES, true, false)?;
        let id = crate::sftp_files::unique();
        let record = Record {
            id: id.clone(),
            root_id: id.clone(),
            parent_id: None,
            job_id: context.job_id.clone(),
            name,
            direction: if plan.upload { "upload" } else { "download" }.into(),
            target: context.target.clone(),
            state: "scanning".into(),
            phase: "accepted".into(),
            message: String::new(),
            updated_at: now(),
            active: true,
            retired: false,
            sealed: false,
            total_items: 0,
            completed: 0,
            skipped: 0,
            failed: 0,
            bytes: 0,
            total_bytes: Some(0),
            current_path: None,
            uncertain_path: None,
            residual: None,
            differences: 0,
            roots: plan.roots.clone(),
        };
        if !record.valid() {
            return Err(fail("新目录批次摘要无效"));
        }
        let dir = self.root.join(format!(".staging-{id}"));
        fs::create_dir(&dir).map_err(fail)?;
        let claim = self.claim_file(&id)?;
        let blob = self.blob(&dir, "plan", &plan, PLAN_BYTES)?;
        let mut head = Head {
            version: VERSION,
            record: record.clone(),
            plan: blob,
            pages: BTreeMap::new(),
            differences: None,
            resolved_checkpoint: None,
            rejected_checkpoint: None,
            checkpoint_progress: None,
            integrity: String::new(),
        };
        head.integrity = head.digest()?;
        self.atomic(
            &dir,
            "head.json",
            &serde_json::to_vec(&head).map_err(fail)?,
            "head",
        )?;
        fs::rename(&dir, self.directory(&id)).map_err(fail)?;
        Ok(Session {
            record,
            plan,
            progress: Vec::new(),
            checkpoint: None,
            differences: Vec::new(),
            store: self.clone(),
            head,
            _claim: claim,
            poisoned: false,
            cancellation,
        })
    }
    pub fn read(&self, id: &str) -> Result<Snapshot, String> {
        if !id_ok(id) {
            return Err(fail("目录恢复标识无效"));
        }
        let (head, checkpoint, claim) = {
            let _lock = self.read_lock()?;
            let inventory = self.scan();
            if !inventory.issues.is_empty() {
                return Err(inventory.issues.join("；"));
            }
            let head = inventory
                .heads
                .into_iter()
                .find(|h| h.record.id == id)
                .ok_or(READ_RECORD_CHANGED)?;
            let claim = if self.active(&head.record.root_id)? {
                None
            } else {
                self.try_claim_file(&head.record.root_id)?
            };
            let checkpoint = self.checkpoint_for(&head)?;
            (head, checkpoint, claim)
        };
        if claim.is_some() {
            #[cfg(test)]
            self.pause_read_snapshot();
            return self
                .load_fixed(head, true, checkpoint)
                .map_err(|error| error.message);
        }
        // A live owner may remove an old immutable reference after its new head
        // commits. Only that exact, proven NotFound race permits another read.
        let mut head = head;
        let mut checkpoint = checkpoint;
        for _ in 0..3 {
            #[cfg(test)]
            self.pause_read_snapshot();
            match self.load_fixed(head.clone(), false, checkpoint) {
                Ok(snapshot) => return Ok(snapshot),
                Err(error) => {
                    let Some(missing) = error.missing else {
                        return Err(error.message);
                    };
                    let (current, current_checkpoint) = self.fixed_read_head(&head)?;
                    // An unrelated message/counter/head update cannot explain
                    // the missing file. Retain the original filesystem fault.
                    if current.references(&missing) {
                        return Err(error.message);
                    }
                    head = current;
                    checkpoint = current_checkpoint;
                }
            }
        }
        Err(READ_SNAPSHOT_UPDATING.into())
    }
    #[cfg(test)]
    fn pause_read_snapshot(&self) {
        let pause = self.read_pause.lock().unwrap().take();
        if let Some((entered, release)) = pause {
            entered.wait();
            release.wait();
        }
    }
    pub fn claim(self: &Arc<Self>, id: &str, allow_uncertain: bool) -> Result<Session, String> {
        if !id_ok(id) {
            return Err(fail("目录恢复标识无效"));
        }
        let (head, claim) = {
            let _lock = self.lock()?;
            let inventory = self.scan();
            if !inventory.issues.is_empty() {
                return Err(inventory.issues.join("；"));
            }
            let head = inventory
                .heads
                .into_iter()
                .find(|h| h.record.id == id)
                .ok_or("目录恢复资料已变化，请刷新")?;
            if self.active(&head.record.root_id)? || head.record.terminal() {
                return Err("此目录批次正在执行或已结束；不能续传或重放".into());
            }
            let claim = self.claim_file(&head.record.root_id)?;
            (head, claim)
        };
        let snapshot = self.load(head.clone(), true)?;
        if snapshot.record.terminal() || snapshot.record.state == "uncertain" && !allow_uncertain {
            return Err("此目录批次正在执行、已结束或结果待核实；不能续传或重放".into());
        }
        Ok(Session {
            record: snapshot.record,
            plan: snapshot.plan,
            progress: snapshot.progress,
            checkpoint: snapshot.checkpoint,
            differences: snapshot.differences,
            store: self.clone(),
            head,
            _claim: claim,
            poisoned: false,
            cancellation: None,
        })
    }
    fn fixed_read_head(
        &self,
        expected: &Head,
    ) -> Result<(Head, Option<CheckpointEnvelope>), String> {
        let _lock = self.read_lock()?;
        let head = self.read_head(&expected.record.root_id)?;
        if head.record.id != expected.record.id {
            return Err(READ_RECORD_CHANGED.into());
        }
        let checkpoint = self.checkpoint_for(&head)?;
        if checkpoint
            .as_ref()
            .is_some_and(|cp| cp.checkpoint.index >= head.record.total_items)
        {
            return Err(fail("活动检查点索引超出封存清单，保留原文"));
        }
        Ok((head, checkpoint))
    }
    fn active_read_record(&self, expected: &Head) -> Result<Record, String> {
        let (current, checkpoint) = self.fixed_read_head(expected)?;
        let mut record = current.record.clone();
        record.active = !record.terminal();
        if let Some(cp) = checkpoint {
            if current.resolved_checkpoint != Some(cp.checkpoint.index) {
                let acknowledged = current
                    .checkpoint_progress
                    .filter(|(i, _)| *i == cp.checkpoint.index)
                    .map_or(cp.progress_bytes, |(_, bytes)| bytes);
                display_checkpoint(&mut record, &cp.checkpoint, acknowledged, cp.path);
                record.updated_at = record.updated_at.max(cp.updated_at);
            }
        }
        Ok(record)
    }
    pub fn page(&self, cursor: usize) -> Result<Page, String> {
        let inventory = {
            let _lock = self.read_lock()?;
            self.scan()
        };
        let mut issues: Vec<_> = inventory.issues.into_iter().map(read_message).collect();
        let mut heads = inventory.heads;
        heads.sort_by_key(|h| (std::cmp::Reverse(h.record.updated_at), h.record.id.clone()));
        if cursor > heads.len() {
            return Err(READ_RECORD_CHANGED.into());
        }
        let mut page = Vec::new();
        let mut bytes = 0;
        let mut visited = 0;
        for head in heads.iter().skip(cursor).take(32) {
            let size = serde_json::to_vec(&head.record).map_err(fail)?.len();
            if !page.is_empty() && bytes + size > 240 * 1024 {
                break;
            }
            visited += 1;
            bytes += size;
            if self.active(&head.record.root_id)? {
                page.push(self.active_read_record(head)?);
            } else {
                // A root lease pins the dynamic references while expensive
                // validation runs outside the global lock. Only WouldBlock
                // means another task/reader owns it; other failures stay faults.
                match self.try_claim_file(&head.record.root_id)? {
                    Some(_claim) => {
                        let (current, checkpoint) = self.fixed_read_head(head)?;
                        #[cfg(test)]
                        {
                            let pause = self.page_pause.lock().unwrap().clone();
                            if let Some((entered, release)) = pause {
                                entered.wait();
                                release.wait();
                            }
                        }
                        match self.load_fixed(current, true, checkpoint) {
                            Ok(snapshot) => page.push(snapshot.record),
                            Err(error) => {
                                if issues.len() < 16 {
                                    issues.push(read_message(error.message));
                                }
                            }
                        }
                    }
                    None => page.push(self.active_read_record(head)?),
                }
            }
        }
        let next = (cursor + visited < heads.len()).then_some(cursor + visited);
        Ok(Page {
            records: page,
            next,
            issues,
        })
    }
}

fn differences_valid(values: &[Difference], nodes: usize) -> bool {
    values.len() <= DIFFERENCE_LIMIT
        && values.iter().all(|d| {
            // An empty, unsealed plan can report a root-level verification failure.
            (d.index < nodes || nodes == 0 && d.index == 0)
                && path_ok(&d.path)
                && text_ok(&d.message, 8192)
        })
}
fn summarize(record: &mut Record, plan: &Plan, progress: &[Progress]) -> Result<(), String> {
    record.total_items = plan.nodes.len();
    record.completed = progress.iter().filter(|p| p.state == "completed").count();
    record.skipped = progress.iter().filter(|p| p.state == "skipped").count();
    record.failed = progress.iter().filter(|p| p.state == "failed").count();
    record.residual = progress.iter().rev().find_map(|p| p.residual.clone());
    record.bytes = progress
        .iter()
        .try_fold(0u64, |n, p| n.checked_add(p.bytes))
        .filter(|n| *n <= SAFE_INTEGER)
        .ok_or_else(|| fail("目录确认字节总数超限"))?;
    record.total_bytes = plan
        .nodes
        .iter()
        .filter(|n| n.kind == "file" && !matches!(n.initial.state.as_str(), "skipped" | "failed"))
        .try_fold(0u64, |n, node| n.checked_add(node.size?))
        .filter(|n| *n <= SAFE_INTEGER);
    Ok(())
}
fn effective(record: &mut Record, plan: &Plan, progress: &[Progress], cp: Option<&Checkpoint>) {
    let pending = cp.filter(|cp| checkpoint_pending(cp, progress));
    if let Some(cp) = pending {
        display_checkpoint(
            record,
            cp,
            progress[cp.index].bytes,
            target_path(plan, cp.index),
        );
        if !record.active && intent(&cp.phase) {
            record.state = "uncertain".into();
            record.phase = cp.phase.clone();
            record.uncertain_path = record
                .uncertain_path
                .clone()
                .or_else(|| record.current_path.clone());
            record.message = "操作意图已保存，但没有可靠完成确认；原链禁止恢复或重放".into();
        }
    }
    if !record.active
        && !record.terminal()
        && !matches!(record.state.as_str(), "uncertain" | "blocked")
    {
        if intent(&record.phase) {
            // A completed node ACK supersedes only that node's saved intent.
            if pending.is_some() || cp.is_none() {
                record.state = "uncertain".into();
                record.uncertain_path = record
                    .uncertain_path
                    .clone()
                    .or_else(|| record.current_path.clone());
            } else {
                record.state = "interrupted".into();
            }
        } else {
            record.state = "interrupted".into();
        }
    }
}

fn target_path(plan: &Plan, index: usize) -> String {
    let node = &plan.nodes[index];
    if plan.upload {
        node.remote.clone()
    } else {
        Path::new(&plan.roots[node.root].local)
            .join(&node.relative)
            .display()
            .to_string()
    }
}
fn display_checkpoint(record: &mut Record, cp: &Checkpoint, acknowledged: u64, path: String) {
    if !matches!(record.phase.as_str(), "preflight" | "blocked") {
        record.phase = cp.phase.clone();
    }
    record.current_path = Some(path);
    let confirmed = cp
        .offset
        .max(cp.seed.as_ref().map_or(0, |s| s.offset))
        .max(acknowledged);
    record.bytes = record
        .bytes
        .saturating_sub(acknowledged)
        .saturating_add(confirmed)
        .min(SAFE_INTEGER);
    record.residual = cp
        .temporary
        .clone()
        .or_else(|| cp.seed.as_ref().map(|s| s.temporary.clone()))
        .or_else(|| record.residual.clone());
}

impl Session {
    pub fn set_cancellation(&mut self, cancellation: Cancellation) {
        self.cancellation = Some(cancellation);
    }
    #[cfg(test)]
    pub(crate) fn inject_failure(&self, phase: &str) {
        *self.store.fail_phase.lock().unwrap() = Some(phase.into());
    }
    fn ensure(&self) -> Result<(), String> {
        if self.poisoned {
            return Err(fail("本次记录写入失败；必须停止当前批次"));
        }
        Ok(())
    }
    fn authoritative(&self, inventory: &Inventory) -> Result<Head, String> {
        self.ensure()?;
        if !inventory.issues.is_empty() {
            return Err(inventory.issues.join("；"));
        }
        let current = inventory
            .heads
            .iter()
            .find(|h| h.record.root_id == self.record.root_id)
            .ok_or_else(|| fail("原目录恢复资格已不存在"))?;
        if current.record.id != self.record.id
            || current.plan.file != self.head.plan.file
            || current.record.retired
            || current.record.terminal()
        {
            return Err(fail("目录恢复资格已结束或由新尝试承接，拒绝旧写入者"));
        }
        if current.record.state == "uncertain" && self.record.state != "uncertain" {
            return Err(fail("原链结果待核实，拒绝恢复写入"));
        }
        let dir = self.store.directory(&current.record.root_id);
        self.store.verify_blob(&dir, &current.plan)?;
        for blob in current.pages.values().chain(current.differences.iter()) {
            self.store.verify_blob(&dir, blob)?;
        }
        Ok(current.clone())
    }
    fn commit(&mut self, mut next: Head, inventory: &Inventory, extra: u64) -> Result<(), String> {
        next.record.updated_at = now();
        next.record.active = false;
        next.integrity = next.digest()?;
        if !next.record.valid() {
            return Err(fail("目录批次状态无效或超限"));
        }
        let raw = serde_json::to_vec(&next).map_err(fail)?;
        if raw.len() as u64 > HEAD_BYTES {
            return Err(fail("目录批次摘要超限"));
        }
        self.store.capacity(
            inventory,
            extra + raw.len() as u64,
            false,
            next.record.terminal(),
        )?;
        self.store.atomic(
            &self.store.directory(&next.record.root_id),
            "head.json",
            &raw,
            "head",
        )?;
        self.record = next.record.clone();
        self.record.active = !self.record.terminal();
        self.head = next;
        effective(
            &mut self.record,
            &self.plan,
            &self.progress,
            self.checkpoint.as_ref(),
        );
        Ok(())
    }
    fn outcome<T>(&mut self, result: Result<T, String>) -> Result<T, String> {
        if result
            .as_ref()
            .err()
            .is_some_and(|e| e != WAIT_CANCELLED && !writer_busy(e))
        {
            self.poisoned = true;
        }
        result
    }
    pub fn seal(&mut self, plan: Plan) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            if self.record.sealed
                || !plan.valid(true)
                || plan.upload != self.plan.upload
                || serde_json::to_vec(&plan.roots).map_err(fail)?
                    != serde_json::to_vec(&self.plan.roots).map_err(fail)?
            {
                return Err(fail("计划已封存、根映射变化或内容基线无效"));
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            let raw = serde_json::to_vec(&plan).map_err(fail)?;
            if raw.len() as u64 > PLAN_BYTES {
                return Err(fail("目录计划超限"));
            }
            store.capacity(&inventory, raw.len() as u64 + HEAD_BYTES, false, false)?;
            let old = next.plan.file.clone();
            next.plan = store.blob(
                &store.directory(&self.record.root_id),
                "plan",
                &plan,
                PLAN_BYTES,
            )?;
            next.record.sealed = true;
            next.record.state = "queued".into();
            next.record.phase = "sealed".into();
            let progress: Vec<_> = plan.nodes.iter().map(|n| n.initial.clone()).collect();
            summarize(&mut next.record, &plan, &progress)?;
            self.commit(next, &inventory, raw.len() as u64)?;
            self.plan = plan;
            self.progress = progress;
            store.discard(store.directory(&self.record.root_id).join(old));
            Ok(())
        })();
        self.outcome(result)
    }
    pub fn node(&mut self, index: usize, progress: Progress) -> Result<(), String> {
        self.write_node(index, progress, false)
    }
    /// Only the direct mkdir result handler may call this after a definitive
    /// negative STATUS (or an equally definitive local non-execution result).
    /// A timeout, disconnect, generic stop or observed target never qualifies.
    pub fn mkdir_rejected(&mut self, index: usize, message: &str) -> Result<(), String> {
        self.write_node(
            index,
            Progress {
                state: "failed".into(),
                bytes: 0,
                message: message.into(),
                residual: None,
                identity: None,
            },
            true,
        )
    }
    fn write_node(
        &mut self,
        index: usize,
        progress: Progress,
        rejected: bool,
    ) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            let node = self
                .plan
                .nodes
                .get(index)
                .ok_or_else(|| fail("目录进度索引越界"))?;
            if !self.record.sealed
                || !progress.valid()
                || !self.plan.upload
                    && node.kind == "directory"
                    && progress.state == "completed"
                    && progress.identity.is_none()
                || node.size.is_some_and(|size| progress.bytes > size)
                || progress.state == "completed"
                    && node.kind == "file"
                    && node.size != Some(progress.bytes)
                || terminal_node(&self.progress[index].state)
                    && serde_json::to_vec(&self.progress[index]).map_err(fail)?
                        != serde_json::to_vec(&progress).map_err(fail)?
            {
                return Err(fail("目录进度无效或试图改变已确认的原结果"));
            }
            if self.record.state == "uncertain" {
                return Err(fail("原链结果待核实，不能补造完成确认"));
            }
            if rejected
                && (node.kind != "directory"
                    || progress.state != "failed"
                    || self
                        .checkpoint
                        .as_ref()
                        .is_none_or(|cp| cp.index != index || cp.phase != "mkdirIntent"))
            {
                return Err(fail("明确拒绝ACK只适用于当前目录创建意图，不能解封未知链"));
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            let page = index / PAGE_ITEMS;
            let start = page * PAGE_ITEMS;
            let end = (start + PAGE_ITEMS).min(self.progress.len());
            let mut values = self.progress[start..end].to_vec();
            values[index - start] = progress.clone();
            let data = ProgressPage {
                version: VERSION,
                start,
                progress: values,
            };
            let raw = serde_json::to_vec(&data).map_err(fail)?;
            if raw.len() as u64 > PAGE_BYTES {
                return Err(fail("目录进度页超限"));
            }
            let prior = next.pages.get(&page).cloned();
            let total = next.pages.values().map(|b| b.bytes).sum::<u64>()
                - prior.as_ref().map_or(0, |b| b.bytes)
                + raw.len() as u64;
            if total > PROGRESS_BYTES {
                return Err(fail("目录动态进度总量超限"));
            }
            store.capacity(&inventory, raw.len() as u64 + HEAD_BYTES, false, false)?;
            let blob = store.blob(
                &store.directory(&self.record.root_id),
                "progress",
                &data,
                PAGE_BYTES,
            )?;
            next.pages.insert(page, blob);
            let old = std::mem::replace(&mut self.progress[index], progress);
            if let Err(e) = summarize(&mut next.record, &self.plan, &self.progress) {
                self.progress[index] = old;
                return Err(e);
            }
            if self.checkpoint.as_ref().is_some_and(|cp| cp.index == index) {
                next.checkpoint_progress = Some((index, self.progress[index].bytes));
            }
            if self.checkpoint.as_ref().is_some_and(|cp| cp.index == index)
                && terminal_node(&self.progress[index].state)
            {
                let cp = self.checkpoint.as_ref().unwrap();
                if !intent(&cp.phase) || self.progress[index].state == "completed" || rejected {
                    next.record.current_path = None;
                    // Only a completed ACK resolves a publication/mkdir intent.
                    next.record.phase = "transferring".into();
                    next.resolved_checkpoint = Some(index);
                }
            }
            if rejected {
                next.rejected_checkpoint = Some(index);
            }
            if let Some(cp) = self.checkpoint.as_ref().filter(|cp| {
                !rejected && intent(&cp.phase) && checkpoint_pending(cp, &self.progress)
            }) {
                next.record.state = "uncertain".into();
                next.record.phase = cp.phase.clone();
                next.record.current_path = self.record.current_path.clone();
                next.record.uncertain_path = self
                    .record
                    .uncertain_path
                    .clone()
                    .or_else(|| self.record.current_path.clone());
            }
            let rejected_intent = if rejected {
                self.checkpoint.take()
            } else {
                None
            };
            if let Err(e) = self.commit(next, &inventory, raw.len() as u64) {
                self.progress[index] = old;
                if rejected {
                    self.checkpoint = rejected_intent;
                }
                return Err(e);
            }
            if let Some(prior) = prior {
                store.discard(store.directory(&self.record.root_id).join(prior.file));
            }
            Ok(())
        })();
        self.outcome(result)
    }
    pub fn checkpoint(&mut self, mut checkpoint: Checkpoint) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            if !self.record.sealed
                || !checkpoint.valid(&self.plan)
                || terminal_node(&self.progress[checkpoint.index].state)
                || self.record.state == "uncertain"
            {
                return Err(fail("活动检查点无效、项目已终结或原链待核实"));
            }
            if let Some(old) = self
                .checkpoint
                .as_ref()
                .filter(|cp| checkpoint_pending(cp, &self.progress))
            {
                if old.index != checkpoint.index
                    || intent(&old.phase)
                        && (checkpoint.phase != old.phase
                            || serde_json::to_vec(old).map_err(fail)?
                                != serde_json::to_vec(&checkpoint).map_err(fail)?)
                {
                    return Err(fail("尚无项目完成ACK，不能覆盖旧活动项目或未决操作意图"));
                }
                if checkpoint.temporary != old.temporary || checkpoint.offset < old.offset {
                    if let Some(seed) = old.seed() {
                        checkpoint.seed = Some(seed);
                    }
                } else if checkpoint.seed.is_none() && checkpoint.phase != "transferring" {
                    checkpoint.seed = old.seed.clone();
                }
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            self.authoritative(&inventory)?;
            let path = target_path(&self.plan, checkpoint.index);
            let progress_bytes = self.progress[checkpoint.index].bytes;
            let saved = CheckpointEnvelope {
                version: VERSION,
                root_id: self.record.root_id.clone(),
                plan: self.head.plan.file.clone(),
                updated_at: now(),
                sha256: hash(
                    &serde_json::to_vec(&(&checkpoint, &path, progress_bytes)).map_err(fail)?,
                ),
                path,
                progress_bytes,
                checkpoint: checkpoint.clone(),
            };
            let raw = serde_json::to_vec(&saved).map_err(fail)?;
            if raw.len() as u64 > CHECKPOINT_BYTES {
                return Err(fail("活动检查点超限"));
            }
            store.capacity(&inventory, raw.len() as u64, false, false)?;
            store.atomic(
                &store.directory(&self.record.root_id),
                "checkpoint.json",
                &raw,
                "checkpoint",
            )?;
            self.record.updated_at = saved.updated_at;
            self.record.bytes = self.progress.iter().map(|p| p.bytes).sum();
            display_checkpoint(
                &mut self.record,
                &checkpoint,
                progress_bytes,
                saved.path.clone(),
            );
            self.checkpoint = Some(checkpoint);
            Ok(())
        })();
        self.outcome(result)
    }
    pub fn state(&mut self, state: &str, phase: &str, message: &str) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            if state == "completed"
                && (!self.record.sealed || self.progress.iter().any(|p| !terminal_node(&p.state)))
            {
                return Err(fail("仍有未完成项目，不能把批次写为已完成"));
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            let pending = self
                .checkpoint
                .as_ref()
                .filter(|cp| checkpoint_pending(cp, &self.progress));
            let unresolved = self.record.state == "uncertain"
                || state == "uncertain"
                || pending.is_some_and(|cp| intent(&cp.phase))
                    && matches!(
                        state,
                        "paused" | "interrupted" | "failed" | "partial" | "cancelled" | "completed"
                    );
            next.record.state = if unresolved { "uncertain" } else { state }.into();
            if !unresolved
                && state == "partial"
                && self.progress.iter().all(|p| terminal_node(&p.state))
            {
                next.record.retired = true;
            }
            next.record.phase = if unresolved {
                pending
                    .filter(|cp| intent(&cp.phase))
                    .map_or(self.record.phase.as_str(), |cp| cp.phase.as_str())
            } else {
                phase
            }
            .into();
            next.record.message = message.into();
            next.record.current_path = self.record.current_path.clone();
            next.record.residual = self.record.residual.clone();
            if unresolved {
                next.record.uncertain_path = self
                    .record
                    .uncertain_path
                    .clone()
                    .or_else(|| self.record.current_path.clone());
            }
            let current = &self.head.record;
            if next.record.state == current.state
                && next.record.phase == current.phase
                && next.record.message == current.message
                && next.record.current_path == current.current_path
                && next.record.uncertain_path == current.uncertain_path
                && next.record.residual == current.residual
                && next.record.retired == current.retired
            {
                return Ok(());
            }
            self.commit(next, &inventory, 0)
        })();
        self.outcome(result)
    }
    pub fn set_differences(&mut self, differences: Vec<Difference>) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            if !differences_valid(&differences, self.plan.nodes.len()) {
                return Err(fail("差异项目无效或超限"));
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            let raw = serde_json::to_vec(&differences).map_err(fail)?;
            if raw.len() as u64 > DIFFERENCE_BYTES {
                return Err(fail("差异资料超限"));
            }
            store.capacity(&inventory, raw.len() as u64 + HEAD_BYTES, false, false)?;
            let old = next.differences.take();
            next.differences = Some(store.blob(
                &store.directory(&self.record.root_id),
                "differences",
                &differences,
                DIFFERENCE_BYTES,
            )?);
            next.record.differences = differences.len();
            self.commit(next, &inventory, raw.len() as u64)?;
            self.differences = differences;
            if let Some(old) = old {
                store.discard(store.directory(&self.record.root_id).join(old.file));
            }
            Ok(())
        })();
        self.outcome(result)
    }
    pub fn adopt(&mut self, job_id: &str) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            if !self.record.sealed
                || self.record.state == "uncertain"
                || !path_ok(job_id)
                || job_id.len() > 200
                || !self.differences.is_empty()
                || self
                    .checkpoint
                    .as_ref()
                    .is_some_and(|cp| intent(&cp.phase) && checkpoint_pending(cp, &self.progress))
            {
                return Err(fail("尚未完成整批校验、计划未封存或原链待核实，拒绝承接"));
            }
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), false)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            // The old checkpoint remains authoritative until a new confirmed
            // prefix is committed. It is not rebound to a new working part.
            if let Some(cp) = &mut self.checkpoint {
                cp.seed = cp.seed();
            }
            next.record.parent_id = Some(self.record.id.clone());
            next.record.id = crate::sftp_files::unique();
            next.record.job_id = job_id.into();
            next.record.state = "queued".into();
            next.record.phase = "sealed".into();
            next.record.message = "整批只读校验通过，已承接新的执行尝试".into();
            self.commit(next, &inventory, 0)
        })();
        self.outcome(result)
    }
    pub fn abandon(&mut self) -> Result<(), String> {
        let result = (|| {
            self.ensure()?;
            let store = self.store.clone();
            let _lock = store.writer_lock(self.cancellation.as_ref(), true)?;
            let inventory = store.scan();
            let mut next = self.authoritative(&inventory)?;
            let unresolved = self.record.state == "uncertain"
                || self
                    .checkpoint
                    .as_ref()
                    .is_some_and(|cp| intent(&cp.phase) && checkpoint_pending(cp, &self.progress));
            next.record.retired = true;
            next.record.state = if unresolved { "uncertain" } else { "abandoned" }.into();
            next.record.phase = if unresolved {
                self.record.phase.as_str()
            } else {
                "terminal"
            }
            .into();
            next.record.current_path = self.record.current_path.clone();
            next.record.uncertain_path = self.record.uncertain_path.clone().or_else(|| {
                unresolved
                    .then(|| self.record.current_path.clone())
                    .flatten()
            });
            next.record.message = "用户已放弃本链恢复资格；临时文件、已发布文件及目录均保留".into();
            self.commit(next, &inventory, 0)
        })();
        self.outcome(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, Arc<Store>, Context) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path().join("tree-recovery-v1")).unwrap();
        let context = Context::new(
            crate::sftp_journal::Store::isolated(),
            "tree-test".into(),
            Target {
                port: 22,
                address: "fixture".into(),
                ..Default::default()
            },
        )
        .unwrap();
        (dir, store, context)
    }
    fn progress(state: &str, bytes: u64) -> Progress {
        Progress {
            state: state.into(),
            bytes,
            message: String::new(),
            residual: None,
            identity: (state == "completed").then_some((1, 2)),
        }
    }
    fn roots() -> Plan {
        Plan {
            upload: false,
            roots: vec![RootSpec {
                id: "root-a".into(),
                local: "C:/source".into(),
                remote: "/target".into(),
                relative: String::new(),
                identity: (1, 2),
            }],
            nodes: Vec::new(),
        }
    }
    fn sealed(store: &Arc<Store>, context: &Context) -> Session {
        let mut session = store.create(context, "directory".into(), roots()).unwrap();
        let mut plan = session.plan.clone();
        plan.nodes.push(NodeSpec {
            root: 0,
            remote: "/target/file".into(),
            relative: "file".into(),
            kind: "file".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: Some(100),
            modified: Some(1),
            sha256: Some(hash(b"baseline")),
            initial: progress("scanned", 0),
        });
        session.seal(plan).unwrap();
        session
    }
    fn checkpoint(session: &Session, phase: &str) -> Checkpoint {
        Checkpoint {
            index: 0,
            temporary: Some("/old.part".into()),
            offset: 40,
            prefix_sha256: Some(hash(b"prefix")),
            sha256: session.plan.nodes[0].sha256.clone(),
            total: Some(100),
            phase: phase.into(),
            seed: None,
        }
    }
    fn paused_read(
        store: &Arc<Store>,
        id: &str,
    ) -> (
        Arc<std::sync::Barrier>,
        std::thread::JoinHandle<Result<Snapshot, String>>,
    ) {
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        *store.read_pause.lock().unwrap() = Some((entered.clone(), release.clone()));
        let browser = store.clone();
        let id = id.to_owned();
        let worker = std::thread::spawn(move || browser.read(&id));
        entered.wait();
        (release, worker)
    }
    fn read_failure(
        result: Result<Snapshot, String>,
    ) -> crate::sftp_recovery_read::RecoveryReadError {
        crate::sftp_recovery_read::read_error(result.err().expect("expected read failure"))
    }
    #[test]
    fn read_contract_busy_changed_and_real_lock_failure_are_distinct() {
        let (_dir, store, _context) = fixture();
        let held = store.lock().unwrap();
        assert_eq!(
            crate::sftp_recovery_read::read_error(store.page(0).err().unwrap()).code,
            "storeBusy"
        );
        drop(held);
        assert!(store.page(0).is_ok());
        assert_eq!(
            crate::sftp_recovery_read::read_error(store.page(1).err().unwrap()).code,
            "recordChanged"
        );
        fs::remove_file(store.root.join(".lock")).unwrap();
        fs::create_dir(store.root.join(".lock")).unwrap();
        let error = crate::sftp_recovery_read::read_error(store.page(0).err().unwrap());
        assert_eq!(error.code, "unavailable");
        assert!(!error.message.contains("被占用"));
    }
    #[test]
    fn read_contract_claim_filesystem_failure_is_not_activity() {
        let (_dir, store, _context) = fixture();
        fs::create_dir(store.root.join("claims/bad.lock")).unwrap();
        let error = store.claim_file("bad").err().unwrap();
        assert!(!error.contains("有活动任务"));
        assert!(store.try_claim_file("bad").is_err());
        assert!(store.active("bad").is_err());
    }
    #[test]
    fn read_contract_active_corrupt_blob_is_unavailable() {
        let (_dir, store, context) = fixture();
        let owner = sealed(&store, &context);
        let path = store
            .directory(&owner.record.root_id)
            .join(&owner.head.plan.file);
        let mut raw = fs::read(&path).unwrap();
        raw[0] ^= 1;
        fs::write(path, raw).unwrap();
        let error = read_failure(store.read(&owner.record.id));
        assert_eq!(error.code, "unavailable");
        assert!(error.message.contains("摘要不匹配"));
        assert!(!error.message.contains("停止新的文件修改"));
    }
    #[test]
    fn read_contract_invalid_ack_json_version_length_and_type_are_unavailable() {
        for (fault, expected) in [
            ("json", "资料损坏"),
            ("version", "目录进度页损坏或版本不支持"),
            ("length", "资料文件大小或类型变化"),
            ("type", "恢复资料包含非法条目"),
        ] {
            let (_dir, store, context) = fixture();
            let mut owner = sealed(&store, &context);
            owner.node(0, progress("transferring", 10)).unwrap();
            let mut head = store.read_head(&owner.record.root_id).unwrap();
            let blob = head.pages.get_mut(&0).unwrap();
            let directory = store.directory(&owner.record.root_id);
            let path = directory.join(&blob.file);
            match fault {
                "json" | "version" => {
                    let raw = if fault == "json" {
                        b"{".to_vec()
                    } else {
                        let mut page: ProgressPage = store.read_json(&path, PAGE_BYTES).unwrap();
                        page.version += 1;
                        serde_json::to_vec(&page).unwrap()
                    };
                    // Even a structurally valid authoritative head cannot
                    // make malformed or future-version ACK contents transient.
                    blob.bytes = raw.len() as u64;
                    blob.sha256 = hash(&raw);
                    fs::write(&path, raw).unwrap();
                    head.integrity = head.digest().unwrap();
                    fs::write(
                        directory.join("head.json"),
                        serde_json::to_vec(&head).unwrap(),
                    )
                    .unwrap();
                }
                "length" => {
                    let mut raw = fs::read(&path).unwrap();
                    raw.push(b' ');
                    fs::write(path, raw).unwrap();
                }
                "type" => {
                    fs::remove_file(&path).unwrap();
                    fs::create_dir(path).unwrap();
                }
                _ => unreachable!(),
            }
            let error = read_failure(store.read(&owner.record.id));
            assert_eq!(error.code, "unavailable", "{fault}");
            assert!(
                error.message.contains(expected),
                "{fault}: {}",
                error.message
            );
        }
    }
    #[test]
    fn read_contract_unrelated_head_update_cannot_explain_missing_ack() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let old = owner.head.pages[&0].clone();
        let (release, worker) = paused_read(&store, &owner.record.id);
        owner
            .state("queued", "sealed", "an unrelated message")
            .unwrap();
        fs::remove_file(store.directory(&owner.record.root_id).join(old.file)).unwrap();
        release.wait();
        assert_eq!(read_failure(worker.join().unwrap()).code, "unavailable");
    }
    #[test]
    fn read_contract_changed_digest_cannot_replace_a_still_referenced_missing_path() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let old = owner.head.pages[&0].clone();
        let (release, worker) = paused_read(&store, &owner.record.id);
        let mut changed = owner.head.clone();
        changed.pages.get_mut(&0).unwrap().sha256 = hash(b"new descriptor, same missing path");
        assert!(changed.references(&old));
        changed.integrity = changed.digest().unwrap();
        let directory = store.directory(&owner.record.root_id);
        fs::write(
            directory.join("head.json"),
            serde_json::to_vec(&changed).unwrap(),
        )
        .unwrap();
        fs::remove_file(directory.join(old.file)).unwrap();
        release.wait();
        assert_eq!(read_failure(worker.join().unwrap()).code, "unavailable");
    }
    #[test]
    fn read_contract_replaced_ack_and_same_attempt_terminal_snapshot_are_readable() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let old = owner.head.pages[&0].clone();
        let id = owner.record.id.clone();
        let (release, worker) = paused_read(&store, &id);
        owner.node(0, progress("completed", 100)).unwrap();
        owner.state("completed", "terminal", "done").unwrap();
        assert!(!store
            .directory(&owner.record.root_id)
            .join(old.file)
            .exists());
        release.wait();
        let snapshot = worker.join().unwrap().unwrap();
        assert_eq!(snapshot.record.id, id);
        assert_eq!(snapshot.record.state, "completed");
        assert_eq!(snapshot.record.completed, 1);
        assert_eq!(snapshot.progress[0].bytes, 100);
    }
    #[test]
    fn read_contract_three_proven_ack_replacements_report_snapshot_updating() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let (mut release, worker) = paused_read(&store, &owner.record.id);
        for step in 0..3 {
            let next = (step < 2).then(|| {
                let entered = Arc::new(std::sync::Barrier::new(2));
                let next_release = Arc::new(std::sync::Barrier::new(2));
                *store.read_pause.lock().unwrap() = Some((entered.clone(), next_release.clone()));
                (entered, next_release)
            });
            owner
                .node(0, progress("transferring", 20 + step * 10))
                .unwrap();
            release.wait();
            if let Some((entered, next_release)) = next {
                entered.wait();
                release = next_release;
            }
        }
        assert_eq!(
            read_failure(worker.join().unwrap()).code,
            "snapshotUpdating"
        );
        assert_eq!(store.read(&owner.record.id).unwrap().progress[0].bytes, 40);
    }
    #[test]
    fn read_contract_corrupt_authoritative_head_is_not_snapshot_updating() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let (release, worker) = paused_read(&store, &owner.record.id);
        owner.node(0, progress("completed", 100)).unwrap();
        fs::write(
            store.directory(&owner.record.root_id).join("head.json"),
            b"{",
        )
        .unwrap();
        release.wait();
        let error = read_failure(worker.join().unwrap());
        assert_eq!(error.code, "unavailable");
        assert!(error.message.contains("损坏"));
    }
    #[test]
    fn read_contract_retry_never_follows_a_new_attempt() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("transferring", 10)).unwrap();
        let id = owner.record.id.clone();
        let (release, worker) = paused_read(&store, &id);
        owner.adopt("another-job").unwrap();
        owner.node(0, progress("completed", 100)).unwrap();
        release.wait();
        assert_eq!(read_failure(worker.join().unwrap()).code, "recordChanged");
        assert_eq!(read_failure(store.read(&id)).code, "recordChanged");
        assert_eq!(
            store.read(&owner.record.id).unwrap().record.id,
            owner.record.id
        );
    }
    #[test]
    fn read_contract_checkpoint_changes_independently_of_fixed_head() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner
            .checkpoint(checkpoint(&owner, "transferring"))
            .unwrap();
        let head = fs::read(store.directory(&owner.record.root_id).join("head.json")).unwrap();
        let (release, worker) = paused_read(&store, &owner.record.id);
        let mut next = checkpoint(&owner, "transferring");
        next.offset = 80;
        owner.checkpoint(next).unwrap();
        assert_eq!(
            fs::read(store.directory(&owner.record.root_id).join("head.json")).unwrap(),
            head
        );
        release.wait();
        assert_eq!(
            worker.join().unwrap().unwrap().checkpoint.unwrap().offset,
            40
        );
        assert_eq!(
            store
                .read(&owner.record.id)
                .unwrap()
                .checkpoint
                .unwrap()
                .offset,
            80
        );
    }
    #[test]
    fn read_contract_bad_checkpoint_digest_and_version_are_unavailable() {
        for future_version in [false, true] {
            let (_dir, store, context) = fixture();
            let mut owner = sealed(&store, &context);
            owner
                .checkpoint(checkpoint(&owner, "transferring"))
                .unwrap();
            let path = store
                .directory(&owner.record.root_id)
                .join("checkpoint.json");
            let mut cp: CheckpointEnvelope = store.read_json(&path, CHECKPOINT_BYTES).unwrap();
            if future_version {
                cp.version += 1;
            } else {
                cp.sha256 = hash(b"wrong digest");
            }
            fs::write(path, serde_json::to_vec(&cp).unwrap()).unwrap();
            let error = read_failure(store.read(&owner.record.id));
            assert_eq!(error.code, "unavailable");
            assert!(error.message.contains("活动检查点版本或清单不匹配"));
        }
    }
    #[cfg(windows)]
    #[test]
    fn read_contract_sharing_violation_is_not_activity_or_snapshot_updating() {
        use std::os::windows::fs::OpenOptionsExt;
        let (_dir, store, context) = fixture();
        let owner = sealed(&store, &context);
        let path = store
            .directory(&owner.record.root_id)
            .join(&owner.head.plan.file);
        let _exclusive = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .unwrap();
        let error = read_failure(store.read(&owner.record.id));
        assert_eq!(error.code, "unavailable");
        assert!(!error.message.contains("被占用"));
    }
    #[test]
    fn batch_claim_is_exclusive_across_stores_and_released_by_drop() {
        let (_dir, store, context) = fixture();
        let owner = sealed(&store, &context);
        let id = owner.record.id.clone();
        let second = Store::open(store.root.clone()).unwrap();
        assert!(second.claim(&id, false).is_err());
        assert!(second.page(0).unwrap().records[0].active);
        drop(owner);
        let resumed = second.claim(&id, false).unwrap();
        assert_eq!(resumed.record.state, "interrupted");
        assert!(store.claim(&id, false).is_err());
        drop(resumed);
        assert!(store.claim(&id, false).is_ok());
    }
    #[test]
    fn publishing_and_mkdir_intents_are_uncertain_until_corresponding_ack() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        let id = session.record.id.clone();
        session
            .checkpoint(checkpoint(&session, "publishing"))
            .unwrap();
        drop(session);
        assert!(store.claim(&id, false).is_err());
        let mut uncertain = store.claim(&id, true).unwrap();
        assert_eq!(uncertain.record.state, "uncertain");
        uncertain
            .state("failed", "terminal", "generic failure")
            .unwrap();
        assert_eq!(uncertain.record.state, "uncertain");
        uncertain.abandon().unwrap();
        assert!(uncertain.record.retired);
        drop(uncertain);
        assert!(store.claim(&id, true).is_err());
        let mut acknowledged = sealed(&store, &context);
        let id = acknowledged.record.id.clone();
        acknowledged
            .checkpoint(checkpoint(&acknowledged, "publishing"))
            .unwrap();
        acknowledged.node(0, progress("completed", 100)).unwrap();
        drop(acknowledged);
        let loaded = store.claim(&id, false).unwrap();
        assert_eq!(loaded.progress[0].state, "completed");
        assert_ne!(loaded.record.state, "uncertain");
    }
    #[test]
    fn checkpoint_does_not_replace_plan_or_progress_and_preserves_seed_during_adoption() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        let dir = store.directory(&session.record.root_id);
        let plan = fs::read(dir.join(&session.head.plan.file)).unwrap();
        let head = fs::read(dir.join("head.json")).unwrap();
        session
            .checkpoint(checkpoint(&session, "transferring"))
            .unwrap();
        assert_eq!(session.record.bytes, 40);
        assert_eq!(
            session.record.current_path,
            Some(Path::new("C:/source").join("file").display().to_string())
        );
        assert_eq!(store.page(0).unwrap().records[0].bytes, 40);
        assert_eq!(fs::read(dir.join(&session.head.plan.file)).unwrap(), plan);
        assert_eq!(fs::read(dir.join("head.json")).unwrap(), head);
        let old_id = session.record.id.clone();
        session.adopt("new-job").unwrap();
        assert_eq!(session.record.parent_id.as_deref(), Some(old_id.as_str()));
        let mut next = checkpoint(&session, "temporaryIntent");
        next.temporary = Some("/new.part".into());
        next.offset = 0;
        next.prefix_sha256 = None;
        next.seed = session.checkpoint.as_ref().and_then(Checkpoint::seed);
        session.checkpoint(next).unwrap();
        let new_id = session.record.id.clone();
        drop(session);
        assert!(store.claim(&old_id, false).is_err());
        let session = store.claim(&new_id, false).unwrap();
        assert_eq!(session.checkpoint.unwrap().seed().unwrap().offset, 40);
    }
    #[test]
    fn invalid_checkpoint_index_and_baseline_fail_before_disk_changes() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        let mut cp = checkpoint(&session, "transferring");
        cp.index = ITEM_LIMIT;
        assert!(session.checkpoint(cp).is_err());
        assert!(!store
            .directory(&session.record.root_id)
            .join("checkpoint.json")
            .exists());
        assert!(session
            .state("transferring", "transferring", "retry")
            .is_err());
        let mut initial = store.create(&context, "unsealed".into(), roots()).unwrap();
        let mut plan = initial.plan.clone();
        plan.nodes = session.plan.nodes.clone();
        plan.nodes[0].sha256 = None;
        assert!(initial.seal(plan).is_err());
        assert!(!initial.record.sealed);
    }
    #[test]
    fn malformed_future_and_digest_mismatched_records_preserve_raw_and_fail_closed() {
        let (_dir, store, context) = fixture();
        let session = sealed(&store, &context);
        let dir = store.directory(&session.record.root_id);
        let path = dir.join("head.json");
        let mut head = session.head.clone();
        drop(session);
        head.version = VERSION + 1;
        let raw = serde_json::to_vec(&head).unwrap();
        fs::write(&path, &raw).unwrap();
        assert!(!store.page(0).unwrap().issues.is_empty());
        assert!(store.create(&context, "blocked".into(), roots()).is_err());
        assert_eq!(fs::read(&path).unwrap(), raw);
        fs::write(&path, b"{broken").unwrap();
        assert!(store.create(&context, "blocked".into(), roots()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{broken");
        head.version = VERSION;
        fs::write(&path, serde_json::to_vec(&head).unwrap()).unwrap();
        fs::write(dir.join(&head.plan.file), b"{} ").unwrap();
        assert!(!store.page(0).unwrap().issues.is_empty());
    }
    #[test]
    fn full_existing_twenty_thousand_item_metadata_envelope_can_be_sealed() {
        let (_dir, store, context) = fixture();
        let mut session = store.create(&context, "large".into(), roots()).unwrap();
        let mut plan = session.plan.clone();
        // Existing scanner charges 1536 + 4*(remote+relative) per node. This
        // 20,000-entry plan remains inside its 32MiB accounting envelope.
        for index in 0..ITEM_LIMIT {
            let name = format!("{index:05}");
            plan.nodes.push(NodeSpec {
                root: 0,
                remote: format!("/target/{name}"),
                relative: name,
                kind: "file".into(),
                parent: None,
                depth: 0,
                stamp: None,
                size: Some(100),
                modified: Some(1),
                sha256: Some(hash(b"baseline")),
                initial: progress("scanned", 0),
            });
        }
        let scan_bytes: usize = plan
            .nodes
            .iter()
            .map(|n| 1536 + 4 * (n.remote.len() + n.relative.len()))
            .sum();
        assert!(scan_bytes <= 32 * 1024 * 1024);
        assert!(serde_json::to_vec(&plan).unwrap().len() > 64 * 1024);
        session.seal(plan).unwrap();
        let id = session.record.id.clone();
        drop(session);
        let session = store.claim(&id, false).unwrap();
        assert_eq!(session.plan.nodes.len(), ITEM_LIMIT);
        assert_eq!(session.progress.len(), ITEM_LIMIT);
    }
    #[test]
    fn reserve_protects_terminal_commit_and_io_failure_poison_stops_owner() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        let inventory = store.scan();
        *store.quota.lock().unwrap() = Some(inventory.bytes + RESULT_RESERVE + 1024);
        assert!(store
            .create(&context, "over budget".into(), roots())
            .is_err());
        session.abandon().unwrap();
        *store.quota.lock().unwrap() = None;
        let mut session = sealed(&store, &context);
        *store.fail_phase.lock().unwrap() = Some("checkpoint".into());
        assert!(session
            .checkpoint(checkpoint(&session, "transferring"))
            .is_err());
        *store.fail_phase.lock().unwrap() = None;
        assert!(session.node(0, progress("completed", 100)).is_err());
    }
    #[test]
    fn uncompleted_batches_survive_more_than_history_retention_limit() {
        let (_dir, store, context) = fixture();
        let held = sealed(&store, &context);
        let id = held.record.id.clone();
        drop(held);
        for _ in 0..130 {
            let mut history = store.create(&context, "history".into(), roots()).unwrap();
            history.abandon().unwrap();
        }
        let session = store.claim(&id, false).unwrap();
        assert_eq!(session.record.id, id);
        assert_eq!(session.plan.nodes.len(), 1);
    }
    #[test]
    fn uncommitted_atomic_temporary_and_initial_staging_do_not_destroy_last_ack() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        session
            .checkpoint(checkpoint(&session, "transferring"))
            .unwrap();
        let id = session.record.id.clone();
        let batch = store.directory(&session.record.root_id);
        drop(session);
        // These are the exact persistent remnants of a process killed between
        // tempfile creation/write and the atomic persist/initial rename.
        fs::write(batch.join(".snapshot-killed-checkpoint"), b"{half-written").unwrap();
        let staging = store.root.join(".staging-killed-initial-batch");
        fs::create_dir(&staging).unwrap();
        fs::write(staging.join(".snapshot-killed-head"), b"{unfinished").unwrap();
        let cold = Store::open(store.root.clone()).unwrap();
        let resumed = cold.claim(&id, false).unwrap();
        assert_eq!(resumed.checkpoint.as_ref().unwrap().offset, 40);
        assert!(cold.page(0).unwrap().issues.is_empty());
        assert_eq!(
            fs::read(batch.join(".snapshot-killed-checkpoint")).unwrap(),
            b"{half-written"
        );
        assert_eq!(
            fs::read(staging.join(".snapshot-killed-head")).unwrap(),
            b"{unfinished"
        );
    }
    #[test]
    fn stale_attempt_cannot_write_after_atomic_adoption() {
        let (_dir, store, context) = fixture();
        let mut current = sealed(&store, &context);
        current
            .checkpoint(checkpoint(&current, "transferring"))
            .unwrap();
        // Simulate a delayed callback retaining the previous authoritative
        // attempt while the same batch/root claim is passed to a new attempt.
        let mut stale = Session {
            record: current.record.clone(),
            plan: current.plan.clone(),
            progress: current.progress.clone(),
            checkpoint: current.checkpoint.clone(),
            differences: Vec::new(),
            store: store.clone(),
            head: current.head.clone(),
            _claim: current._claim.try_clone().unwrap(),
            poisoned: false,
            cancellation: current.cancellation.clone(),
        };
        let old_id = current.record.id.clone();
        current.adopt("next-job").unwrap();
        assert_ne!(current.record.id, old_id);
        assert!(stale.state("failed", "terminal", "late callback").is_err());
        let mut cp = checkpoint(&current, "transferring");
        cp.offset = 60;
        current.checkpoint(cp).unwrap();
        let id = current.record.id.clone();
        drop(stale);
        drop(current);
        assert!(store.claim(&old_id, false).is_err());
        assert_eq!(
            store.claim(&id, false).unwrap().checkpoint.unwrap().offset,
            60
        );
    }
    #[test]
    fn mkdir_intent_and_generic_failure_never_infer_success_from_target_existence() {
        let (_dir, store, context) = fixture();
        let mut session = store
            .create(&context, "directories".into(), roots())
            .unwrap();
        let mut plan = session.plan.clone();
        plan.nodes.push(NodeSpec {
            root: 0,
            remote: "/target/directory".into(),
            relative: "directory".into(),
            kind: "directory".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: None,
            modified: None,
            sha256: None,
            initial: progress("scanned", 0),
        });
        session.seal(plan).unwrap();
        session
            .checkpoint(Checkpoint {
                index: 0,
                temporary: None,
                offset: 0,
                prefix_sha256: None,
                sha256: None,
                total: None,
                phase: "mkdirIntent".into(),
                seed: None,
            })
            .unwrap();
        session.node(0, progress("failed", 0)).unwrap();
        assert_eq!(session.record.state, "uncertain");
        let id = session.record.id.clone();
        drop(session);
        assert!(store.claim(&id, false).is_err());
        let mut uncertain = store.claim(&id, true).unwrap();
        uncertain
            .state("paused", "terminal", "generic stop")
            .unwrap();
        assert_eq!(uncertain.record.state, "uncertain");
        assert!(uncertain.node(0, progress("completed", 0)).is_err());
    }
    #[test]
    fn failed_windows_names_and_diagnostic_placeholders_do_not_block_good_mixed_roots() {
        let (_dir, store, context) = fixture();
        let mut roots = roots();
        roots.roots[0].relative = "windows:invalid".into();
        roots.roots.push(RootSpec {
            id: "root-b".into(),
            local: "C:/source".into(),
            remote: "/target/good".into(),
            relative: "good".into(),
            identity: (1, 2),
        });
        let mut session = store
            .create(&context, "mixed selection".into(), roots)
            .unwrap();
        let mut plan = session.plan.clone();
        for name in ["windows:invalid", "CON", "", ""] {
            plan.nodes.push(NodeSpec {
                root: 0,
                remote: format!("/target/{name}"),
                relative: name.into(),
                kind: "file".into(),
                parent: None,
                depth: 0,
                stamp: None,
                size: None,
                modified: None,
                sha256: None,
                initial: progress("failed", 0),
            });
        }
        plan.nodes.push(NodeSpec {
            root: 1,
            remote: "/target/good".into(),
            relative: "good".into(),
            kind: "file".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: Some(100),
            modified: None,
            sha256: Some(hash(b"baseline")),
            initial: progress("scanned", 0),
        });
        session.seal(plan).unwrap();
        assert_eq!(session.record.failed, 4);
        session.node(4, progress("completed", 100)).unwrap();
        assert_eq!(session.record.completed, 1);
    }
    #[test]
    fn executable_upload_requires_original_stamps_and_bad_integer_fields_do_not_panic() {
        let (_dir, store, context) = fixture();
        let session = sealed(&store, &context);
        let mut plan = session.plan.clone();
        plan.upload = true;
        assert!(!plan.valid(true));
        plan.nodes[0].initial.state = "failed".into();
        assert!(plan.valid(true));
        let mut record = session.record.clone();
        record.completed = usize::MAX;
        record.skipped = usize::MAX;
        assert!(!record.valid());
        record = session.record.clone();
        record.roots[0].local = format!("C:/{}", "a".repeat(32_000));
        assert!(record.valid());
    }
    #[test]
    fn ack_page_commit_failure_keeps_old_head_and_orphan_page_cannot_authorize_progress() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        session
            .checkpoint(checkpoint(&session, "publishing"))
            .unwrap();
        let id = session.record.id.clone();
        let dir = store.directory(&session.record.root_id);
        let before = fs::read(dir.join("head.json")).unwrap();
        *store.fail_phase.lock().unwrap() = Some("head".into());
        assert!(session.node(0, progress("completed", 100)).is_err());
        *store.fail_phase.lock().unwrap() = None;
        assert_eq!(fs::read(dir.join("head.json")).unwrap(), before);
        drop(session);
        assert!(store.claim(&id, false).is_err());
        let snapshot = store.read(&id).unwrap();
        assert_eq!(snapshot.record.state, "uncertain");
        assert_eq!(snapshot.progress[0].state, "scanned");
    }
    #[test]
    fn browsing_an_inactive_manifest_never_holds_the_global_writer_lock() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        let candidate = sealed(&store, &context);
        drop(candidate);
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        *store.page_pause.lock().unwrap() = Some((entered.clone(), release.clone()));
        let browser = store.clone();
        let worker = std::thread::spawn(move || browser.page(0));
        entered.wait();
        // page() is deliberately stalled inside its manifest read. This write
        // must finish before the browser is released, rather than time out.
        let result = owner.checkpoint(checkpoint(&owner, "transferring"));
        release.wait();
        assert!(result.is_ok());
        assert!(worker.join().unwrap().is_ok());
    }
    fn directory_batch(store: &Arc<Store>, context: &Context) -> Session {
        let mut session = store
            .create(context, "directory rejection".into(), roots())
            .unwrap();
        let mut plan = session.plan.clone();
        plan.nodes.push(NodeSpec {
            root: 0,
            remote: "/target/directory".into(),
            relative: "directory".into(),
            kind: "directory".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: None,
            modified: None,
            sha256: None,
            initial: progress("scanned", 0),
        });
        plan.nodes.push(NodeSpec {
            root: 0,
            remote: "/target/file".into(),
            relative: "file".into(),
            kind: "file".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: Some(100),
            modified: None,
            sha256: Some(hash(b"baseline")),
            initial: progress("scanned", 0),
        });
        session.seal(plan).unwrap();
        session
            .checkpoint(Checkpoint {
                index: 0,
                temporary: None,
                offset: 0,
                prefix_sha256: None,
                sha256: None,
                total: None,
                phase: "mkdirIntent".into(),
                seed: None,
            })
            .unwrap();
        session
    }
    #[test]
    fn explicit_negative_mkdir_ack_persists_failure_and_allows_remaining_plan() {
        let (_dir, store, context) = fixture();
        let mut session = directory_batch(&store, &context);
        session.mkdir_rejected(0, "permission denied").unwrap();
        assert_eq!(session.progress[0].state, "failed");
        assert_ne!(session.record.state, "uncertain");
        let id = session.record.id.clone();
        drop(session);
        let mut session = store.claim(&id, false).unwrap();
        assert!(session.checkpoint.is_none());
        assert_eq!(session.record.failed, 1);
        session
            .checkpoint(Checkpoint {
                index: 1,
                temporary: Some("/new.part".into()),
                offset: 40,
                prefix_sha256: Some(hash(b"prefix")),
                sha256: session.plan.nodes[1].sha256.clone(),
                total: Some(100),
                phase: "transferring".into(),
                seed: None,
            })
            .unwrap();
        session.node(1, progress("completed", 100)).unwrap();
        session
            .state("partial", "terminal", "one known failure")
            .unwrap();
        assert_eq!(session.record.state, "partial");
        assert!(session.record.retired);
        drop(session);
        assert!(store.claim(&id, false).is_err());
        let snapshot = store.read(&id).unwrap();
        assert_eq!(snapshot.record.message, "one known failure");
        assert_eq!(snapshot.record.failed, 1);
        assert_eq!(snapshot.record.completed, 1);
    }
    #[test]
    fn negative_ack_commit_failure_cannot_resolve_unknown_intent_or_reject_publication() {
        let (_dir, store, context) = fixture();
        let mut session = directory_batch(&store, &context);
        let id = session.record.id.clone();
        *store.fail_phase.lock().unwrap() = Some("head".into());
        assert!(session.mkdir_rejected(0, "permission denied").is_err());
        *store.fail_phase.lock().unwrap() = None;
        drop(session);
        assert!(store.claim(&id, false).is_err());
        let snapshot = store.read(&id).unwrap();
        assert_eq!(snapshot.record.state, "uncertain");
        assert_eq!(snapshot.progress[0].state, "scanned");
        let mut file = sealed(&store, &context);
        file.checkpoint(checkpoint(&file, "publishing")).unwrap();
        assert!(file.mkdir_rejected(0, "generic failure").is_err());
    }
    #[test]
    fn partial_with_pending_items_or_unknown_intent_does_not_retire() {
        let (_dir, store, context) = fixture();
        let mut session = sealed(&store, &context);
        session
            .state("partial", "terminal", "still pending")
            .unwrap();
        assert!(!session.record.retired);
        session
            .state("interrupted", "transferring", "connection lost")
            .unwrap();
        assert!(!session.record.retired);
        let mut unknown = directory_batch(&store, &context);
        unknown.node(0, progress("failed", 0)).unwrap();
        unknown
            .state("partial", "terminal", "generic failure")
            .unwrap();
        assert_eq!(unknown.record.state, "uncertain");
        assert!(!unknown.record.retired);
    }
    #[test]
    fn atomic_store_roundtrip_under_a_real_root_longer_than_max_path() {
        let (_dir, _store, context) = fixture();
        let long_parent = tempfile::tempdir().unwrap();
        let root = long_parent
            .path()
            .join("a".repeat(95))
            .join("b".repeat(95))
            .join("c".repeat(95))
            .join("tree-recovery-v1");
        assert!(root.to_string_lossy().len() > 260);
        let store = Store::open(root).unwrap();
        #[cfg(windows)]
        assert!(store.root.to_string_lossy().starts_with("\\\\?\\"));
        let mut session = sealed(&store, &context);
        session
            .checkpoint(checkpoint(&session, "transferring"))
            .unwrap();
        let id = session.record.id.clone();
        drop(session);
        let cold = Store::open(store.root.clone()).unwrap();
        let mut session = cold.claim(&id, false).unwrap();
        assert_eq!(session.checkpoint.as_ref().unwrap().offset, 40);
        session.node(0, progress("completed", 100)).unwrap();
        session
            .state("completed", "terminal", "long path finished")
            .unwrap();
        assert!(cold.page(0).unwrap().issues.is_empty());
        assert_eq!(cold.read(&id).unwrap().record.completed, 1);
    }
    #[test]
    fn new_batch_creation_does_not_traverse_an_active_owners_deleted_ack_page() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner.node(0, progress("paused", 40)).unwrap();
        let previous = store
            .directory(&owner.record.root_id)
            .join(&owner.head.pages[&0].file);
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        *store.create_pause.lock().unwrap() = Some((entered.clone(), release.clone()));
        let creator = store.clone();
        let context = context.clone();
        let worker = std::thread::spawn(move || {
            creator.create(&context, "concurrent create".into(), roots())
        });
        // create has captured the old authoritative head, including its old
        // page reference. Replacing that exact page must remain a normal write.
        entered.wait();
        let changed = owner.node(0, progress("paused", 60));
        let old_removed = !previous.exists();
        release.wait();
        assert!(changed.is_ok());
        assert!(
            old_removed,
            "the race did not actually remove the captured ACK page"
        );
        assert!(worker.join().unwrap().is_ok());
        assert_eq!(owner.progress[0].bytes, 60);
    }
    #[test]
    fn new_batch_creation_rechecks_a_live_roots_plan_replaced_by_sealing() {
        let (_dir, store, context) = fixture();
        let mut owner = store
            .create(&context, "unsealed owner".into(), roots())
            .unwrap();
        let previous = store
            .directory(&owner.record.root_id)
            .join(&owner.head.plan.file);
        let entered = Arc::new(std::sync::Barrier::new(2));
        let release = Arc::new(std::sync::Barrier::new(2));
        *store.create_pause.lock().unwrap() = Some((entered.clone(), release.clone()));
        let creator = store.clone();
        let context = context.clone();
        let worker =
            std::thread::spawn(move || creator.create(&context, "concurrent seal".into(), roots()));
        entered.wait();
        let mut plan = owner.plan.clone();
        plan.nodes.push(NodeSpec {
            root: 0,
            remote: "/target/file".into(),
            relative: "file".into(),
            kind: "file".into(),
            parent: None,
            depth: 0,
            stamp: None,
            size: Some(100),
            modified: None,
            sha256: Some(hash(b"baseline")),
            initial: progress("scanned", 0),
        });
        let sealed = owner.seal(plan);
        let old_removed = !previous.exists();
        release.wait();
        assert!(sealed.is_ok());
        assert!(
            old_removed,
            "the race did not actually replace the captured plan"
        );
        assert!(worker.join().unwrap().is_ok());
    }
    fn cancellation() -> (Cancellation, Arc<AtomicBool>, Arc<AtomicBool>) {
        let alive = Arc::new(AtomicBool::new(true));
        let cancelled = Arc::new(AtomicBool::new(false));
        (
            Cancellation::new(alive.clone(), cancelled.clone()),
            alive,
            cancelled,
        )
    }
    fn persisted(session: &Session) -> (Vec<u8>, Vec<u8>) {
        let directory = session.store.directory(&session.record.root_id);
        (
            fs::read(directory.join("head.json")).unwrap(),
            fs::read(directory.join("checkpoint.json")).unwrap(),
        )
    }
    #[test]
    fn controlled_writer_waits_past_short_busy_limit_then_commits_without_poison() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        let (policy, _alive, _cancelled) = cancellation();
        owner.set_cancellation(policy);
        let held = store.lock().unwrap();
        let blocked = Arc::new(std::sync::Barrier::new(2));
        *store.writer_blocked.lock().unwrap() = Some(blocked.clone());
        let cp = checkpoint(&owner, "transferring");
        let (finished, observed) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let result = owner.checkpoint(cp);
            finished.send(result.is_ok()).unwrap();
            (owner, result)
        });
        blocked.wait();
        std::thread::sleep(std::time::Duration::from_millis(650));
        let still_waiting = matches!(
            observed.try_recv(),
            Err(std::sync::mpsc::TryRecvError::Empty)
        );
        drop(held);
        let (owner, result) = worker.join().unwrap();
        assert!(
            still_waiting,
            "healthy storage contention became a short busy error"
        );
        assert!(result.is_ok());
        assert!(!owner.poisoned);
        assert_eq!(owner.checkpoint.unwrap().offset, 40);
    }
    #[test]
    fn cancelled_and_invalidated_writer_waits_preserve_authority_and_can_retry() {
        for invalidate in [false, true] {
            let (_dir, store, context) = fixture();
            let mut owner = sealed(&store, &context);
            owner
                .checkpoint(checkpoint(&owner, "transferring"))
                .unwrap();
            let before = persisted(&owner);
            let id = owner.record.id.clone();
            let (policy, alive, cancelled) = cancellation();
            owner.set_cancellation(policy);
            let held = store.lock().unwrap();
            let blocked = Arc::new(std::sync::Barrier::new(2));
            *store.writer_blocked.lock().unwrap() = Some(blocked.clone());
            let mut cp = checkpoint(&owner, "transferring");
            cp.offset = 60;
            let worker = std::thread::spawn(move || {
                let result = owner.checkpoint(cp);
                (owner, result)
            });
            blocked.wait();
            if invalidate {
                alive.store(false, Ordering::Release);
            } else {
                cancelled.store(true, Ordering::Release);
            }
            // The owner must return while the other process still holds its
            // writer lock, rather than waiting for that process to cooperate.
            let (mut owner, result) = worker.join().unwrap();
            assert!(wait_cancelled(&result.unwrap_err()));
            assert!(!owner.poisoned);
            assert_eq!(persisted(&owner), before);
            assert_eq!(owner.checkpoint.as_ref().unwrap().offset, 40);
            drop(held);
            if invalidate {
                drop(owner);
                let resumed = store.claim(&id, false).unwrap();
                assert_eq!(resumed.checkpoint.unwrap().offset, 40);
            } else {
                cancelled.store(false, Ordering::Release);
                let mut cp = checkpoint(&owner, "transferring");
                cp.offset = 60;
                owner.checkpoint(cp).unwrap();
                assert_eq!(owner.checkpoint.unwrap().offset, 60);
            }
        }
    }
    #[test]
    fn abandon_ignores_explicit_cancel_but_never_ignores_connection_exit() {
        let (_dir, store, context) = fixture();
        let mut owner = sealed(&store, &context);
        owner
            .checkpoint(checkpoint(&owner, "transferring"))
            .unwrap();
        let before = persisted(&owner);
        let (policy, alive, cancelled) = cancellation();
        owner.set_cancellation(policy);
        cancelled.store(true, Ordering::Release);
        alive.store(false, Ordering::Release);
        assert!(wait_cancelled(&owner.abandon().unwrap_err()));
        assert!(!owner.poisoned && !owner.record.retired);
        assert_eq!(persisted(&owner), before);
        alive.store(true, Ordering::Release);
        owner.abandon().unwrap();
        assert!(owner.record.retired);
        assert_eq!(owner.record.state, "abandoned");
    }
    #[test]
    fn controlled_initial_creation_cancels_without_publishing_a_record() {
        let (_dir, store, context) = fixture();
        let held = store.lock().unwrap();
        let (policy, alive, _cancelled) = cancellation();
        let blocked = Arc::new(std::sync::Barrier::new(2));
        *store.writer_blocked.lock().unwrap() = Some(blocked.clone());
        let creator = store.clone();
        let worker = std::thread::spawn(move || {
            creator.create_controlled(&context, "cancelled create".into(), roots(), Some(policy))
        });
        blocked.wait();
        alive.store(false, Ordering::Release);
        let result = worker.join().unwrap();
        assert!(wait_cancelled(&result.err().unwrap()));
        assert!(store.scan().heads.is_empty());
        assert!(!fs::read_dir(&store.root).unwrap().any(|entry| entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".staging-")));
        drop(held);
    }
    #[test]
    fn unbound_abandon_busy_does_not_poison_or_change_qualification_and_retries() {
        for reuse in [true, false] {
            let (_dir, store, context) = fixture();
            let mut owner = sealed(&store, &context);
            owner
                .checkpoint(checkpoint(&owner, "transferring"))
                .unwrap();
            let before = persisted(&owner);
            let id = owner.record.id.clone();
            let held = store.lock().unwrap();
            assert!(writer_busy(&owner.abandon().unwrap_err()));
            assert!(!owner.poisoned && !owner.record.retired);
            assert_eq!(persisted(&owner), before);
            drop(held);
            if !reuse {
                drop(owner);
                owner = store.claim(&id, false).unwrap();
            }
            owner.abandon().unwrap();
            assert!(owner.record.retired);
        }
    }
    #[test]
    fn executable_paths_must_derive_from_the_exact_recorded_root_mapping() {
        let (_dir, store, context) = fixture();
        let owner = sealed(&store, &context);
        let good = owner.plan.clone();
        assert!(good.valid(true));
        for remote in ["relative", "/target/../escape", "/elsewhere/file"] {
            let mut plan = good.clone();
            plan.roots[0].remote = remote.into();
            assert!(!plan.valid(true));
        }
        let mut plan = good.clone();
        plan.nodes[0].remote = "/elsewhere/file".into();
        assert!(!plan.valid(true));
        plan.nodes[0].initial.state = "failed".into();
        assert!(
            !plan.valid(true),
            "a retained hash must not waive authoritative path checks"
        );
        plan.nodes[0].sha256 = None;
        assert!(
            plan.valid(true),
            "a pure diagnostic remains non-executable evidence"
        );
        let mut root_only = roots();
        root_only.upload = true;
        root_only.roots[0].relative = "unexpected-upload-prefix".into();
        assert!(!root_only.valid(false));
        let mut download = good.clone();
        download.roots[0].remote = "/remote/root".into();
        download.roots[0].relative = "root".into();
        download.nodes[0].relative = "root/file".into();
        download.nodes[0].remote = "/remote/root/file".into();
        assert!(download.valid(true));
        download.nodes[0].relative = "rooted/file".into();
        assert!(
            !download.valid(true),
            "a string prefix is not a component descendant"
        );
    }
    #[test]
    fn executable_parent_remote_must_match_its_direct_child_not_just_relative_labels() {
        let (_dir, store, context) = fixture();
        let owner = sealed(&store, &context);
        let mut plan = owner.plan.clone();
        plan.nodes.insert(
            0,
            NodeSpec {
                root: 0,
                remote: "/wrong-parent".into(),
                relative: String::new(),
                kind: "directory".into(),
                parent: None,
                depth: 0,
                stamp: None,
                size: None,
                modified: None,
                sha256: None,
                initial: progress("failed", 0),
            },
        );
        plan.nodes[1].parent = Some(0);
        plan.nodes[1].depth = 1;
        assert!(!plan.valid(true));
        plan.nodes[0].remote = "/target".into();
        assert!(plan.valid(true));
    }
}
