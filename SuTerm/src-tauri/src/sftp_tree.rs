//! A single bounded, application-owned directory batch per SFTP connection.
//! The manifest contains paths and metadata, never all source file handles.
use super::*;
use crate::sftp_local::{self as local, Grant, Stamp};
use serde::Serialize;

pub(super) const ITEM_LIMIT: usize = 20_000;
const DEPTH_LIMIT: usize = 64;
const METADATA_LIMIT: usize = 32 * 1024 * 1024;
const PAGE_REQUEST_LIMIT: usize = 40_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: String,
    pub name: String,
    pub direction: String,
    pub state: String,
    pub verified: bool,
    pub version: u64,
    pub total_items: usize,
    pub completed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub bytes: u64,
    pub total_bytes: Option<u64>,
    pub current_path: Option<String>,
    pub message: String,
    pub uncertain_path: Option<String>,
    pub residual: Option<String>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detail {
    pub index: usize,
    pub path: String,
    pub kind: String,
    pub state: String,
    pub bytes: u64,
    pub total: Option<u64>,
    pub message: String,
    pub residual: Option<String>,
}
pub(super) struct Snapshot {
    pub view: View,
    pub entries: Vec<Detail>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub batch_id: String,
    pub version: u64,
    pub entries: Vec<Detail>,
    pub next: Option<usize>,
}
pub(super) fn active(state: &str) -> bool {
    matches!(state, "scanning" | "queued" | "transferring")
}
pub(super) fn status(control: &Control) -> Option<View> {
    control
        .batch
        .lock()
        .unwrap()
        .as_ref()
        .map(|s| s.lock().unwrap().view.clone())
}
pub(super) fn page(control: &Control, id: &str, cursor: usize) -> Result<Page, String> {
    let slot = control.batch.lock().map_err(|_| "批次状态不可用")?;
    let snapshot = slot
        .as_ref()
        .ok_or("目录批次不存在")?
        .lock()
        .map_err(|_| "批次状态不可用")?;
    if snapshot.view.id != id || cursor > snapshot.entries.len() {
        return Err("目录批次或分页已改变，请刷新".into());
    }
    let mut entries = Vec::new();
    let mut cost = 0;
    for entry in snapshot.entries.iter().skip(cursor).take(64) {
        let size = serde_json::to_vec(entry).map_err(|e| e.to_string())?.len();
        if !entries.is_empty() && cost + size > 64 * 1024 {
            break;
        }
        cost += size;
        entries.push(entry.clone());
    }
    let next = (cursor + entries.len() < snapshot.entries.len()).then_some(cursor + entries.len());
    Ok(Page {
        batch_id: id.into(),
        version: snapshot.view.version,
        entries,
        next,
    })
}
#[derive(Clone)]
enum Source {
    Local(Stamp),
    Remote {
        size: Option<u64>,
        modified: Option<u32>,
    },
    Directory,
    Other,
}
struct Root {
    grant: Arc<Grant>,
    remote: String,
    relative: String,
}
struct Node {
    root: usize,
    remote: String,
    relative: String,
    kind: String,
    parent: Option<usize>,
    depth: usize,
    source: Source,
}
enum Scanning {
    Local {
        index: usize,
        _parent: local::Parent,
        entries: cap_std::fs::ReadDir,
    },
    Remote {
        index: usize,
        handle: Handle,
        pending: VecDeque<Result<Entry, String>>,
        seen: HashSet<String>,
        idle: usize,
        eof: bool,
    },
}
pub(super) struct Batch {
    pub shared: Arc<Mutex<Snapshot>>,
    roots: Vec<Root>,
    nodes: Vec<Node>,
    directories: VecDeque<usize>,
    scanning: Option<Scanning>,
    budget: usize,
    pages: usize,
    next: usize,
    waiting: Option<usize>,
    local_names: HashSet<String>,
    upload: bool,
    journal: Option<crate::sftp_journal::Ticket>,
    context: Option<crate::sftp_journal::Context>,
    journal_error: Option<String>,
}
fn brief(mut value: String) -> String {
    if value.len() > 512 {
        let mut end = 512;
        while !value.is_char_boundary(end) {
            end -= 1;
        }
        value.truncate(end);
    }
    value
}
fn security(message: &str) -> bool {
    message.contains("父链")
        || message.contains("重解析")
        || message.contains("授权")
        || message.contains("安全阻断")
}
impl Batch {
    fn new(roots: Vec<Root>, upload: bool) -> Self {
        let name = roots
            .iter()
            .map(|r| protocol::filename(&r.remote))
            .take(3)
            .collect::<Vec<_>>()
            .join("、");
        Self {
            shared: Arc::new(Mutex::new(Snapshot {
                view: View {
                    id: unique(),
                    name: brief(name),
                    direction: if upload { "upload" } else { "download" }.into(),
                    state: "scanning".into(),
                    verified: false,
                    version: 1,
                    total_items: 0,
                    completed: 0,
                    skipped: 0,
                    failed: 0,
                    bytes: 0,
                    total_bytes: Some(0),
                    current_path: None,
                    message: "正在扫描；扫描完成前不写入目标".into(),
                    uncertain_path: None,
                    residual: None,
                },
                entries: Vec::new(),
            })),
            roots,
            nodes: Vec::new(),
            directories: VecDeque::new(),
            scanning: None,
            budget: 0,
            pages: 0,
            next: 0,
            waiting: None,
            local_names: HashSet::new(),
            upload,
            journal: None,
            context: None,
            journal_error: None,
        }
    }
    pub fn upload(paths: Vec<PathBuf>, directory: String) -> Result<Self, String> {
        if paths.is_empty() || paths.len() > 64 {
            return Err("请选择1至64个真实目录".into());
        }
        let mut roots = Vec::new();
        let mut names = HashSet::new();
        for path in paths {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("目录名称不是有效UTF-8")?;
            let remote = protocol::join(&directory, name)?;
            if !names.insert(remote.clone()) {
                return Err("所选根目录同名，请分批传输".into());
            }
            roots.push(Root {
                grant: Arc::new(Grant::open(path).map_err(|e| e.to_string())?),
                remote,
                relative: String::new(),
            });
        }
        Ok(Self::new(roots, true))
    }
    pub fn download(paths: Vec<String>, destination: PathBuf) -> Result<Self, String> {
        if paths.is_empty() || paths.len() > 64 {
            return Err("请选择1至64个文件或目录".into());
        }
        let grant = Arc::new(Grant::open(destination).map_err(|e| e.to_string())?);
        let mut roots = Vec::new();
        let mut seen = HashSet::new();
        for remote in paths {
            protocol::path(&remote)?;
            if !remote.starts_with('/')
                || remote == "/"
                || remote.split('/').any(|v| v == "." || v == "..")
            {
                return Err("请选择具体远端绝对路径".into());
            }
            let relative = protocol::filename(&remote).to_string();
            protocol::name(&relative)?;
            if !seen.insert(remote.clone()) {
                return Err("不能重复选择同一条目".into());
            }
            roots.push(Root {
                grant: grant.clone(),
                remote,
                relative,
            });
        }
        Ok(Self::new(roots, false))
    }
    fn state(&self) -> String {
        self.shared.lock().unwrap().view.state.clone()
    }
    pub(super) fn stop(&mut self, state: &str, message: String, path: Option<String>) {
        if message.contains("可靠记录") {
            self.journal_error = Some(message.clone());
        }
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.state = state.into();
        snapshot.view.message = brief(message);
        snapshot.view.current_path = None;
        if state == "uncertain" {
            snapshot.view.uncertain_path = path;
        }
        for entry in &mut snapshot.entries {
            if matches!(
                entry.state.as_str(),
                "scanned" | "queued" | "transferring" | "completing"
            ) {
                entry.state = if state == "cancelled" {
                    "cancelled"
                } else {
                    "paused"
                }
                .into();
            }
        }
        snapshot.view.version += 1;
        drop(snapshot);
        self.sync_journal();
    }
    fn sync_journal(&mut self) {
        let v = self.shared.lock().unwrap().view.clone();
        if let Some(ticket) = self.journal.as_mut() {
            if let Err(e) = ticket.summary(
                &v.state,
                v.completed,
                v.failed,
                v.skipped,
                v.total_items,
                &v.message,
                v.residual.clone(),
            ) {
                self.journal_error = Some(e);
            }
        }
    }
    pub(super) fn journal_failure(&self) -> Option<String> {
        self.journal_error.clone()
    }
    fn start_journal(&mut self, context: crate::sftp_journal::Context) -> Result<(), String> {
        let id = self.shared.lock().unwrap().view.id.clone();
        let local = self
            .roots
            .iter()
            .map(|r| r.grant.label.join(&r.relative).display().to_string())
            .collect::<Vec<_>>()
            .join("\n");
        let remote = self
            .roots
            .iter()
            .map(|r| r.remote.clone())
            .collect::<Vec<_>>()
            .join("\n");
        let roots = self
            .roots
            .iter()
            .map(|r| {
                let local = r.grant.label.join(&r.relative).display().to_string();
                crate::sftp_journal::RootPair {
                    source: if self.upload {
                        local.clone()
                    } else {
                        r.remote.clone()
                    },
                    destination: if self.upload { r.remote.clone() } else { local },
                }
            })
            .collect();
        let ticket = context.begin_full(
            if self.upload {
                "batchUpload"
            } else {
                "batchDownload"
            },
            None,
            Some(&id),
            Some(if self.upload {
                local.clone()
            } else {
                remote.clone()
            }),
            Some(if self.upload { remote } else { local }),
            false,
            roots,
        )?;
        self.journal = Some(ticket);
        self.context = Some(context);
        Ok(())
    }
    fn record_detail(
        &mut self,
        index: usize,
        state: &str,
        message: &str,
        residual: Option<String>,
    ) {
        if matches!(state, "failed" | "uncertain") && self.nodes.get(index).is_some() {
            if let Some(context) = &self.context {
                let node = &self.nodes[index];
                let local = self.roots[node.root]
                    .grant
                    .label
                    .join(&node.relative)
                    .display()
                    .to_string();
                let id = self.shared.lock().unwrap().view.id.clone();
                let result = context
                    .begin(
                        if self.upload { "upload" } else { "download" },
                        None,
                        Some(&id),
                        Some(if self.upload {
                            local.clone()
                        } else {
                            node.remote.clone()
                        }),
                        Some(if self.upload {
                            node.remote.clone()
                        } else {
                            local
                        }),
                    )
                    .and_then(|mut t| t.finish(state, message, residual));
                if let Err(e) = result {
                    self.journal_error = Some(e);
                }
            }
        }
    }
    pub fn protects(&self, path: &str) -> bool {
        active(&self.state()) && self.roots.iter().any(|root| overlaps(path, &root.remote))
    }
    pub(super) fn conflicts(&self, path: &str) -> bool {
        self.roots.iter().any(|root| overlaps(path, &root.remote))
    }
    fn add(
        &mut self,
        root: usize,
        remote: String,
        relative: String,
        parent: Option<usize>,
        depth: usize,
        kind: String,
        source: Source,
        error: Option<String>,
    ) -> Result<(), String> {
        protocol::path(&remote)
            .map_err(|message| format!("扫描路径超过支持范围，目标未写入：{message}"))?;
        let cost = 1536 + remote.len() * 4 + relative.len() * 4;
        if self.nodes.len() >= ITEM_LIMIT
            || depth > DEPTH_LIMIT
            || self
                .budget
                .checked_add(cost)
                .is_none_or(|n| n > METADATA_LIMIT)
        {
            return Err("扫描超过20000条目、深度64或32MiB元数据预算，目标未写入".into());
        }
        self.budget += cost;
        let index = self.nodes.len();
        let mut state = if error.is_some() {
            "failed"
        } else if kind == "symlink" || kind == "unknown" {
            "skipped"
        } else {
            "scanned"
        };
        let mut message = error.unwrap_or_else(|| {
            if state == "skipped" {
                "不跟随或复制链接、重解析点及特殊文件".into()
            } else {
                String::new()
            }
        });
        if !self.upload && state == "scanned" {
            if let Err(e) = Grant::components(&relative) {
                state = "failed";
                message = e.to_string();
            } else if !self.local_names.insert(relative.to_uppercase()) {
                state = "failed";
                message = "Windows名称映射冲突，未改名或覆盖".into();
            }
        }
        let total = match &source {
            Source::Local(stamp) => Some(stamp_size(stamp)),
            Source::Remote { size, .. } => *size,
            _ => None,
        };
        self.nodes.push(Node {
            root,
            remote: remote.clone(),
            relative,
            kind: kind.clone(),
            parent,
            depth,
            source,
        });
        if state == "scanned" && kind == "directory" {
            self.directories.push_back(index);
        }
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.entries.push(Detail {
            index,
            path: remote,
            kind,
            state: state.into(),
            bytes: 0,
            total,
            message: brief(message),
            residual: None,
        });
        snapshot.view.total_items += 1;
        snapshot.view.failed += usize::from(state == "failed");
        snapshot.view.skipped += usize::from(state == "skipped");
        if state == "scanned" && snapshot.entries[index].kind == "file" {
            snapshot.view.total_bytes = snapshot
                .view
                .total_bytes
                .and_then(|n| total.and_then(|t| n.checked_add(t)));
        }
        snapshot.view.version += 1;
        let detail_message = snapshot.entries[index].message.clone();
        drop(snapshot);
        if state == "failed" {
            self.record_detail(index, state, &detail_message, None);
        }
        Ok(())
    }
    fn classify(
        &mut self,
        protocol: &mut Protocol<File, File>,
        root: usize,
        remote: String,
        relative: String,
        parent: Option<usize>,
        depth: usize,
    ) -> Result<(), String> {
        if self.upload {
            let metadata = self.roots[root].grant.metadata(&relative);
            let (kind, source, error) = match metadata {
                Ok(meta) => {
                    if local::linked(&meta) {
                        (
                            "symlink",
                            Source::Other,
                            (parent.is_none()).then(|| "所选根是链接，已拒绝".into()),
                        )
                    } else if meta.is_dir() {
                        ("directory", Source::Directory, None)
                    } else if meta.is_file() {
                        ("file", Source::Local(Stamp::of(&meta)), None)
                    } else {
                        ("unknown", Source::Other, None)
                    }
                }
                Err(e) => ("unknown", Source::Other, Some(e.to_string())),
            };
            self.add(
                root,
                remote,
                relative,
                parent,
                depth,
                kind.into(),
                source,
                error,
            )
        } else {
            let (kind, source, error) = match protocol.lstat(&remote) {
                Ok(attrs) => {
                    let kind = protocol::kind(&attrs);
                    let source = if kind == "file" {
                        Source::Remote {
                            size: attrs.get_size(),
                            modified: attrs.get_time().map(|(_, m)| m.into_raw()),
                        }
                    } else if kind == "directory" {
                        Source::Directory
                    } else {
                        Source::Other
                    };
                    (
                        kind,
                        source,
                        (kind == "symlink" && parent.is_none())
                            .then(|| "所选根是链接，已拒绝".into()),
                    )
                }
                Err(e) => ("unknown", Source::Other, Some(e)),
            };
            self.add(
                root,
                remote,
                relative,
                parent,
                depth,
                kind.into(),
                source,
                error,
            )
        }
    }
    fn scan_step(&mut self, protocol: &mut Protocol<File, File>) -> Result<(), String> {
        if self.nodes.len() < self.roots.len() {
            let root = self.nodes.len();
            return self.classify(
                protocol,
                root,
                self.roots[root].remote.clone(),
                self.roots[root].relative.clone(),
                None,
                0,
            );
        }
        if let Some(mut scanning) = self.scanning.take() {
            let index = match &scanning {
                Scanning::Local { index, .. } | Scanning::Remote { index, .. } => *index,
            };
            let result = self.scan_open(protocol, &mut scanning);
            match result {
                Ok(true) => {
                    self.scanning = Some(scanning);
                    return Ok(());
                }
                result => {
                    if let Scanning::Remote { handle, .. } = scanning {
                        if !protocol.broken {
                            close_handle(protocol, handle)?;
                        }
                    }
                    if let Err(message) = result {
                        if protocol.broken
                            || security(&message)
                            || message.contains("预算")
                            || message.contains("目标未写入")
                        {
                            return Err(message);
                        }
                        self.record_detail(index, "failed", &message, None);
                        self.result(index, "failed", message, 0, None);
                    }
                    return Ok(());
                }
            }
        }
        if let Some(index) = self.directories.pop_front() {
            let node = &self.nodes[index];
            let opened = if self.upload {
                self.roots[node.root]
                    .grant
                    .directory(&node.relative)
                    .and_then(|parent| {
                        parent.dir.entries().map(|entries| Scanning::Local {
                            index,
                            _parent: parent,
                            entries,
                        })
                    })
                    .map_err(|e| e.to_string())
            } else {
                remote_parents(protocol, &node.remote)
                    .and_then(|_| protocol.opendir(&node.remote))
                    .map(|handle| Scanning::Remote {
                        index,
                        handle,
                        pending: VecDeque::new(),
                        seen: HashSet::new(),
                        idle: 0,
                        eof: false,
                    })
            };
            match opened {
                Ok(opened) => self.scanning = Some(opened),
                Err(message) => {
                    if protocol.broken || security(&message) {
                        return Err(message);
                    }
                    self.record_detail(index, "failed", &message, None);
                    self.result(index, "failed", message, 0, None);
                }
            }
        } else {
            let mut s = self.shared.lock().unwrap();
            s.view.state = "queued".into();
            s.view.message = "扫描完成；同名目录合并，同名文件跳过".into();
            s.view.version += 1;
        }
        Ok(())
    }
    fn scan_open(
        &mut self,
        protocol: &mut Protocol<File, File>,
        scanning: &mut Scanning,
    ) -> Result<bool, String> {
        match scanning {
            Scanning::Local { index, entries, .. } => {
                let index = *index;
                let Some(entry) = entries.next() else {
                    return Ok(false);
                };
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(error) => {
                        let node = &self.nodes[index];
                        self.add(
                            node.root,
                            format!("{}/<读取错误 #{}>", node.remote, self.nodes.len()),
                            String::new(),
                            Some(index),
                            node.depth + 1,
                            "unknown".into(),
                            Source::Other,
                            Some(error.to_string()),
                        )?;
                        return Err("本地目录读取未完整完成，已跳过子树".into());
                    }
                };
                let name = entry.file_name();
                let Some(name) = name.to_str() else {
                    let node = &self.nodes[index];
                    self.add(
                        node.root,
                        format!("{}/<不支持的名称 #{}>", node.remote, self.nodes.len()),
                        String::new(),
                        Some(index),
                        node.depth + 1,
                        "unknown".into(),
                        Source::Other,
                        Some("本地名称不是UTF-8，无法传输".into()),
                    )?;
                    return Ok(true);
                };
                let node = &self.nodes[index];
                self.classify(
                    protocol,
                    node.root,
                    protocol::join(&node.remote, name)?,
                    relative_join(&node.relative, name),
                    Some(index),
                    node.depth + 1,
                )?;
            }
            Scanning::Remote {
                index,
                handle,
                pending,
                seen,
                idle,
                eof,
            } => {
                let index = *index;
                if let Some(entry) = pending.pop_front() {
                    match entry {
                        Ok(entry) => {
                            if !seen.insert(entry.name.clone()) {
                                return Err(
                                    "安全阻断：远端目录返回重复条目，扫描停止且目标未写入".into()
                                );
                            }
                            let node = &self.nodes[index];
                            self.classify(
                                protocol,
                                node.root,
                                protocol::join(&node.remote, &entry.name)?,
                                relative_join(&node.relative, &entry.name),
                                Some(index),
                                node.depth + 1,
                            )?;
                        }
                        Err(message) => {
                            if security(&message) {
                                return Err(message);
                            }
                            let node = &self.nodes[index];
                            self.add(
                                node.root,
                                format!("{}/<不支持的名称 #{}>", node.remote, self.nodes.len()),
                                String::new(),
                                Some(index),
                                node.depth + 1,
                                "unknown".into(),
                                Source::Other,
                                Some(message),
                            )?;
                        }
                    }
                } else if *eof {
                    return Ok(false);
                } else {
                    self.pages += 1;
                    if self.pages > PAGE_REQUEST_LIMIT {
                        return Err("扫描目录请求超过预算，目标未写入".into());
                    }
                    let page = protocol.readdir_page(handle)?;
                    *eof = page.eof;
                    if page.entries.is_empty() && !*eof {
                        *idle += 1;
                        if *idle >= 16 {
                            return Err("扫描目录连续16页无进展，目标未写入".into());
                        }
                    } else {
                        *idle = 0;
                    }
                    *pending = page.entries;
                }
            }
        }
        Ok(true)
    }
    fn result(
        &mut self,
        index: usize,
        state: &str,
        message: String,
        bytes: u64,
        residual: Option<String>,
    ) {
        if message.contains("可靠记录") {
            self.journal_error = Some(message.clone());
        }
        let mut snapshot = self.shared.lock().unwrap();
        let old = snapshot.entries[index].state.clone();
        let old_bytes = snapshot.entries[index].bytes;
        if old == "failed" {
            snapshot.view.failed = snapshot.view.failed.saturating_sub(1);
        } else if old == "skipped" {
            snapshot.view.skipped = snapshot.view.skipped.saturating_sub(1);
        } else if old == "completed" {
            snapshot.view.completed = snapshot.view.completed.saturating_sub(1);
        }
        snapshot.view.failed += usize::from(state == "failed");
        snapshot.view.skipped += usize::from(state == "skipped");
        snapshot.view.completed += usize::from(state == "completed");
        snapshot.view.bytes = snapshot
            .view
            .bytes
            .saturating_sub(old_bytes)
            .saturating_add(bytes);
        let entry = &mut snapshot.entries[index];
        entry.state = state.into();
        entry.message = brief(message);
        entry.bytes = bytes;
        entry.residual = residual.clone();
        if residual.is_some() {
            snapshot.view.residual = residual;
        }
        snapshot.view.version += 1;
        drop(snapshot);
        self.sync_journal();
    }
    fn execution_step(
        &mut self,
        protocol: &mut Protocol<File, File>,
        job: &Job,
        control: &Control,
    ) -> Result<Option<Task>, String> {
        if self.waiting.is_some() {
            return Ok(None);
        }
        if self.next == self.nodes.len() {
            let mut snapshot = self.shared.lock().unwrap();
            snapshot.view.state = if snapshot.view.failed > 0 {
                "partial"
            } else {
                "completed"
            }
            .into();
            snapshot.view.current_path = None;
            snapshot.view.message = "批次结束；已完成项目及目录予以保留".into();
            snapshot.view.version += 1;
            drop(snapshot);
            self.sync_journal();
            return Ok(None);
        }
        let index = self.next;
        self.next += 1;
        let node = &self.nodes[index];
        let initial = self.shared.lock().unwrap().entries[index].state.clone();
        if initial != "scanned" {
            return Ok(None);
        }
        if node
            .parent
            .is_some_and(|p| self.shared.lock().unwrap().entries[p].state != "completed")
        {
            self.result(
                index,
                "skipped",
                "父目录未成功，已跳过此子树".into(),
                0,
                None,
            );
            return Ok(None);
        }
        {
            let mut s = self.shared.lock().unwrap();
            s.view.state = "transferring".into();
            s.view.current_path = Some(node.remote.clone());
            s.view.version += 1;
        }
        let mut mutation_sent = false;
        let mut directory_ticket = None;
        let result = (|| -> Result<Option<Task>, String> {
            remote_parents(protocol, &node.remote)?;
            if node.kind == "directory" {
                let _source = if self.upload {
                    Some(
                        self.roots[node.root]
                            .grant
                            .directory(&node.relative)
                            .map_err(|e| e.to_string())?,
                    )
                } else {
                    None
                };
                if self.upload {
                    match protocol.lstat_optional(&node.remote)? {
                        Some(attrs) if protocol::kind(&attrs) == "directory" => {}
                        Some(attrs) if protocol::kind(&attrs) == "symlink" => {
                            return Err("安全阻断：目标目录是链接".into())
                        }
                        Some(_) => return Err("类型冲突：目录目标已被文件占用".into()),
                        None => {
                            let mut t = self.context.as_ref().ok_or("可靠记录缺失")?.begin(
                                "mkdir",
                                None,
                                Some(&self.shared.lock().unwrap().view.id),
                                Some(node.remote.clone()),
                                None,
                            )?;
                            t.phase("mutationIntent", None)?;
                            directory_ticket = Some(t);
                            ensure_modification_allowed(job, control)?;
                            if control.batch_cancelled.load(Ordering::Acquire) {
                                return Err("批次已取消，目录未修改".into());
                            }
                            mutation_sent = true;
                            protocol.mkdir(&node.remote)?;
                        }
                    }
                } else {
                    let attrs = protocol.lstat(&node.remote)?;
                    if protocol::kind(&attrs) != "directory" {
                        return Err("安全阻断：源目录类型已改变".into());
                    }
                    self.roots[node.root]
                        .grant
                        .create_directory_recorded(&node.relative, |candidate| {
                            let mut t = self
                                .context
                                .as_ref()
                                .ok_or_else(|| std::io::Error::other("可靠记录缺失"))?
                                .begin(
                                    "mkdir",
                                    None,
                                    Some(&self.shared.lock().unwrap().view.id),
                                    Some(node.remote.clone()),
                                    Some(candidate.into()),
                                )
                                .map_err(std::io::Error::other)?;
                            t.phase("mutationIntent", None)
                                .map_err(std::io::Error::other)?;
                            directory_ticket = Some(t);
                            ensure_modification_allowed(job, control)
                                .map_err(std::io::Error::other)?;
                            if control.batch_cancelled.load(Ordering::Acquire) {
                                return Err(std::io::Error::other("批次已取消，目录未修改"));
                            }
                            Ok(())
                        })
                        .map_err(|e| e.to_string())?;
                }
                return Ok(None);
            }
            let local = if self.upload {
                if let Some(attrs) = protocol.lstat_optional(&node.remote)? {
                    if protocol::kind(&attrs) == "symlink" {
                        return Err("安全阻断：目标是链接".into());
                    }
                    return Err("跳过：同名目标已存在，未覆盖".into());
                }
                let Source::Local(stamp) = &node.source else {
                    return Err("本地源元数据不可用".into());
                };
                Local::TreeUpload {
                    grant: self.roots[node.root].grant.clone(),
                    relative: node.relative.clone(),
                    stamp: stamp.clone(),
                }
            } else {
                let attrs = protocol.lstat(&node.remote)?;
                if protocol::kind(&attrs) != "file" {
                    return Err("安全阻断：源文件变为链接或其他类型".into());
                }
                if let Source::Remote { size, modified } = &node.source {
                    if *size != attrs.get_size()
                        || *modified != attrs.get_time().map(|(_, m)| m.into_raw())
                    {
                        return Err("远端源文件在扫描后已改变".into());
                    }
                }
                match self.roots[node.root].grant.metadata(&node.relative) {
                    Ok(meta) if local::linked(&meta) => {
                        return Err("安全阻断：本地目标是链接或重解析点".into())
                    }
                    Ok(_) => return Err("跳过：同名本地目标已存在，未覆盖".into()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.to_string()),
                }
                Local::TreeDownload {
                    grant: self.roots[node.root].grant.clone(),
                    relative: node.relative.clone(),
                    size: attrs.get_size(),
                    modified: attrs.get_time().map(|(_, m)| m.into_raw()),
                }
            };
            let total = self.shared.lock().unwrap().entries[index].total;
            let mut task = Task::new(
                node.remote.clone(),
                if self.upload { "upload" } else { "download" },
                local,
                total,
            );
            task.batch = Some(index);
            task.batch_id = Some(self.shared.lock().unwrap().view.id.clone());
            task.start_journal(self.context.as_ref().ok_or("可靠记录缺失")?)?;
            Ok(Some(task))
        })();
        if let Some(mut ticket) = directory_ticket {
            let state = if result.is_ok() {
                "completed"
            } else if protocol.broken && mutation_sent {
                "uncertain"
            } else {
                "failed"
            };
            if let Err(e) = ticket.finish(
                state,
                result
                    .as_ref()
                    .err()
                    .map(String::as_str)
                    .unwrap_or("目录已创建"),
                None,
            ) {
                self.journal_error = Some(e);
            }
        }
        match result {
            Ok(Some(task)) => {
                self.waiting = Some(index);
                Ok(Some(task))
            }
            Ok(None) => {
                self.result(index, "completed", String::new(), 0, None);
                Ok(None)
            }
            Err(message) => {
                if protocol.broken {
                    let uncertain = mutation_sent;
                    self.result(
                        index,
                        if uncertain { "uncertain" } else { "failed" },
                        message.clone(),
                        0,
                        None,
                    );
                    self.stop(
                        if uncertain { "uncertain" } else { "paused" },
                        message,
                        Some(self.nodes[index].remote.clone()),
                    );
                    return Ok(None);
                }
                if security(&message) {
                    return Err(message);
                }
                let state = if message.starts_with("跳过：")
                    || message.contains("类型冲突")
                    || message.contains("其他类型占用")
                {
                    "skipped"
                } else {
                    "failed"
                };
                self.result(index, state, message, 0, None);
                let message = self.shared.lock().unwrap().entries[index].message.clone();
                self.record_detail(index, state, &message, None);
                Ok(None)
            }
        }
    }
    pub fn finish(&mut self, mut task: Task) {
        if task.view.message.contains("可靠记录") {
            self.journal_error = Some(task.view.message.clone());
        }
        if let Some(ticket) = task.journal.as_mut() {
            if let Err(e) = ticket.finish(
                &task.view.state,
                &task.view.message,
                task.view.residual.clone(),
            ) {
                self.journal_error = Some(e);
            }
        }
        let index = task.batch.unwrap();
        self.waiting = None;
        self.result(
            index,
            &task.view.state,
            task.view.message.clone(),
            task.view.bytes,
            task.view.residual.clone(),
        );
        if task.view.state == "uncertain" {
            self.stop("uncertain", task.view.message, Some(task.view.path));
        } else if security(&task.view.message) {
            self.stop("failed", task.view.message, None);
        }
    }
    fn close_scan(&mut self, protocol: &mut Protocol<File, File>) {
        if let Some(Scanning::Remote { handle, .. }) = self.scanning.take() {
            if !protocol.broken {
                let _ = close_handle(protocol, handle);
            }
        }
    }
}
fn stamp_size(stamp: &Stamp) -> u64 {
    stamp.size()
}
fn relative_join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    }
}
fn overlaps(a: &str, b: &str) -> bool {
    a == b
        || a.starts_with(&format!("{}/", b.trim_end_matches('/')))
        || b.starts_with(&format!("{}/", a.trim_end_matches('/')))
}
pub(super) fn close_handle(
    protocol: &mut Protocol<File, File>,
    handle: Handle,
) -> Result<(), String> {
    protocol.close(handle).map_err(|message| {
        // A non-success CLOSE does not establish that the remote handle was
        // released. Seal this connection so unknown handles cannot accumulate
        // over thousands of manifest entries or subsequent batches.
        protocol.broken = true;
        format!("目录批次句柄未确认关闭，连接已停止：{message}")
    })
}
pub(super) fn remote_parents(
    protocol: &mut Protocol<File, File>,
    path: &str,
) -> Result<(), String> {
    let mut prefix = String::new();
    for component in protocol::parent(path).split('/').filter(|p| !p.is_empty()) {
        protocol::name(component)?;
        if component == "." || component == ".." {
            return Err("安全阻断：远端父链组件无效".into());
        }
        prefix.push('/');
        prefix.push_str(component);
        let attrs = protocol.lstat(&prefix)?;
        if protocol::kind(&attrs) != "directory" {
            return Err(format!("安全阻断：远端父链不是实际目录：{prefix}"));
        }
    }
    Ok(())
}
impl Actor<'_> {
    pub(super) fn tree_step(&mut self) {
        let Some(mut batch) = self.tree.take() else {
            return;
        };
        let state = batch.state();
        if !active(&state) {
            self.control.release_batch(&batch.shared);
            return;
        }
        if self.control.batch_cancelled.load(Ordering::Acquire) {
            if let Some(mut file) = self.active.take() {
                if file.task.batch.is_some() {
                    file.task.view.state = "cancelled".into();
                    self.cleanup(&mut file);
                    batch.finish(file.task);
                } else {
                    self.active = Some(file);
                }
            }
            batch.close_scan(&mut self.protocol);
            batch.stop(
                "cancelled",
                "批次已取消，已完成文件及已创建目录保留".into(),
                None,
            );
        } else {
            let result = if state == "scanning" {
                batch.scan_step(&mut self.protocol).map(|_| None)
            } else if self.active.is_none() && self.queue.is_empty() {
                batch.execution_step(&mut self.protocol, self.job, &self.control)
            } else {
                Ok(None)
            };
            match result {
                Ok(Some(task)) => match self.begin(task) {
                    Ok(file) => self.active = Some(file),
                    Err((mut task, error)) => {
                        task.view.state = "failed".into();
                        task.view.message = error;
                        batch.finish(task);
                    }
                },
                Ok(None) => {}
                Err(message) => {
                    batch.close_scan(&mut self.protocol);
                    batch.stop("failed", message, None);
                }
            }
        }
        if let Some(error) = batch.journal_error.clone() {
            self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
            batch.stop("paused", error, None);
        }
        if self.protocol.broken && active(&batch.state()) {
            batch.close_scan(&mut self.protocol);
            batch.stop(
                "paused",
                "连接已断开；重新选择目录，不会自动恢复".into(),
                None,
            );
        }
        if !active(&batch.state()) {
            self.control.release_batch(&batch.shared);
        } else {
            self.tree = Some(batch);
        }
    }
    pub(super) fn stop_tree(&mut self) {
        if let Some(mut batch) = self.tree.take() {
            batch.close_scan(&mut self.protocol);
            if active(&batch.state()) {
                batch.stop(
                    "paused",
                    "连接已结束；重新选择目录，不会自动恢复".into(),
                    None,
                );
            }
            self.control.release_batch(&batch.shared);
        }
    }
}

pub(super) fn progress(control: &Control, index: usize, task: &TaskView) {
    let slot = control.batch.lock().unwrap();
    let Some(shared) = slot.as_ref() else {
        return;
    };
    let mut s = shared.lock().unwrap();
    if index >= s.entries.len() {
        return;
    }
    let old = s.entries[index].bytes;
    s.view.bytes = s.view.bytes.saturating_sub(old).saturating_add(task.bytes);
    s.view.current_path = Some(task.path.clone());
    let e = &mut s.entries[index];
    e.state = task.state.clone();
    e.bytes = task.bytes;
    e.total = task.total;
    e.message = brief(task.message.clone());
    e.residual = task.residual.clone();
    s.view.version += 1;
}

impl Control {
    pub(super) fn release_batch(&self, shared: &Arc<Mutex<Snapshot>>) {
        let _submission = self.submission.lock().unwrap_or_else(|e| e.into_inner());
        if self
            .batch
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, shared))
        {
            self.batch_busy.store(false, Ordering::Release);
        }
    }
    pub(super) fn cancel_batch(&self, batch_id: &str) -> Result<(), String> {
        let _submission = self.submission.lock().map_err(|_| "批次状态不可用")?;
        let slot = self.batch.lock().map_err(|_| "批次状态不可用")?;
        let snapshot = slot
            .as_ref()
            .ok_or("目录批次不存在")?
            .lock()
            .map_err(|_| "批次状态不可用")?;
        if snapshot.view.id != batch_id || !active(&snapshot.view.state) {
            return Err("目录批次已变化或结束".into());
        }
        self.batch_cancelled.store(true, Ordering::Release);
        Ok(())
    }
    pub(super) fn submit_batch(&self, mut batch: Batch) -> Result<(), String> {
        let _lock = self.submission.lock().map_err(|_| "批次提交状态不可用")?;
        self.check()?;
        if self.pause.load(Ordering::Acquire)!=0 {return Err("普通文件队列已暂停，请先继续后再启动目录批次".into());}
        if self.batch_busy.load(Ordering::Acquire)
            && status(self).is_none_or(|batch| active(&batch.state))
        {
            return Err("当前连接已有目录批次，请等待完成或取消".into());
        }
        if status(self).is_some_and(|b| b.state == "uncertain" && !b.verified) {
            return Err("请先人工核实上个目录批次的结果并明确标记已核实".into());
        }
        batch.start_journal(self.journal()?)?;
        self.batch_busy.store(true, Ordering::Release);
        self.batch_cancelled.store(false, Ordering::Release);
        let shared = batch.shared.clone();
        let previous = self.batch.lock().unwrap().replace(shared);
        if let Err(error) = self.sender.try_send(Command::Batch(batch)) {
            let mut journal_failed = false;
            let rejected = match error {
                mpsc::TrySendError::Full(v) | mpsc::TrySendError::Disconnected(v) => v,
            };
            if let Command::Batch(mut rejected) = rejected {
                rejected.stop("failed", "目录批次未提交，目标未修改".into(), None);
                journal_failed = rejected.journal_error.is_some();
            }
            *self.batch.lock().unwrap() = previous;
            self.batch_busy.store(false, Ordering::Release);
            if journal_failed {
                drop(_lock);
                self.invalidate();
            }
            return Err("目录请求队列已满或连接已结束".into());
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn sftp_upload_directories(
    state: State<'_, ToolJobs>,
    job_id: String,
    directory: String,
) -> Result<(), String> {
    protocol::path(&directory)?;
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(paths) = rfd::FileDialog::new()
            .set_title("选择上传目录（支持多选）")
            .pick_folders()
        else {
            return Ok(());
        };
        selection.0.check()?;
        selection.0.submit_batch(Batch::upload(paths, directory)?)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn sftp_download_tree(
    state: State<'_, ToolJobs>,
    job_id: String,
    paths: Vec<String>,
) -> Result<(), String> {
    if paths.is_empty() || paths.len() > 64 {
        return Err("请选择1至64个文件或目录".into());
    }
    for path in &paths {
        protocol::path(path)?;
    }
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(destination) = rfd::FileDialog::new()
            .set_title("选择目录批次下载的本地父目录")
            .pick_folder()
        else {
            return Ok(());
        };
        selection.0.check()?;
        selection
            .0
            .submit_batch(Batch::download(paths, destination)?)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn sftp_batch_status(
    state: State<'_, ToolJobs>,
    job_id: String,
) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({"batch":status(state.sftp_batch_control(&job_id)?.as_ref())}))
}
#[tauri::command]
pub fn sftp_batch_entries(
    state: State<'_, ToolJobs>,
    job_id: String,
    batch_id: String,
    cursor: usize,
) -> Result<Page, String> {
    page(
        state.sftp_batch_control(&job_id)?.as_ref(),
        &batch_id,
        cursor,
    )
}
#[tauri::command]
pub fn sftp_cancel_batch(
    state: State<'_, ToolJobs>,
    job_id: String,
    batch_id: String,
) -> Result<(), String> {
    let control = state.sftp_control(&job_id)?;
    control.cancel_batch(&batch_id)
}
pub(super) fn acknowledge(control: &Control, batch_id: &str) -> Result<(), String> {
    let slot = control.batch.lock().map_err(|_| "批次状态不可用")?;
    let mut snapshot = slot
        .as_ref()
        .ok_or("批次不存在")?
        .lock()
        .map_err(|_| "批次状态不可用")?;
    if snapshot.view.id != batch_id || snapshot.view.state != "uncertain" {
        return Err("仅可人工核实结果未确定的原批次".into());
    }
    snapshot.view.verified = true;
    snapshot.view.version += 1;
    Ok(())
}
#[tauri::command]
pub fn sftp_acknowledge_batch(
    state: State<'_, ToolJobs>,
    job_id: String,
    batch_id: String,
) -> Result<(), String> {
    acknowledge(state.sftp_batch_control(&job_id)?.as_ref(), &batch_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn record_failure_is_fatal_even_when_terminal_retry_succeeds() {
        let mut b = Batch::new(Vec::new(), true);
        item(&mut b, "/file", 0, false).unwrap();
        let mut task = Task::new(
            "/file".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        task.batch = Some(0);
        task.view.state = "failed".into();
        task.view.message = "SFTP 可靠记录不可用：注入失败".into();
        b.finish(task);
        assert!(b.journal_failure().is_some());
    }
    #[test]
    fn completed_batch_accepts_replacement_before_late_slot_release() {
        let c = Control::default();
        let old = Batch::new(Vec::new(), true);
        let old_shared = old.shared.clone();
        c.submit_batch(old).unwrap();
        old_shared.lock().unwrap().view.state = "completed".into();
        let new = Batch::new(Vec::new(), true);
        let new_shared = new.shared.clone();
        c.submit_batch(new).unwrap();
        c.release_batch(&old_shared);
        assert!(c.batch_busy.load(Ordering::Acquire));
        assert!(Arc::ptr_eq(
            c.batch.lock().unwrap().as_ref().unwrap(),
            &new_shared
        ));
    }
    fn item(batch: &mut Batch, path: &str, depth: usize, error: bool) -> Result<(), String> {
        batch.add(
            0,
            path.into(),
            path.trim_start_matches('/').into(),
            None,
            depth,
            "file".into(),
            Source::Other,
            error.then(|| "ordinary failure".into()),
        )
    }
    #[test]
    fn scan_limits_count_errors_and_reject_before_executing() {
        let mut batch = Batch::new(Vec::new(), true);
        for index in 0..ITEM_LIMIT {
            item(&mut batch, &format!("/e{index}"), 0, true).unwrap();
        }
        assert!(item(&mut batch, "/overflow", 0, false).is_err());
        assert_eq!(batch.shared.lock().unwrap().view.failed, ITEM_LIMIT);
        assert_eq!(batch.next, 0);
        assert!(item(
            &mut Batch::new(Vec::new(), true),
            "/deep",
            DEPTH_LIMIT + 1,
            false
        )
        .is_err());
        let mut batch = Batch::new(Vec::new(), true);
        batch.budget = METADATA_LIMIT;
        assert!(item(&mut batch, "/metadata", 0, false).is_err());
        assert!(batch.nodes.is_empty());
    }
    #[test]
    fn windows_collisions_and_variable_page_cursors_are_explicit() {
        let mut batch = Batch::new(Vec::new(), false);
        item(&mut batch, "/A", 0, false).unwrap();
        item(&mut batch, "/a", 0, false).unwrap();
        assert_eq!(batch.shared.lock().unwrap().entries[1].state, "failed");
        item(&mut batch, "/bad:name", 0, false).unwrap();
        assert_eq!(batch.shared.lock().unwrap().view.failed, 2);
        for index in 0..100 {
            item(
                &mut batch,
                &format!("/{}-{index}", "x".repeat(4000)),
                0,
                false,
            )
            .unwrap();
        }
        let control = Control::default();
        let id = batch.shared.lock().unwrap().view.id.clone();
        *control.batch.lock().unwrap() = Some(batch.shared.clone());
        let first = page(&control, &id, 0).unwrap();
        assert!(first.entries.len() < 64);
        let second = page(&control, &id, first.next.unwrap()).unwrap();
        assert_eq!(second.entries[0].index, first.entries.len());
        assert!(second.next.is_some());
        assert!(page(&control, "stale", 0).is_err());
    }
    #[test]
    fn terminal_old_batch_cannot_release_new_pending_batch() {
        let control = Control::default();
        let old = Batch::new(Vec::new(), true);
        let old_shared = old.shared.clone();
        control.submit_batch(old).unwrap();
        old_shared.lock().unwrap().view.state = "completed".into();
        control.release_batch(&old_shared);
        let new = Batch::new(Vec::new(), true);
        let new_shared = new.shared.clone();
        control.submit_batch(new).unwrap();
        control.release_batch(&old_shared);
        assert!(control.batch_busy.load(Ordering::Acquire));
        assert!(Arc::ptr_eq(
            control.batch.lock().unwrap().as_ref().unwrap(),
            &new_shared
        ));
        assert!(control.submit_batch(Batch::new(Vec::new(), true)).is_err());
        let old_id = old_shared.lock().unwrap().view.id.clone();
        assert!(control.cancel_batch(&old_id).is_err());
        assert!(!control.batch_cancelled.load(Ordering::Acquire));
        let new_id = new_shared.lock().unwrap().view.id.clone();
        control.cancel_batch(&new_id).unwrap();
        assert!(control.batch_cancelled.load(Ordering::Acquire));
    }
    #[test]
    fn unverified_uncertain_blocks_replacement_and_ack_works_after_disconnect() {
        let control = Control::default();
        let mut batch = Batch::new(Vec::new(), true);
        let shared = batch.shared.clone();
        batch.stop("uncertain", "lost ack".into(), Some("/precise".into()));
        let id = shared.lock().unwrap().view.id.clone();
        *control.batch.lock().unwrap() = Some(shared);
        assert!(control.submit_batch(Batch::new(Vec::new(), true)).is_err());
        control.invalidate();
        assert!(acknowledge(&control, "wrong").is_err());
        acknowledge(&control, &id).unwrap();
        let view = status(&control).unwrap();
        assert!(view.verified);
        assert_eq!(view.uncertain_path.as_deref(), Some("/precise"));
    }
    #[test]
    fn protection_covers_ancestors_and_descendants_but_allows_siblings() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("A");
        std::fs::create_dir(&root).unwrap();
        let batch = Batch::upload(vec![root], "/home".into()).unwrap();
        for path in ["/home/A", "/home/A/file", "/home", "/"] {
            assert!(batch.protects(path), "{path}");
        }
        for path in ["/home/B", "/home/AB", "/else"] {
            assert!(!batch.protects(path), "{path}");
        }
    }
}
