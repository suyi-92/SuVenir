#[path = "sftp_tree.rs"]
pub(crate) mod tree;
use crate::{
    sftp_protocol::{self as protocol, Entry, Handle, Protocol},
    tool_jobs::{Job, ToolEvent, ToolJobs},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::State;

const QUEUE_LIMIT: usize = 64;
const HISTORY_LIMIT: usize = 128;
#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Ready {
        path: String,
        hardlink: bool,
        #[serde(rename = "posixRename")]
        posix_rename: bool,
    },
    Directory {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
        entries: Vec<Entry>,
        more: bool,
        append: bool,
    },
    Operation {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
        outcome: String,
        message: String,
    },
    Transfer {
        task: TaskView,
    },
    Error {
        message: String,
    },
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskView {
    pub id: String,
    pub name: String,
    pub path: String,
    pub direction: String,
    pub state: String,
    pub bytes: u64,
    pub total: Option<u64>,
    pub speed: u64,
    pub message: String,
    pub residual: Option<String>,
    pub destination_label: Option<String>,
}
#[derive(Serialize)]
pub struct TaskPage {
    pub tasks: Vec<TaskView>,
    pub operations: Vec<OperationView>,
    pub next: Option<usize>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationView {
    pub request_id: String,
    pub path: String,
    pub outcome: String,
    pub message: String,
}
#[derive(Clone)]
enum PollItem {
    Task(TaskView),
    Operation(OperationView),
}
#[derive(Default)]
struct PollSnapshot {
    generation: usize,
    items: Vec<PollItem>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    List {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
        #[serde(default)]
        more: bool,
    },
    Mkdir {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
    },
    Rename {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
        target: String,
    },
    Remove {
        #[serde(rename = "requestId")]
        request_id: String,
        path: String,
    },
    Cancel {
        #[serde(rename = "taskId")]
        task_id: String,
    },
    Retry {
        #[serde(rename = "taskId")]
        task_id: String,
        name: Option<String>,
        #[serde(default)]
        overwrite: bool,
    },
}
enum Command {
    Batch(tree::Batch),
    Action(Action),
    Files(Vec<Task>),
    DownloadDestination {
        task_id: String,
        destination: PathBuf,
        overwrite: bool,
    },
}
pub struct Control {
    sender: SyncSender<Command>,
    receiver: Mutex<Option<Receiver<Command>>>,
    alive: AtomicBool,
    selecting: AtomicBool,
    count: AtomicUsize,
    cancelled: Mutex<HashSet<String>>,
    known: Mutex<HashSet<String>>,
    snapshots: Mutex<VecDeque<TaskView>>,
    operations: Mutex<VecDeque<OperationView>>,
    poll: Mutex<PollSnapshot>,
    submission: Mutex<()>,
    batch: Mutex<Option<Arc<Mutex<tree::Snapshot>>>>,
    batch_busy: AtomicBool,
    batch_cancelled: AtomicBool,
    journal: Mutex<Option<Result<crate::sftp_journal::Context, String>>>,
}
impl Default for Control {
    fn default() -> Self {
        let (sender, receiver) = mpsc::sync_channel(32);
        Self {
            sender,
            receiver: Mutex::new(Some(receiver)),
            alive: AtomicBool::new(true),
            selecting: AtomicBool::new(false),
            count: AtomicUsize::new(0),
            cancelled: Mutex::new(HashSet::new()),
            known: Mutex::new(HashSet::new()),
            snapshots: Mutex::new(VecDeque::new()),
            operations: Mutex::new(VecDeque::new()),
            poll: Mutex::new(PollSnapshot::default()),
            submission: Mutex::new(()),
            batch: Mutex::new(None),
            batch_busy: AtomicBool::new(false),
            batch_cancelled: AtomicBool::new(false),
            journal: Mutex::new(Some({
                #[cfg(test)]
                {
                    crate::sftp_journal::Context::new(
                        crate::sftp_journal::Store::isolated(),
                        "test-job".into(),
                        crate::sftp_journal::Target {
                            port: 22,
                            ..Default::default()
                        },
                    )
                }
                #[cfg(not(test))]
                {
                    Err("SFTP 可靠记录尚未初始化".into())
                }
            })),
        }
    }
}
impl Control {
    fn record(&self, task: TaskView) {
        let mut snapshots = self.snapshots.lock().unwrap();
        if let Some(index) = snapshots.iter().position(|old| old.id == task.id) {
            snapshots.remove(index);
        }
        snapshots.push_back(task);
        while snapshots.len() > HISTORY_LIMIT + QUEUE_LIMIT + 1 {
            snapshots.pop_front();
        }
    }
    fn record_operation(&self, operation: OperationView) {
        let mut operations = self.operations.lock().unwrap();
        if let Some(index) = operations
            .iter()
            .position(|v| v.request_id == operation.request_id)
        {
            operations.remove(index);
        }
        operations.push_back(operation);
        while operations.len() > HISTORY_LIMIT {
            operations.pop_front();
        }
    }
    pub(crate) fn page(&self, cursor: usize) -> TaskPage {
        let mut poll = self.poll.lock().unwrap();
        if cursor == 0 {
            poll.generation = poll.generation.wrapping_add(1) % (1usize << 40);
            if poll.generation == 0 {
                poll.generation = 1;
            }
            poll.items = self
                .snapshots
                .lock()
                .unwrap()
                .iter()
                .cloned()
                .map(PollItem::Task)
                .chain(
                    self.operations
                        .lock()
                        .unwrap()
                        .iter()
                        .cloned()
                        .map(PollItem::Operation),
                )
                .collect();
        }
        let mut tasks = Vec::new();
        let mut operations = Vec::new();
        if cursor != 0 && cursor / 1024 != poll.generation {
            return TaskPage {
                tasks,
                operations,
                next: None,
            };
        }
        let start = if cursor == 0 { 0 } else { cursor % 1024 };
        let mut size = 0;
        let mut count = 0;
        for item in poll.items.iter().skip(start) {
            let cost = match item {
                PollItem::Task(task) => serde_json::to_vec(task),
                PollItem::Operation(operation) => serde_json::to_vec(operation),
            }
            .map_or(240 * 1024, |v| v.len());
            if count > 0 && size + cost > 240 * 1024 - 256 {
                break;
            }
            size += cost;
            count += 1;
            match item {
                PollItem::Task(task) => tasks.push(task.clone()),
                PollItem::Operation(operation) => operations.push(operation.clone()),
            }
            if count == 16 {
                break;
            }
        }
        let next =
            (start + count < poll.items.len()).then_some(poll.generation * 1024 + start + count);
        TaskPage {
            tasks,
            operations,
            next,
        }
    }
    pub(crate) fn invalidate(&self) {
        let _submission = self.submission.lock().unwrap_or_else(|e| e.into_inner());
        self.alive.store(false, Ordering::Release);
        self.journal
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
    }
    pub(crate) fn configure_journal(&self, context: Result<crate::sftp_journal::Context, String>) {
        *self.journal.lock().unwrap() = Some(context);
    }
    fn journal(&self) -> Result<crate::sftp_journal::Context, String> {
        self.journal
            .lock()
            .map_err(|_| "可靠记录状态不可用")?
            .as_ref()
            .ok_or("连接已结束")?
            .clone()
    }
    fn check(&self) -> Result<(), String> {
        if self.alive.load(Ordering::Acquire) {
            Ok(())
        } else {
            Err("连接已结束，请重新连接并选择文件；未开始的任务不会自动恢复".into())
        }
    }
    fn send(&self, command: Command) -> Result<(), String> {
        let _submission = self.submission.lock().map_err(|_| "文件请求状态不可用")?;
        self.check()?;
        self.sender
            .try_send(command)
            .map_err(|_| "文件请求队列已满或连接已结束".into())
    }
    pub(crate) fn action(&self, action: Action) -> Result<(), String> {
        self.check()?;
        let id = |value: &str| {
            if value.is_empty() || value.len() > 200 || value.contains('\0') {
                Err("请求或任务标识无效")
            } else {
                Ok(())
            }
        };
        match &action {
            Action::List {
                request_id, path, ..
            }
            | Action::Mkdir { request_id, path }
            | Action::Remove { request_id, path } => {
                id(request_id)?;
                protocol::path(path)?;
            }
            Action::Rename {
                request_id,
                path,
                target,
            } => {
                id(request_id)?;
                protocol::path(path)?;
                protocol::path(target)?;
            }
            Action::Cancel { task_id } => id(task_id)?,
            Action::Retry { task_id, name, .. } => {
                id(task_id)?;
                if let Some(name) = name {
                    protocol::name(name)?;
                }
            }
        }
        if let Action::Cancel { task_id } = &action {
            if self
                .known
                .lock()
                .map_err(|_| "任务状态不可用")?
                .contains(task_id)
            {
                self.cancelled
                    .lock()
                    .map_err(|_| "任务状态不可用")?
                    .insert(task_id.clone());
            }
            return Ok(());
        }
        self.send(Command::Action(action))
    }
    fn files(&self, mut files: Vec<Task>) -> Result<(), String> {
        let count = files.len();
        if count == 0 {
            return Ok(());
        }
        self.count
            .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n + count <= QUEUE_LIMIT).then_some(n + count)
            })
            .map_err(|_| "每条连接最多排队64个文件，请等待完成后再选择")?;
        let prepare = (|| {
            self.check()?;
            let context = self.journal()?;
            for task in &mut files {
                task.start_journal(&context)?;
            }
            Ok::<_, String>(())
        })();
        if let Err(error) = prepare {
            self.count.fetch_sub(count, Ordering::AcqRel);
            for task in &mut files {
                if let Some(ticket) = task.journal.as_mut() {
                    let _ = ticket.finish("failed", "任务未提交，目标未修改", None);
                }
            }
            self.invalidate();
            return Err(error);
        }
        let mut tickets: Vec<_> = files.iter().filter_map(|t| t.journal.clone()).collect();
        let ids: Vec<_> = files.iter().map(|t| t.view.id.clone()).collect();
        self.known.lock().unwrap().extend(ids.iter().cloned());
        for task in &files {
            self.record(task.view.clone());
        }
        if let Err(error) = self.send(Command::Files(files)) {
            let mut final_failed = false;
            for ticket in &mut tickets {
                final_failed |= ticket
                    .finish("failed", "任务未提交，目标未修改", None)
                    .is_err();
            }
            if final_failed {
                self.invalidate();
            }
            self.count.fetch_sub(count, Ordering::AcqRel);
            for id in &ids {
                self.known.lock().unwrap().remove(id);
            }
            self.snapshots
                .lock()
                .unwrap()
                .retain(|v| !ids.contains(&v.id));
            return Err(error);
        }
        Ok(())
    }
    fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled.lock().map_or(true, |set| set.contains(id))
    }
}
enum Local {
    Upload(File),
    Download(PathBuf),
    Invalid(String),
    TreeUpload {
        grant: Arc<crate::sftp_local::Grant>,
        relative: String,
        stamp: crate::sftp_local::Stamp,
    },
    TreeDownload {
        grant: Arc<crate::sftp_local::Grant>,
        relative: String,
        size: Option<u64>,
        modified: Option<u32>,
    },
}
struct Task {
    view: TaskView,
    local: Local,
    overwrite: bool,
    batch: Option<usize>,
    batch_id: Option<String>,
    source_label: Option<String>,
    journal: Option<crate::sftp_journal::Ticket>,
}
impl Task {
    fn new(path: String, direction: &str, local: Local, total: Option<u64>) -> Self {
        let destination_label = match &local {
            Local::Download(path) => Some(path.display().to_string()),
            _ => None,
        };
        Self {
            view: TaskView {
                id: unique(),
                name: protocol::filename(&path).into(),
                path,
                direction: direction.into(),
                state: "queued".into(),
                bytes: 0,
                total,
                speed: 0,
                message: String::new(),
                residual: None,
                destination_label,
            },
            local,
            overwrite: false,
            batch: None,
            batch_id: None,
            source_label: None,
            journal: None,
        }
    }
    fn start_journal(&mut self, context: &crate::sftp_journal::Context) -> Result<(), String> {
        let upload = self.view.direction == "upload";
        let local = match &self.local {
            Local::Download(p) => Some(p.display().to_string()),
            Local::TreeUpload {
                grant, relative, ..
            }
            | Local::TreeDownload {
                grant, relative, ..
            } => Some(grant.label.join(relative).display().to_string()),
            _ => self.source_label.clone(),
        };
        self.journal = Some(context.begin_full(
            &self.view.direction,
            Some(&self.view.id),
            self.batch_id.as_deref(),
            if upload {
                local.clone()
            } else {
                Some(self.view.path.clone())
            },
            if upload {
                Some(self.view.path.clone())
            } else {
                local
            },
            self.overwrite,
            Vec::new(),
        )?);
        Ok(())
    }
    fn phase(&mut self, phase: &str, temporary: Option<String>) -> Result<(), String> {
        self.journal
            .as_mut()
            .ok_or("可靠记录缺失")?
            .phase(phase, temporary)
    }
}
pub(crate) fn unique() -> String {
    #[cfg(windows)]
    {
        crate::tool_jobs::new_capability()
            .unwrap_or_else(|_| format!("{}-{:?}", std::process::id(), Instant::now()))
    }
    #[cfg(not(windows))]
    {
        static NEXT: AtomicUsize = AtomicUsize::new(1);
        format!(
            "{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        )
    }
}
fn bounded_message(value: &mut String) {
    if value.len() > 1024 {
        let mut end = 1024;
        while !value.is_char_boundary(end) {
            end -= 1;
        }
        value.truncate(end);
        value.push('…');
    }
}
fn emit(job: &Job, mut event: Event) {
    match &mut event {
        Event::Transfer { task } => {
            bounded_message(&mut task.message);
            if let Some(control) = &job.sftp {
                control.record(task.clone());
            }
            return;
        }
        Event::Operation {
            request_id,
            path,
            outcome,
            message,
        } => {
            bounded_message(message);
            if let Some(control) = &job.sftp {
                control.record_operation(OperationView {
                    request_id: request_id.clone(),
                    path: path.clone(),
                    outcome: outcome.clone(),
                    message: message.clone(),
                });
            }
        }
        Event::Error { message } => bounded_message(message),
        _ => {}
    }
    job.sftp_event(event);
}
fn update(job: &Job, task: &Task) {
    if let Some(index) = task.batch {
        if let Some(control) = &job.sftp {
            tree::progress(control, index, &task.view);
        }
        return;
    }
    emit(
        job,
        Event::Transfer {
            task: task.view.clone(),
        },
    );
}
fn finish_task_record(job: &Job, task: &mut Task) {
    if let Some(ticket) = task.journal.as_mut() {
        if let Err(error) = ticket.finish(
            &task.view.state,
            &task.view.message,
            task.view.residual.clone(),
        ) {
            if task.view.state == "completed" {
                task.view.state = "uncertain".into();
            }
            task.view.message = format!("{}；{error}", task.view.message);
            job.cancel(crate::tool_jobs::EndReason::Failed, &error);
        }
    }
}
fn ensure_modification_allowed(job: &Job, control: &Control) -> Result<(), String> {
    if job.cancelled() || !control.alive.load(Ordering::Acquire) {
        Err("连接已停止，未执行新的目标修改".into())
    } else {
        Ok(())
    }
}

pub fn windows_name(value: &str) -> Result<(), String> {
    let stem = value.split('.').next().unwrap_or("").to_ascii_uppercase();
    let suffix = stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"));
    let device = ["CON", "PRN", "AUX", "NUL", "CLOCK$"].contains(&stem.as_str())
        || suffix.is_some_and(|v| {
            v.len() == 1 && v.as_bytes()[0].is_ascii_digit() || ["¹", "²", "³"].contains(&v)
        });
    if value.is_empty()
        || value.encode_utf16().count() > 255
        || value == "."
        || value == ".."
        || value.ends_with(['.', ' '])
        || value
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        || device
    {
        Err("Windows 无法使用此文件名，请另存为有效名称".into())
    } else {
        Ok(())
    }
}

struct Listing {
    handle: Handle,
    path: String,
    request_id: String,
    pending: VecDeque<Entry>,
    seen: usize,
    eof: bool,
    idle: usize,
}
struct Active {
    task: Task,
    remote: Option<Handle>,
    file: Option<File>,
    temporary: Option<tempfile::TempPath>,
    anchored_temporary: Option<crate::sftp_local::Temporary>,
    part: Option<String>,
    publishing: bool,
    started: Instant,
    progress: Instant,
}
struct Actor<'a> {
    job: &'a Arc<Job>,
    control: Arc<Control>,
    protocol: Protocol<File, File>,
    listing: Option<Listing>,
    queue: VecDeque<Task>,
    history: VecDeque<Task>,
    active: Option<Active>,
    tree: Option<tree::Batch>,
}
impl Actor<'_> {
    fn cancel_requested(&self, task: &Task) -> bool {
        self.job.cancelled()
            || !self.control.alive.load(Ordering::Acquire)
            || self.control.is_cancelled(&task.view.id)
            || task.batch.is_some() && self.control.batch_cancelled.load(Ordering::Acquire)
    }
    fn keep(&mut self, mut task: Task) {
        if task.batch.is_some() {
            if let Some(batch) = &mut self.tree {
                batch.finish(task);
                if let Some(error) = batch.journal_failure() {
                    self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                }
            }
            return;
        }
        finish_task_record(self.job, &mut task);
        if task.view.message.contains("可靠记录") {
            self.job
                .cancel(crate::tool_jobs::EndReason::Failed, &task.view.message);
        }
        self.control.count.fetch_sub(1, Ordering::AcqRel);
        update(self.job, &task);
        self.history.push_back(task);
        while self.history.len() > HISTORY_LIMIT {
            if let Some(old) = self.history.pop_front() {
                self.control.known.lock().unwrap().remove(&old.view.id);
                self.control.cancelled.lock().unwrap().remove(&old.view.id);
            }
        }
    }
    fn listing(&mut self, request_id: String, value: String, more: bool) -> Result<(), String> {
        if !more {
            if let Some(old) = self.listing.take() {
                self.protocol.close(old.handle)?;
            }
            let path = self.protocol.realpath(&value)?;
            let handle = self.protocol.opendir(&path)?;
            self.listing = Some(Listing {
                handle,
                path,
                request_id: request_id.clone(),
                pending: VecDeque::new(),
                seen: 0,
                eof: false,
                idle: 0,
            });
        }
        let listing = self.listing.as_mut().ok_or("目录已失效，请刷新")?;
        if more && value != listing.path {
            return Err("目录分页路径已改变，请刷新".into());
        }
        if more && request_id != listing.request_id {
            return Err("此目录分页已过期，请使用最新目录请求".into());
        }
        let mut entries = Vec::new();
        let mut entry_bytes = 0;
        while entries.len() < 256 && listing.seen < protocol::ENTRY_LIMIT {
            if let Some(entry) = listing.pending.pop_front() {
                let size = serde_json::to_vec(&entry).map_err(|e| e.to_string())?.len();
                if !entries.is_empty() && entry_bytes + size > 64 * 1024 {
                    listing.pending.push_front(entry);
                    break;
                }
                entry_bytes += size;
                entries.push(entry);
                listing.seen += 1;
            } else if listing.eof {
                break;
            } else {
                let page = self.protocol.readdir_page(&listing.handle)?;
                listing.eof = page.eof;
                listing.pending = page.entries.into_iter().collect::<Result<_, _>>()?;
                if listing.pending.is_empty() && !listing.eof {
                    listing.idle += 1;
                    if listing.idle >= 16 {
                        return Err("目录连续16页无进展，请刷新或缩小范围".into());
                    }
                } else {
                    listing.idle = 0;
                }
            }
        }
        let more_entries = !listing.eof || !listing.pending.is_empty();
        if listing.seen == protocol::ENTRY_LIMIT && more_entries {
            emit(
                self.job,
                Event::Error {
                    message: "目录已达到20000项显示上限，请缩小目录范围".into(),
                },
            );
        }
        emit(
            self.job,
            Event::Directory {
                request_id,
                path: listing.path.clone(),
                entries,
                more: more_entries && listing.seen < protocol::ENTRY_LIMIT,
                append: more,
            },
        );
        Ok(())
    }
    fn protects(&self, path: &str) -> bool {
        let touches = |task: &Task| {
            task.view.path == path
                || task
                    .view
                    .path
                    .starts_with(&format!("{}/", path.trim_end_matches('/')))
        };
        self.active.as_ref().is_some_and(|a| touches(&a.task))
            || self.queue.iter().any(touches)
            || self.tree.as_ref().is_some_and(|batch| batch.protects(path))
    }
    fn action(&mut self, action: Action) -> Result<(), String> {
        match action {
            Action::List {
                request_id,
                path,
                more,
            } => {
                if request_id.len() > 200 {
                    return Err("请求标识无效".into());
                }
                let result = self.listing(request_id.clone(), path.clone(), more);
                if let Err(message) = result {
                    emit(
                        self.job,
                        Event::Operation {
                            request_id,
                            path,
                            outcome: "failed".into(),
                            message: format!("目录读取失败（名称须为 UTF-8）：{message}"),
                        },
                    );
                }
            }
            Action::Retry {
                task_id,
                name,
                overwrite,
            } => {
                if let Some(index) = self.history.iter().position(|t| {
                    t.view.id == task_id && ["failed", "cancelled"].contains(&t.view.state.as_str())
                }) {
                    let retry_path = name
                        .as_ref()
                        .filter(|_| self.history[index].view.direction == "upload")
                        .map(|name| {
                            protocol::join(protocol::parent(&self.history[index].view.path), name)
                        })
                        .transpose()?
                        .unwrap_or_else(|| self.history[index].view.path.clone());
                    if self
                        .tree
                        .as_ref()
                        .is_some_and(|batch| batch.protects(&retry_path))
                    {
                        return Err("此路径属于活动目录批次，请先取消批次".into());
                    }
                    if let Some(name) = &name {
                        if self.history[index].view.direction == "upload" {
                            protocol::name(name)?;
                        } else {
                            windows_name(name)?;
                            if !matches!(self.history[index].local, Local::Download(_)) {
                                return Err("请使用系统另存为选择新的本地目标".into());
                            }
                        }
                    }
                    self.control
                        .count
                        .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                            (n < QUEUE_LIMIT).then_some(n + 1)
                        })
                        .map_err(|_| "文件队列已满")?;
                    let mut task = self.history.remove(index).unwrap();
                    let old_view = task.view.clone();
                    let old_overwrite = task.overwrite;
                    let old_journal = task.journal.clone();
                    let old_destination = match &task.local {
                        Local::Download(p) => Some(p.clone()),
                        _ => None,
                    };
                    let prepared = (|| -> Result<(), String> {
                        if let Some(name) = name {
                            if task.view.direction == "upload" {
                                task.view.path =
                                    protocol::join(protocol::parent(&task.view.path), &name)?;
                                task.view.name = name;
                            } else {
                                windows_name(&name)?;
                                match &mut task.local {
                                    Local::Download(path) => {
                                        *path = path.parent().ok_or("本地目录不可用")?.join(name);
                                        task.view.destination_label =
                                            Some(path.display().to_string());
                                    }
                                    _ => return Err("请使用系统另存为选择新的本地目标".into()),
                                }
                            }
                        }
                        task.overwrite = overwrite;
                        task.view.state = "queued".into();
                        task.view.bytes = 0;
                        task.view.message.clear();
                        task.view.residual = None;
                        task.start_journal(&self.control.journal()?)?;
                        Ok(())
                    })();
                    if let Err(error) = prepared {
                        task.view = old_view;
                        task.overwrite = old_overwrite;
                        task.journal = old_journal;
                        if let Some(path) = old_destination {
                            task.local = Local::Download(path);
                        }
                        self.control.count.fetch_sub(1, Ordering::AcqRel);
                        self.history.insert(index, task);
                        if error.contains("可靠记录") {
                            self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                        }
                        return Err(error);
                    }
                    self.control.cancelled.lock().unwrap().remove(&task.view.id);
                    update(self.job, &task);
                    self.queue.push_back(task);
                } else {
                    return Err("此任务不能自动重试；结果未确定时请先人工核实".into());
                }
            }
            Action::Cancel { .. } => {}
            mutation => {
                let (request_id, path, target, operation) = match mutation {
                    Action::Mkdir { request_id, path } => (request_id, path, None, "mkdir"),
                    Action::Rename {
                        request_id,
                        path,
                        target,
                    } => (request_id, path, Some(target), "rename"),
                    Action::Remove { request_id, path } => (request_id, path, None, "remove"),
                    _ => unreachable!(),
                };
                if request_id.len() > 200 {
                    return Err("请求标识无效".into());
                }
                let preflight = (|| -> Result<bool, String> {
                    protocol::path(&path)?;
                    if path == "/" || !path.starts_with('/') {
                        return Err("请选择具体远端条目".into());
                    }
                    if let Some(target) = &target {
                        protocol::path(target)?;
                        if !target.starts_with('/') || target == "/" {
                            return Err("请选择具体目标路径".into());
                        }
                    }
                    if self.protects(&path) || target.as_ref().is_some_and(|v| self.protects(v)) {
                        return Err("此路径有活动或排队传输，请先取消相关任务".into());
                    }
                    if operation == "remove" {
                        return self
                            .protocol
                            .lstat(&path)
                            .map(|attrs| protocol::kind(&attrs) == "directory");
                    }
                    Ok(false)
                })();
                let directory = match preflight {
                    Ok(directory) => directory,
                    Err(message) => {
                        emit(
                            self.job,
                            Event::Operation {
                                request_id,
                                path,
                                outcome: "failed".into(),
                                message,
                            },
                        );
                        return Ok(());
                    }
                };
                let prepared = (|| {
                    let mut ticket = self.control.journal()?.begin(
                        if operation == "remove" && directory {
                            "rmdir"
                        } else {
                            operation
                        },
                        None,
                        None,
                        Some(path.clone()),
                        target.clone(),
                    )?;
                    if let Err(error) = ticket.phase("mutationIntent", None) {
                        if ticket
                            .finish("failed", "操作未派发，目标未修改", None)
                            .is_err()
                        {
                            self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                        }
                        return Err(error);
                    }
                    if let Err(error) = ensure_modification_allowed(self.job, &self.control) {
                        let _ = ticket.finish("cancelled", &error, None);
                        return Err(error);
                    }
                    Ok::<_, String>(ticket)
                })();
                let mut ticket = match prepared {
                    Ok(ticket) => ticket,
                    Err(message) => {
                        let record_failure = message.contains("可靠记录");
                        emit(
                            self.job,
                            Event::Operation {
                                request_id,
                                path,
                                outcome: "failed".into(),
                                message: message.clone(),
                            },
                        );
                        if record_failure {
                            self.job
                                .cancel(crate::tool_jobs::EndReason::Failed, &message);
                        }
                        return Ok(());
                    }
                };
                let result = if operation == "mkdir" {
                    self.protocol.mkdir(&path)
                } else if let Some(target) = target {
                    self.protocol.rename(&path, &target, false, false)
                } else {
                    self.protocol.remove(&path, directory)
                };
                let mut outcome = if result.is_ok() {
                    "completed"
                } else if self.protocol.broken {
                    "uncertain"
                } else {
                    "failed"
                };
                let mut journal_error = None;
                if let Err(error) = ticket.finish(
                    outcome,
                    result
                        .as_ref()
                        .err()
                        .map(String::as_str)
                        .unwrap_or("操作完成"),
                    None,
                ) {
                    outcome = "uncertain";
                    self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                    journal_error = Some(error);
                }
                emit(
                    self.job,
                    Event::Operation {
                        request_id,
                        path,
                        outcome: outcome.into(),
                        message: journal_error
                            .or_else(|| result.err())
                            .unwrap_or_else(|| "操作完成，请刷新目录".into()),
                    },
                );
            }
        }
        Ok(())
    }
    fn begin(&mut self, mut task: Task) -> Result<Active, (Task, String)> {
        let result = (|| -> Result<_, String> {
            protocol::path(&task.view.path)?;
            let upload = task.view.direction == "upload";
            let (remote, file, temporary, anchored_temporary, part) = if upload {
                if task.overwrite
                    && !self
                        .protocol
                        .extensions
                        .contains(openssh_sftp_client_lowlevel::Extensions::POSIX_RENAME)
                {
                    return Err("服务器不支持原子覆盖".into());
                }
                if !task.overwrite
                    && !self
                        .protocol
                        .extensions
                        .contains(openssh_sftp_client_lowlevel::Extensions::HARDLINK)
                {
                    return Err("服务器缺少hardlink v1，拒绝不安全的新文件发布".into());
                }
                if let Some(attrs) = self.protocol.lstat_optional(&task.view.path)? {
                    if !task.overwrite {
                        return Err("目标已存在；可明确选择覆盖或改名后重试".into());
                    }
                    if protocol::kind(&attrs) != "file" {
                        return Err("只允许覆盖普通文件，不跟随链接".into());
                    }
                }
                if self.protocol.broken {
                    return Err("连接已断开".into());
                }
                let mut file = match &task.local {
                    Local::Upload(file) => file.try_clone().map_err(|e| e.to_string())?,
                    Local::TreeUpload {
                        grant,
                        relative,
                        stamp,
                    } => grant.file(relative, stamp).map_err(|e| e.to_string())?,
                    Local::Invalid(message) => return Err(message.clone()),
                    _ => return Err("本地源文件不可用".into()),
                };
                file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
                #[cfg(windows)]
                let suffix = crate::tool_jobs::new_capability()
                    .map_err(|e| format!("无法生成独占临时名称：{e}"))?;
                #[cfg(not(windows))]
                let suffix = unique();
                let part = protocol::join(
                    protocol::parent(&task.view.path),
                    &format!(".suterm-upload-{suffix}.part"),
                )?;
                task.view.residual = Some(part.clone());
                task.phase("temporaryIntent", Some(part.clone()))?;
                let handle = match self.protocol.open(&part, true) {
                    Ok(handle) => handle,
                    Err(error) => {
                        if !self.protocol.broken {
                            task.view.residual = None;
                        }
                        return Err(error);
                    }
                };
                task.view.residual = None;
                (handle, file, None, None, Some(part))
            } else {
                let attrs = self.protocol.lstat(&task.view.path)?;
                if protocol::kind(&attrs) != "file" {
                    return Err("只传输普通文件，不跟随链接或目录".into());
                }
                task.view.total = attrs.get_size();
                let (file, mut temporary, mut anchored) = match &task.local {
                    Local::TreeDownload {
                        grant,
                        relative,
                        size,
                        modified,
                    } => {
                        if *size != attrs.get_size()
                            || *modified != attrs.get_time().map(|(_, m)| m.into_raw())
                        {
                            return Err("远端源文件在扫描后已改变".into());
                        }
                        let grant = grant.clone();
                        let relative = relative.clone();
                        let (file, temporary) = grant
                            .temporary_recorded(&relative, |candidate| {
                                task.phase("temporaryIntent", Some(candidate.into()))
                                    .map_err(std::io::Error::other)
                            })
                            .map_err(|e| e.to_string())?;
                        (file, None, Some(temporary))
                    }
                    Local::Download(destination) => {
                        windows_name(
                            destination
                                .file_name()
                                .and_then(|v| v.to_str())
                                .ok_or("本地名称不支持")?,
                        )?;
                        if let Ok(meta) = destination.symlink_metadata() {
                            if !task.overwrite {
                                return Err("本地目标已存在；可明确选择覆盖或另存为".into());
                            }
                            if !meta.is_file() || meta.file_type().is_symlink() {
                                return Err("不覆盖本地目录或链接".into());
                            }
                        }
                        let candidate = destination
                            .parent()
                            .ok_or("本地目标目录不可用")?
                            .join(format!(".suterm-download-{}.part", unique()));
                        task.phase("temporaryIntent", Some(candidate.display().to_string()))?;
                        let file = std::fs::OpenOptions::new()
                            .read(true)
                            .write(true)
                            .create_new(true)
                            .open(&candidate)
                            .map_err(|e| e.to_string())?;
                        let temporary = tempfile::TempPath::try_from_path(candidate)
                            .map_err(|e| e.to_string())?;
                        (file, Some(temporary), None)
                    }
                    Local::Invalid(message) => return Err(message.clone()),
                    _ => return Err("本地目标不可用".into()),
                };
                let handle = match self.protocol.open(&task.view.path, false) {
                    Ok(handle) => handle,
                    Err(error) => {
                        drop(file);
                        if let Some(pending) = anchored.as_mut() {
                            task.view.residual = pending.cleanup();
                        }
                        if let Some(pending) = temporary.take() {
                            let label = pending.display().to_string();
                            if pending.close().is_err() {
                                task.view.residual = Some(label);
                            }
                        }
                        return Err(error);
                    }
                };
                (handle, file, temporary, anchored, None)
            };
            Ok((remote, file, temporary, anchored_temporary, part))
        })();
        match result {
            Ok((remote, file, temporary, anchored_temporary, part)) => {
                task.view.state = "transferring".into();
                update(self.job, &task);
                Ok(Active {
                    task,
                    remote: Some(remote),
                    file: Some(file),
                    temporary,
                    anchored_temporary,
                    part,
                    publishing: false,
                    started: Instant::now(),
                    progress: Instant::now(),
                })
            }
            Err(error) => Err((task, error)),
        }
    }
    fn cleanup(&mut self, active: &mut Active) {
        active.file.take();
        if let Some(pending) = active.temporary.take() {
            let path = pending.display().to_string();
            if pending.close().is_err() {
                active.task.view.residual = Some(path);
            }
        }
        if let Some(mut temporary) = active.anchored_temporary.take() {
            if let Some(residual) = temporary.cleanup() {
                active.task.view.residual = Some(residual);
            }
        }
        if !self.protocol.broken && !self.job.cancelled() {
            if let Some(handle) = active.remote.take() {
                if active.task.batch.is_some() {
                    let _ = tree::close_handle(&mut self.protocol, handle);
                } else {
                    let _ = self.protocol.close(handle);
                }
            }
            if let Some(part) = &active.part {
                if !self.protocol.broken && self.protocol.remove(part, false).is_ok() {
                    active.task.view.residual = None;
                } else {
                    active.task.view.residual = Some(part.clone());
                }
            }
        } else if active.part.is_some() {
            active.task.view.residual = active.part.clone();
        }
    }
    fn step(&mut self) {
        if self.job.cancelled() || !self.control.alive.load(Ordering::Acquire) {
            return;
        }
        if self.active.is_none() {
            if let Some(mut task) = self.queue.pop_front() {
                if self.control.is_cancelled(&task.view.id) {
                    task.view.state = "cancelled".into();
                    self.keep(task);
                    return;
                }
                match self.begin(task) {
                    Ok(active) => self.active = Some(active),
                    Err((mut task, error)) => {
                        task.view.state = "failed".into();
                        task.view.message = error;
                        self.keep(task);
                        return;
                    }
                }
            } else {
                return;
            }
        }
        let mut active = self.active.take().unwrap();
        if self.control.is_cancelled(&active.task.view.id)
            || active.task.batch.is_some() && self.control.batch_cancelled.load(Ordering::Acquire)
        {
            active.task.view.state = "cancelled".into();
            self.cleanup(&mut active);
            self.keep(active.task);
            return;
        }
        let result = (|| -> Result<bool, String> {
            let handle = active.remote.as_ref().ok_or("远端文件句柄不可用")?;
            let upload = active.task.view.direction == "upload";
            let bytes = if upload {
                let mut bytes = vec![0; protocol::CHUNK];
                let count = active
                    .file
                    .as_mut()
                    .unwrap()
                    .read(&mut bytes)
                    .map_err(|e| e.to_string())?;
                bytes.truncate(count);
                bytes
            } else {
                self.protocol.read(handle, active.task.view.bytes)?
            };
            if !bytes.is_empty() {
                if upload {
                    self.protocol
                        .write(handle, active.task.view.bytes, &bytes)?;
                } else {
                    active
                        .file
                        .as_mut()
                        .unwrap()
                        .write_all(&bytes)
                        .map_err(|e| e.to_string())?;
                }
                active.task.view.bytes += bytes.len() as u64;
                active.task.view.speed = (active.task.view.bytes as f64
                    / active.started.elapsed().as_secs_f64().max(0.001))
                    as u64;
                if active.progress.elapsed() >= Duration::from_millis(100) {
                    update(self.job, &active.task);
                    active.progress = Instant::now();
                }
                return Ok(false);
            }
            if !upload
                && active
                    .task
                    .view
                    .total
                    .is_some_and(|total| total != active.task.view.bytes)
            {
                return Err(
                    "远端文件在读取期间大小变化或提前结束，未发布本地目标；请确认源文件后重试"
                        .into(),
                );
            }
            if let Local::TreeUpload {
                grant,
                relative,
                stamp,
            } = &active.task.local
            {
                grant
                    .file_unchanged(relative, stamp)
                    .map_err(|e| e.to_string())?;
                tree::remote_parents(&mut self.protocol, &active.task.view.path)?;
            }
            if let Local::TreeDownload { size, modified, .. } = &active.task.local {
                let attrs = self.protocol.lstat(&active.task.view.path)?;
                if protocol::kind(&attrs) != "file"
                    || *size != attrs.get_size()
                    || *modified != attrs.get_time().map(|(_, m)| m.into_raw())
                {
                    return Err("远端源文件在读取期间已改变，未发布本地目标".into());
                }
                tree::remote_parents(&mut self.protocol, &active.task.view.path)?;
            }
            active.task.view.state = "completing".into();
            update(self.job, &active.task);
            let handle = active.remote.take().unwrap();
            if active.task.batch.is_some() {
                tree::close_handle(&mut self.protocol, handle)?;
            } else {
                self.protocol.close(handle)?;
            }
            // Cancellation may arrive during the final READ/CLOSE roundtrip.
            // No final path has been changed yet, so stop before publication.
            if self.cancel_requested(&active.task) {
                active.task.view.state = "cancelled".into();
                self.cleanup(&mut active);
                return Ok(true);
            }
            if upload {
                active.task.phase("publishIntent", None)?;
                if self.cancel_requested(&active.task) {
                    active.task.view.state = "cancelled".into();
                    self.cleanup(&mut active);
                    return Ok(true);
                }
                let part = active.part.as_ref().unwrap();
                active.publishing = true;
                self.protocol
                    .rename(part, &active.task.view.path, active.task.overwrite, true)?;
                // Publication has succeeded. A cleanup failure cannot undo success.
                active.task.view.state = "completed".into();
                active
                    .task
                    .journal
                    .as_mut()
                    .ok_or("可靠记录缺失")?
                    .published(if active.task.overwrite {
                        None
                    } else {
                        Some(part.clone())
                    })?;
                active.publishing = false;
                if !active.task.overwrite && self.protocol.remove(part, false).is_err() {
                    active.task.view.residual = Some(part.clone());
                    active.task.view.message = "文件已发布，但临时链接清理失败".into();
                }
                active.part = None;
            } else {
                active
                    .file
                    .as_mut()
                    .unwrap()
                    .flush()
                    .map_err(|e| e.to_string())?;
                if self.cancel_requested(&active.task) {
                    active.task.view.state = "cancelled".into();
                    self.cleanup(&mut active);
                    return Ok(true);
                }
                active.task.phase("publishIntent", None)?;
                if self.cancel_requested(&active.task) {
                    active.task.view.state = "cancelled".into();
                    self.cleanup(&mut active);
                    return Ok(true);
                }
                active.publishing = true;
                if let Some(temporary) = active.anchored_temporary.as_mut() {
                    temporary.publish().map_err(|e| e.to_string())?;
                    active.file.take();
                    active.anchored_temporary.take();
                } else {
                    active.file.take();
                    let destination = match &active.task.local {
                        Local::Download(path) => path,
                        _ => unreachable!(),
                    };
                    let temporary = active.temporary.take().unwrap();
                    let published = if active.task.overwrite {
                        temporary.persist(destination)
                    } else {
                        temporary.persist_noclobber(destination)
                    };
                    if let Err(error) = published {
                        let message = error.to_string();
                        let pending = error.path;
                        let label = pending.display().to_string();
                        if pending.close().is_err() {
                            active.task.view.residual = Some(label);
                        }
                        return Err(message);
                    }
                }
                active.task.view.state = "completed".into();
                active
                    .task
                    .journal
                    .as_mut()
                    .ok_or("可靠记录缺失")?
                    .published(None)?;
                active.publishing = false;
            }
            Ok(true)
        })();
        match result {
            Ok(false) => self.active = Some(active),
            Ok(true) => self.keep(active.task),
            Err(message) => {
                if message.contains("可靠记录") {
                    self.job
                        .cancel(crate::tool_jobs::EndReason::Failed, &message);
                }
                let publishing = active.publishing;
                let uncertain =
                    publishing && (self.protocol.broken || message.contains("可靠记录"));
                active.task.view.state = if uncertain { "uncertain" } else { "failed" }.into();
                active.task.view.message = if uncertain {
                    format!("发布结果未确定，请刷新并人工核实：{message}")
                } else {
                    message
                };
                self.cleanup(&mut active);
                self.keep(active.task);
            }
        }
    }
}

struct Accepted<'a> {
    job: &'a Job,
    receiver: &'a Receiver<Command>,
}
impl Drop for Accepted<'_> {
    fn drop(&mut self) {
        if let Some(control) = &self.job.sftp {
            control.invalidate();
        }
        while let Ok(command) = self.receiver.try_recv() {
            if let Command::Batch(mut batch) = command {
                batch.stop(
                    "paused",
                    "连接已停止，扫描或传输未开始；请重新选择目录".into(),
                    None,
                );
                if let Some(control) = &self.job.sftp {
                    control.release_batch(&batch.shared);
                }
            } else if let Command::Files(tasks) = command {
                for mut task in tasks {
                    task.view.state = "paused".into();
                    task.view.message = "连接已停止，未开始；请重新连接并重新选择文件".into();
                    finish_task_record(self.job, &mut task);
                    update(self.job, &task);
                }
            }
        }
    }
}
pub(crate) fn run(job: &Arc<Job>, input: File, output: File) -> Result<(), String> {
    let control = job.sftp.as_ref().ok_or("SFTP 状态缺失")?.clone();
    let receiver = control
        .receiver
        .lock()
        .map_err(|_| "SFTP 状态不可用")?
        .take()
        .ok_or("SFTP 已运行")?;
    let _accepted = Accepted {
        job,
        receiver: &receiver,
    };
    let protocol = Protocol::new(input, output, job.clone())?;
    let mut actor = Actor {
        job,
        control,
        protocol,
        listing: None,
        queue: VecDeque::new(),
        history: VecDeque::new(),
        active: None,
        tree: None,
    };
    job.request_deadline(true);
    let path = actor.protocol.realpath(".")?;
    job.request_deadline(false);
    emit(
        job,
        Event::Ready {
            path,
            hardlink: actor
                .protocol
                .extensions
                .contains(openssh_sftp_client_lowlevel::Extensions::HARDLINK),
            posix_rename: actor
                .protocol
                .extensions
                .contains(openssh_sftp_client_lowlevel::Extensions::POSIX_RENAME),
        },
    );
    job.emit(ToolEvent::Ready {});
    while !job.cancelled() && !actor.protocol.broken && actor.control.alive.load(Ordering::Acquire)
    {
        let command = if actor.active.is_some() || !actor.queue.is_empty() || actor.tree.is_some() {
            receiver.try_recv().ok()
        } else {
            receiver.recv_timeout(Duration::from_millis(25)).ok()
        };
        job.request_deadline(true);
        if let Some(command) = command {
            match command {
                Command::Batch(mut batch) => {
                    if actor
                        .active
                        .as_ref()
                        .is_some_and(|file| batch.conflicts(&file.task.view.path))
                        || actor
                            .queue
                            .iter()
                            .any(|task| batch.conflicts(&task.view.path))
                    {
                        batch.stop(
                            "failed",
                            "此路径有活动或排队文件，请完成或取消后重新选择目录".into(),
                            None,
                        );
                        actor.control.release_batch(&batch.shared);
                    } else {
                        actor.tree = Some(batch);
                    }
                }
                Command::Action(action) => {
                    if let Err(message) = actor.action(action) {
                        emit(job, Event::Error { message });
                    }
                }
                Command::Files(tasks) => {
                    for task in tasks {
                        if actor
                            .tree
                            .as_ref()
                            .is_some_and(|batch| batch.protects(&task.view.path))
                        {
                            let mut task = task;
                            task.view.state = "failed".into();
                            task.view.message = "此路径属于活动目录批次，请先取消批次".into();
                            actor.keep(task);
                        } else {
                            update(job, &task);
                            actor.queue.push_back(task);
                        }
                    }
                }
                Command::DownloadDestination {
                    task_id,
                    destination,
                    overwrite,
                } => {
                    if let Some(task) = actor.history.iter_mut().find(|t| {
                        t.view.id == task_id
                            && t.view.direction == "download"
                            && ["failed", "cancelled"].contains(&t.view.state.as_str())
                    }) {
                        task.local = Local::Download(destination);
                        if let Local::Download(path) = &task.local {
                            task.view.destination_label = Some(path.display().to_string());
                        }
                        if let Err(message) = actor.action(Action::Retry {
                            task_id,
                            name: None,
                            overwrite,
                        }) {
                            emit(job, Event::Error { message });
                        }
                    } else {
                        emit(
                            job,
                            Event::Error {
                                message: "此下载任务不能另存为；请重新选择远端文件".into(),
                            },
                        );
                    }
                }
            }
        }
        if !actor.protocol.broken && !job.cancelled() {
            actor.tree_step();
            actor.step();
        }
        job.request_deadline(false);
    }
    actor.control.invalidate();
    if let Some(mut active) = actor.active.take() {
        active.task.view.state = "cancelled".into();
        active.task.view.message = "连接已停止，部分文件未发布".into();
        actor.cleanup(&mut active);
        actor.keep(active.task);
    }
    actor.stop_tree();
    for mut task in actor.queue.drain(..) {
        task.view.state = "paused".into();
        task.view.message = "连接已停止，未开始；请重新连接并显式选择/重试".into();
        finish_task_record(job, &mut task);
        update(job, &task);
    }
    // Files accepted while a request was blocked still receive a visible final
    // snapshot. Local grants then close; reconnect always requires reselection.
    Err("SFTP 连接已断开；未自动重连或重传".into())
}

#[tauri::command]
pub fn sftp_action(
    state: State<'_, ToolJobs>,
    job_id: String,
    action: Action,
) -> Result<(), String> {
    state.sftp_control(&job_id)?.action(action)
}
#[tauri::command]
pub fn sftp_tasks(
    state: State<'_, ToolJobs>,
    job_id: String,
    cursor: usize,
) -> Result<TaskPage, String> {
    state.sftp_snapshot(&job_id, cursor)
}

struct Selecting(Arc<Control>);
impl Selecting {
    fn new(control: Arc<Control>) -> Result<Self, String> {
        control.check()?;
        control
            .selecting
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "此连接已有文件选择器打开")?;
        Ok(Self(control))
    }
}
impl Drop for Selecting {
    fn drop(&mut self) {
        self.0.selecting.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn sftp_upload(
    state: State<'_, ToolJobs>,
    job_id: String,
    directory: String,
) -> Result<(), String> {
    protocol::path(&directory)?;
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let paths = rfd::FileDialog::new()
            .set_title("选择上传文件（支持多选）")
            .pick_files();
        selection.0.check()?;
        let mut tasks = Vec::new();
        for path in paths.unwrap_or_default().into_iter().take(QUEUE_LIMIT + 1) {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("上传文件名不是有效 UTF-8")?;
            let remote = protocol::join(&directory, name)?;
            let file = File::open(&path).and_then(|file| {
                if file.metadata()?.is_file() {
                    Ok(file)
                } else {
                    Err(std::io::Error::other("仅支持普通文件"))
                }
            });
            let (local, size) = match file {
                Ok(file) => {
                    let size = file.metadata().ok().map(|m| m.len());
                    (Local::Upload(file), size)
                }
                Err(e) => (Local::Invalid(e.to_string()), None),
            };
            let mut task = Task::new(remote, "upload", local, size);
            task.source_label = Some(path.display().to_string());
            tasks.push(task);
        }
        selection.0.files(tasks)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn sftp_download(
    state: State<'_, ToolJobs>,
    job_id: String,
    paths: Vec<String>,
) -> Result<(), String> {
    if paths.is_empty() || paths.len() > QUEUE_LIMIT {
        return Err("请选择1至64个普通文件".into());
    }
    for path in &paths {
        protocol::path(path)?;
        protocol::name(protocol::filename(path))?;
    }
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let single = paths.len() == 1;
        let destination = if single {
            rfd::FileDialog::new()
                .set_title("保存下载文件")
                .set_file_name(protocol::filename(&paths[0]))
                .save_file()
        } else {
            rfd::FileDialog::new()
                .set_title("选择下载目标目录")
                .pick_folder()
        };
        selection.0.check()?;
        let Some(destination) = destination else {
            return Ok(());
        };
        let tasks = paths
            .into_iter()
            .map(|path| {
                let name = protocol::filename(&path);
                let local = if single {
                    Local::Download(destination.clone())
                } else {
                    match windows_name(name) {
                        Ok(()) => Local::Download(destination.join(name)),
                        Err(e) => Local::Invalid(e),
                    }
                };
                Task::new(path, "download", local, None)
            })
            .collect();
        selection.0.files(tasks)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn sftp_download_retry(
    state: State<'_, ToolJobs>,
    job_id: String,
    task_id: String,
    overwrite: bool,
) -> Result<(), String> {
    if task_id.is_empty() || task_id.len() > 200 || task_id.contains('\0') {
        return Err("任务标识无效".into());
    }
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let destination = rfd::FileDialog::new().set_title("下载另存为").save_file();
        selection.0.check()?;
        if let Some(destination) = destination {
            selection.0.send(Command::DownloadDestination {
                task_id,
                destination,
                overwrite,
            })?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stopped_actor_never_begins_an_ordinary_queued_file() {
        let c = Arc::new(Control::default());
        let j = Job::sftp_for_test(c.clone());
        let mut a = idle_actor(&j, c);
        a.queue.push_back(Task::new(
            "/must-not-create".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        ));
        j.cancel(crate::tool_jobs::EndReason::Failed, "可靠记录失败");
        a.step();
        assert_eq!(a.queue.len(), 1);
        assert!(a.active.is_none());
    }
    fn idle_actor<'a>(job: &'a Arc<Job>, control: Arc<Control>) -> Actor<'a> {
        let mut input = tempfile::tempfile().unwrap();
        input.write_all(&[0, 0, 0, 5, 2, 0, 0, 0, 3]).unwrap();
        input.seek(SeekFrom::Start(0)).unwrap();
        let protocol = Protocol::new(input, tempfile::tempfile().unwrap(), job.clone()).unwrap();
        Actor {
            job,
            control,
            protocol,
            listing: None,
            queue: VecDeque::new(),
            history: VecDeque::new(),
            active: None,
            tree: None,
        }
    }
    #[test]
    fn retry_record_failure_rolls_back_queue_and_original_residual() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let mut task = Task::new(
            "/original".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        task.view.state = "failed".into();
        task.view.residual = Some("/old-part".into());
        task.start_journal(&context).unwrap();
        task.journal
            .as_mut()
            .unwrap()
            .finish("failed", "cleanup denied", task.view.residual.clone())
            .unwrap();
        let id = task.view.id.clone();
        actor.history.push_back(task);
        let mut queued = Task::new(
            "/queued-after-retry".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        queued.start_journal(&context).unwrap();
        actor.queue.push_back(queued);
        control.count.fetch_add(1, Ordering::AcqRel);
        context.store.inject_failure("accepted");
        assert!(actor
            .action(Action::Retry {
                task_id: id.clone(),
                name: Some("renamed".into()),
                overwrite: true
            })
            .is_err());
        assert_eq!(control.count.load(Ordering::Acquire), 1);
        assert_eq!(actor.queue.len(), 1);
        assert!(job.cancelled());
        actor.step();
        assert_eq!(actor.queue.len(), 1);
        assert_eq!(actor.history[0].view.path, "/original");
        assert_eq!(actor.history[0].view.residual.as_deref(), Some("/old-part"));
        let records = context.store.page(0, false).unwrap().records;
        assert_eq!(records.len(), 2);
        assert!(records
            .iter()
            .any(|r| r.residual.as_deref() == Some("/old-part")));
        assert!(!actor.history[0].overwrite);
    }
    #[test]
    fn metadata_record_rejection_has_immediate_request_outcome() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let mut queued = Task::new(
            "/queued-after-metadata".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        queued.start_journal(&context).unwrap();
        actor.queue.push_back(queued);
        context.store.inject_failure("accepted");
        actor
            .action(Action::Mkdir {
                request_id: "no-dispatch".into(),
                path: "/unmodified".into(),
            })
            .unwrap();
        assert!(control
            .page(0)
            .operations
            .iter()
            .any(|r| r.request_id == "no-dispatch" && r.outcome == "failed"));
        assert!(job.cancelled());
        actor.step();
        assert_eq!(actor.queue.len(), 1);
    }
    #[test]
    fn local_names_never_become_drive_ads_or_devices() {
        for name in [
            "CON", "con.txt", "nul.log", "a:b", "a\\b", "x.", "x ", "LPT1.txt", "\\\\host", "a\n",
        ] {
            assert!(windows_name(name).is_err(), "{name}");
        }
        assert!(windows_name("中文文件.bin").is_ok());
    }
    #[test]
    fn accepted_queue_and_polled_history_are_bounded() {
        let control = Control::default();
        let make = || {
            Task::new(
                "/file".into(),
                "download",
                Local::Invalid("fixture".into()),
                None,
            )
        };
        control
            .files((0..QUEUE_LIMIT).map(|_| make()).collect())
            .unwrap();
        assert!(control.files(vec![make()]).is_err());
        for _ in 0..500 {
            let mut task = make();
            task.view.state = "completed".into();
            control.record(task.view);
        }
        assert!(control.snapshots.lock().unwrap().len() <= HISTORY_LIMIT + QUEUE_LIMIT + 1);
        let mut cursor = 0;
        let mut count = 0;
        loop {
            let page = control.page(cursor);
            assert!(page.tasks.len() <= 16);
            assert!(serde_json::to_vec(&page).unwrap().len() < 240 * 1024);
            count += page.tasks.len();
            if let Some(next) = page.next {
                cursor = next;
            } else {
                break;
            }
        }
        assert_eq!(count, HISTORY_LIMIT + QUEUE_LIMIT + 1);
        assert!(control.page(usize::MAX).tasks.is_empty());
    }
    #[test]
    fn oversized_actions_never_enter_the_command_or_operation_cache() {
        let control = Control::default();
        let huge = "x".repeat(16 * 1024 + 1);
        for action in [
            Action::List {
                request_id: "list".into(),
                path: huge.clone(),
                more: false,
            },
            Action::Mkdir {
                request_id: "id".repeat(101),
                path: "/valid".into(),
            },
            Action::Rename {
                request_id: "rename".into(),
                path: "/valid".into(),
                target: huge.clone(),
            },
            Action::Remove {
                request_id: "remove".into(),
                path: huge,
            },
            Action::Cancel {
                task_id: "t".repeat(201),
            },
            Action::Retry {
                task_id: "retry".into(),
                name: Some("x".repeat(4097)),
                overwrite: false,
            },
        ] {
            assert!(control.action(action).is_err());
        }
        assert!(control
            .receiver
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .try_recv()
            .is_err());
        assert!(control.operations.lock().unwrap().is_empty());
        control
            .action(Action::List {
                request_id: "healthy".into(),
                path: "/valid".into(),
                more: false,
            })
            .unwrap();
        assert!(matches!(
            control
                .receiver
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .try_recv()
                .unwrap(),
            Command::Action(Action::List { .. })
        ));
    }
    #[test]
    fn recent_retry_and_paginated_snapshot_survive_new_activity() {
        let control = Control::default();
        let mut oldest = Task::new(
            "/old".into(),
            "download",
            Local::Invalid("fixture".into()),
            None,
        );
        let old_id = oldest.view.id.clone();
        control.record(oldest.view.clone());
        for index in 0..192 {
            control.record(
                Task::new(
                    format!("/file-{index}"),
                    "download",
                    Local::Invalid("fixture".into()),
                    None,
                )
                .view,
            );
        }
        oldest.view.state = "completed".into();
        control.record(oldest.view.clone());
        for index in 0..64 {
            control.record(
                Task::new(
                    format!("/queued-{index}"),
                    "download",
                    Local::Invalid("fixture".into()),
                    None,
                )
                .view,
            );
        }
        assert!(control
            .snapshots
            .lock()
            .unwrap()
            .iter()
            .any(|t| t.id == old_id && t.state == "completed"));
        let expected: HashSet<_> = control
            .snapshots
            .lock()
            .unwrap()
            .iter()
            .map(|t| t.id.clone())
            .collect();
        let mut first = control.page(0);
        let mut seen: HashSet<_> = first.tasks.drain(..).map(|t| t.id).collect();
        while let Some(next) = first.next {
            control.record(
                Task::new(
                    "/concurrent-new".into(),
                    "download",
                    Local::Invalid("fixture".into()),
                    None,
                )
                .view,
            );
            first = control.page(next);
            seen.extend(first.tasks.iter().map(|t| t.id.clone()));
        }
        assert_eq!(
            seen, expected,
            "a paginated pull changed while traversing its opaque cursor"
        );
    }
    #[test]
    fn stop_seals_submission_before_draining_accepted_files() {
        let control = Arc::new(Control::default());
        let job = Job::sftp_for_test(control.clone());
        let receiver = control.receiver.lock().unwrap().take().unwrap();
        let first = Task::new(
            "/accepted".into(),
            "download",
            Local::Invalid("fixture".into()),
            None,
        );
        let id = first.view.id.clone();
        control.files(vec![first]).unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let worker_control = control.clone();
        let worker_barrier = barrier.clone();
        let submit = std::thread::spawn(move || {
            worker_barrier.wait();
            worker_control.files(vec![Task::new(
                "/racing".into(),
                "download",
                Local::Invalid("fixture".into()),
                None,
            )])
        });
        drop(Accepted {
            job: &job,
            receiver: &receiver,
        });
        // The receiver deliberately remains alive: this is the former window
        // after an Empty drain and before its destructor dropped new commands.
        barrier.wait();
        assert!(submit.join().unwrap().is_err());
        let snapshot = control.page(0);
        assert_eq!(snapshot.tasks.len(), 1);
        assert_eq!(snapshot.tasks[0].id, id);
        assert_eq!(snapshot.tasks[0].state, "paused");
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct NativeCase {
        job_id: String,
        host: crate::ssh::SshHost,
        common_key_path: Option<String>,
        answers: Vec<String>,
        scenario: String,
        local_directory: PathBuf,
        remote_directory: String,
        expected_payload_file: PathBuf,
        cancel_after_bytes: Option<u64>,
        cancel_at_state: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct NativePlan {
        config: PathBuf,
        known_hosts: PathBuf,
        output: PathBuf,
        cases: Vec<NativeCase>,
    }

    // This is an integration runner, never a replacement protocol/transfer
    // implementation: all bytes and operations run through production ToolJobs,
    // NativeProcess, the typed adapter and the real serial transfer actor.
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn native_fixture() {
        use crate::tool_jobs::{ConnectionFiles, ToolRequest};
        use std::collections::HashMap;
        let plan: NativePlan = serde_json::from_slice(
            &std::fs::read(std::env::var_os("SUTERM_SFTP_PLAN").expect("SUTERM_SFTP_PLAN"))
                .unwrap(),
        )
        .unwrap();
        let mut output = std::io::BufWriter::new(File::create(&plan.output).unwrap());
        for case in plan.cases {
            let jobs = ToolJobs::default();
            let (sender, receiver) = mpsc::channel();
            let request = ToolRequest {
                job_id: case.job_id.clone(),
                host: case.host,
                common_key_path: case.common_key_path,
                forward: None,
                command: String::new(),
                timeout_ms: None,
                output_budget: 1024 * 1024,
                sftp: true,
                sftp_target: None,
            };
            jobs.start_internal(
                request,
                Arc::new(move |event| sender.send(event).is_ok()),
                Some(ConnectionFiles {
                    config: plan.config.clone(),
                    known_hosts: Some(plan.known_hosts.clone()),
                    fail_after_spawn: false,
                }),
            )
            .unwrap();
            let began = Instant::now();
            let mut answer = 0;
            let mut ready = false;
            let mut finished = false;
            let mut names = HashSet::new();
            let mut listed = false;
            let mut mutation_done = false;
            let mut ids = HashMap::<String, String>::new();
            let mut final_tasks = HashMap::<String, TaskView>::new();
            let mut verified = false;
            let normal = [
                "checkpoint",
                "twohop",
                "twohop-password",
                "external-proxy",
                "password",
                "encrypted-key",
                "fragmented",
                "large",
                "cleanup-failure",
                "slow-list",
                "missing-attrs",
            ]
            .contains(&case.scenario.as_str());
            let mutation = case.scenario.starts_with("lost-") && case.scenario != "lost-link-ack"
                || case.scenario == "timeout-mkdir-ack";
            let natural_eof = ["idle-eof", "metadata-eof"].contains(&case.scenario.as_str());
            let list_fault = case.scenario.starts_with("malformed-name")
                || case.scenario == "malformed-longname-string"
                || ["invalid-utf8", "invalid-name-entry"].contains(&case.scenario.as_str());
            let mut cancelled_task = false;
            let mut pending = VecDeque::new();
            let mut polled = HashMap::<String, String>::new();
            let mut polled_operations = HashMap::new();
            let mut processed_operations = HashSet::new();
            let mut list_failed = false;
            let mut refreshing = false;
            let mut stale_rejected = false;
            let mut observed_backpressure = false;
            let mut retried_download = false;
            let mut download_cleanup_cancelled = false;
            let mut download_guard: Option<File> = None;
            while began.elapsed() < Duration::from_secs(150) && !finished {
                if let Some((bytes, waiting)) = jobs.sftp_credit(&case.job_id) {
                    assert!(bytes <= 256 * 1024);
                    observed_backpressure |= waiting;
                }
                let received = receiver.recv_timeout(Duration::from_millis(20)).ok();
                let mut cursor = 0;
                while let Ok(page) = jobs.sftp_snapshot(&case.job_id, cursor) {
                    for task in page.tasks {
                        let key = serde_json::to_string(&task).unwrap();
                        if polled.get(&task.id) != Some(&key) {
                            polled.insert(task.id.clone(), key);
                            pending.push_back(ToolEvent::Sftp {
                                event: Event::Transfer { task },
                                sequence: 0,
                            });
                        }
                    }
                    for operation in page.operations {
                        let key = serde_json::to_string(&operation).unwrap();
                        if polled_operations.get(&operation.request_id) != Some(&key) {
                            polled_operations.insert(operation.request_id.clone(), key);
                            pending.push_back(ToolEvent::Sftp {
                                event: Event::Operation {
                                    request_id: operation.request_id,
                                    path: operation.path,
                                    outcome: operation.outcome,
                                    message: operation.message,
                                },
                                sequence: 0,
                            });
                        }
                    }
                    if let Some(next) = page.next {
                        cursor = next;
                    } else {
                        break;
                    }
                }
                if let Some(event) = received {
                    pending.push_back(event);
                }
                let Some(event) = pending.pop_front() else {
                    continue;
                };
                serde_json::to_writer(
                    &mut output,
                    &serde_json::json!({"jobId":case.job_id,"event":event}),
                )
                .unwrap();
                writeln!(output).unwrap();
                output.flush().unwrap();
                if let ToolEvent::Sftp {
                    sequence,
                    event: sftp_event,
                } = &event
                {
                    if *sequence > 0
                        && (case.scenario != "metadata-eof"
                            || matches!(sftp_event, Event::Ready { .. }))
                    {
                        jobs.ack(&case.job_id, *sequence).unwrap();
                    }
                }
                match event {
                    ToolEvent::Output {
                        sequence, stream, ..
                    } => {
                        assert_eq!(stream, "stderr", "binary protocol entered text output");
                        jobs.ack(&case.job_id, sequence).unwrap();
                    }
                    ToolEvent::Prompt { id, .. } => {
                        jobs.respond(
                            &case.job_id,
                            &id,
                            case.answers
                                .get(answer)
                                .expect("unexpected authentication prompt")
                                .clone(),
                        )
                        .unwrap();
                        answer += 1;
                    }
                    ToolEvent::Sftp {
                        event: Event::Ready { path, .. },
                        ..
                    } => {
                        ready = true;
                        assert_eq!(path, case.remote_directory);
                        let control = jobs.sftp_control(&case.job_id).unwrap();
                        if case.scenario == "journal-publish-failure" {
                            jobs.journal().unwrap().inject_failure("cleanupIntent");
                        }
                        if case.scenario == "journal-intent-failure" {
                            jobs.journal().unwrap().inject_failure("temporaryIntent");
                        }
                        if case.scenario == "idle-eof" {
                            continue;
                        }
                        control
                            .action(Action::List {
                                request_id: "list".into(),
                                path,
                                more: false,
                            })
                            .unwrap();
                        if case.scenario == "metadata-eof" {
                            for index in 0..30 {
                                control
                                    .action(Action::List {
                                        request_id: format!("flood-{index}"),
                                        path: "/checkpoint".into(),
                                        more: false,
                                    })
                                    .unwrap();
                            }
                            continue;
                        }
                        if mutation {
                            let action = match case.scenario.as_str() {
                                "lost-mkdir-ack" | "timeout-mkdir-ack" => Action::Mkdir {
                                    request_id: "lost".into(),
                                    path: "/checkpoint/made".into(),
                                },
                                "lost-rename-ack" => Action::Rename {
                                    request_id: "lost".into(),
                                    path: "/checkpoint/empty.bin".into(),
                                    target: "/checkpoint/renamed.bin".into(),
                                },
                                "lost-rmdir-ack" => Action::Remove {
                                    request_id: "lost".into(),
                                    path: "/checkpoint/child".into(),
                                },
                                _ => Action::Remove {
                                    request_id: "lost".into(),
                                    path: "/checkpoint/empty.bin".into(),
                                },
                            };
                            control.action(action).unwrap();
                        } else if !list_fault {
                            let mut tasks = Vec::new();
                            let mut add =
                                |label: &str,
                                 path: &str,
                                 direction: &str,
                                 local: Local,
                                 overwrite: bool| {
                                    let mut task = Task::new(path.into(), direction, local, None);
                                    task.overwrite = overwrite;
                                    ids.insert(label.into(), task.view.id.clone());
                                    tasks.push(task);
                                };
                            if normal {
                                add(
                                    "download",
                                    "/checkpoint/payload.bin",
                                    "download",
                                    Local::Download(case.local_directory.join("payload.bin")),
                                    false,
                                );
                                add(
                                    "empty",
                                    "/checkpoint/empty.bin",
                                    "download",
                                    Local::Download(case.local_directory.join("empty.bin")),
                                    false,
                                );
                                add(
                                    "conflict",
                                    "/checkpoint/existing.bin",
                                    "upload",
                                    Local::Upload(File::open(&case.expected_payload_file).unwrap()),
                                    false,
                                );
                            }
                            let download_fault = case.scenario == "malformed-data-length"
                                || case.scenario == "trailing-attrs"
                                || case.scenario.starts_with("malformed-attrs-")
                                || [
                                    "truncated-download",
                                    "download-retry",
                                    "download-cleanup-residual",
                                ]
                                .contains(&case.scenario.as_str());
                            if case.scenario != "no-posix"
                                && !case.scenario.starts_with("lstat-")
                                && !download_fault
                            {
                                add(
                                    "publish",
                                    "/checkpoint/published.bin",
                                    "upload",
                                    Local::Upload(File::open(&case.expected_payload_file).unwrap()),
                                    false,
                                );
                                if case.scenario.starts_with("journal-") {
                                    add(
                                        "not-started",
                                        "/checkpoint/not-started.bin",
                                        "upload",
                                        Local::Upload(
                                            File::open(&case.expected_payload_file).unwrap(),
                                        ),
                                        false,
                                    );
                                }
                            }
                            if normal
                                || case.scenario == "no-posix"
                                || case.scenario.starts_with("lstat-")
                            {
                                add(
                                    "overwrite",
                                    "/checkpoint/existing.bin",
                                    "upload",
                                    Local::Upload(File::open(&case.expected_payload_file).unwrap()),
                                    true,
                                );
                            }
                            if download_fault {
                                let replace = case.scenario == "truncated-download";
                                if replace || case.scenario == "download-retry" {
                                    std::fs::write(
                                        case.local_directory.join("payload.bin"),
                                        b"ORIGINAL-LOCAL",
                                    )
                                    .unwrap();
                                }
                                add(
                                    "download",
                                    "/checkpoint/payload.bin",
                                    "download",
                                    Local::Download(case.local_directory.join("payload.bin")),
                                    replace,
                                );
                            }
                            if let Err(error) = control.files(tasks) {
                                assert!(
                                    (case.scenario.starts_with("malformed-")
                                        || case.scenario.starts_with("trailing-")
                                        || [
                                            "wrong-id",
                                            "server-eof",
                                            "oversize-frame",
                                            "short-frame",
                                            "no-response"
                                        ]
                                        .contains(&case.scenario.as_str()))
                                        && error.contains("连接已结束"),
                                    "unexpected submission failure in {}: {error}",
                                    case.scenario
                                );
                            }
                            if normal {
                                control
                                    .action(Action::Mkdir {
                                        request_id: "mkdir".into(),
                                        path: "/checkpoint/made".into(),
                                    })
                                    .unwrap();
                            }
                        }
                    }
                    ToolEvent::Sftp {
                        event:
                            Event::Directory {
                                request_id,
                                path,
                                entries,
                                more,
                                ..
                            },
                        ..
                    } => {
                        if case.scenario == "metadata-eof" {
                            continue;
                        }
                        if case.scenario == "missing-attrs" {
                            for entry in &entries {
                                if entry.name == "payload.bin" {
                                    assert_eq!(entry.kind, "unknown");
                                    assert!(
                                        entry.size.is_none()
                                            && entry.modified.is_none()
                                            && entry.permissions.is_none()
                                    );
                                }
                            }
                        }
                        for entry in entries {
                            assert_ne!(entry.name, ".");
                            assert_ne!(entry.name, "..");
                            assert!(protocol::safe_entry(&entry.name));
                            names.insert(entry.name);
                        }
                        if case.scenario == "checkpoint"
                            && request_id == "list"
                            && more
                            && !refreshing
                        {
                            let control = jobs.sftp_control(&case.job_id).unwrap();
                            refreshing = true;
                            control
                                .action(Action::List {
                                    request_id: "refresh".into(),
                                    path: path.clone(),
                                    more: false,
                                })
                                .unwrap();
                            control
                                .action(Action::List {
                                    request_id: "list".into(),
                                    path,
                                    more: true,
                                })
                                .unwrap();
                        } else if more {
                            if let Ok(control) = jobs.sftp_control(&case.job_id) {
                                control
                                    .action(Action::List {
                                        request_id,
                                        path,
                                        more: true,
                                    })
                                    .unwrap();
                            }
                        } else {
                            listed = true;
                        }
                    }
                    ToolEvent::Sftp {
                        event:
                            Event::Operation {
                                request_id,
                                outcome,
                                ..
                            },
                        ..
                    } => {
                        if !processed_operations.insert(format!("{request_id}:{outcome}")) {
                            continue;
                        }
                        if refreshing && request_id == "list" && outcome == "failed" {
                            stale_rejected = true;
                            continue;
                        }
                        if request_id == "list" && outcome == "failed" {
                            list_failed = true;
                            if list_fault {
                                jobs.cancel(&case.job_id);
                            }
                        }
                        if request_id == "lost" {
                            assert_eq!(outcome, "uncertain");
                            mutation_done = true;
                        } else if normal {
                            assert_eq!(
                                outcome, "completed",
                                "metadata operation {request_id} failed"
                            );
                            let action = match request_id.as_str() {
                                "mkdir" => Some(Action::Rename {
                                    request_id: "rename".into(),
                                    path: "/checkpoint/made".into(),
                                    target: "/checkpoint/renamed".into(),
                                }),
                                "rename" => Some(Action::Remove {
                                    request_id: "unlink".into(),
                                    path: "/checkpoint/link-to-payload".into(),
                                }),
                                "unlink" => Some(Action::Remove {
                                    request_id: "rmdir".into(),
                                    path: "/checkpoint/renamed".into(),
                                }),
                                "rmdir" => {
                                    mutation_done = true;
                                    None
                                }
                                _ => None,
                            };
                            if let Some(action) = action {
                                jobs.sftp_control(&case.job_id)
                                    .unwrap()
                                    .action(action)
                                    .unwrap();
                            }
                        }
                    }
                    ToolEvent::Sftp {
                        event: Event::Transfer { task },
                        ..
                    } => {
                        if case.scenario == "download-cleanup-residual"
                            && task.direction == "download"
                            && task.bytes >= 65536
                            && !download_cleanup_cancelled
                        {
                            for entry in std::fs::read_dir(&case.local_directory).unwrap() {
                                let path = entry.unwrap().path();
                                if path
                                    .file_name()
                                    .and_then(|v| v.to_str())
                                    .is_some_and(|v| v.starts_with(".suterm-download-"))
                                {
                                    use std::os::windows::fs::OpenOptionsExt;
                                    download_guard = Some(
                                        std::fs::OpenOptions::new()
                                            .read(true)
                                            .share_mode(3)
                                            .open(&path)
                                            .unwrap(),
                                    );
                                    jobs.sftp_control(&case.job_id)
                                        .unwrap()
                                        .action(Action::Cancel {
                                            task_id: task.id.clone(),
                                        })
                                        .unwrap();
                                    download_cleanup_cancelled = true;
                                    break;
                                }
                            }
                        }
                        if case.scenario == "download-retry"
                            && task.state == "failed"
                            && !retried_download
                        {
                            let control = jobs.sftp_control(&case.job_id).unwrap();
                            control
                                .action(Action::Retry {
                                    task_id: task.id.clone(),
                                    name: Some("bad:name".into()),
                                    overwrite: false,
                                })
                                .unwrap();
                            control
                                .action(Action::Retry {
                                    task_id: task.id.clone(),
                                    name: Some("renamed.bin".into()),
                                    overwrite: false,
                                })
                                .unwrap();
                            retried_download = true;
                            continue;
                        }
                        if case.scenario == "download-retry" && task.state == "completed" {
                            assert_eq!(task.path, "/checkpoint/payload.bin");
                            assert!(task
                                .destination_label
                                .as_ref()
                                .unwrap()
                                .ends_with("renamed.bin"));
                        }
                        if let Some(limit) = case.cancel_after_bytes {
                            if task.direction == "upload"
                                && task.state == "transferring"
                                && task.bytes >= limit
                                && !cancelled_task
                            {
                                jobs.sftp_control(&case.job_id)
                                    .unwrap()
                                    .action(Action::Cancel {
                                        task_id: task.id.clone(),
                                    })
                                    .unwrap();
                                cancelled_task = true;
                            }
                        }
                        if case.cancel_at_state.as_deref() == Some(task.state.as_str())
                            && task.direction == "upload"
                            && !cancelled_task
                        {
                            let control = jobs.sftp_control(&case.job_id).unwrap();
                            if case.scenario == "invalidate-close" {
                                control.invalidate();
                            } else {
                                control
                                    .action(Action::Cancel {
                                        task_id: task.id.clone(),
                                    })
                                    .unwrap();
                            }
                            cancelled_task = true;
                        }
                        if ["completed", "cancelled", "failed", "uncertain", "paused"]
                            .contains(&task.state.as_str())
                        {
                            final_tasks.insert(task.id.clone(), task);
                        }
                    }
                    ToolEvent::Finished { .. } => finished = true,
                    _ => {}
                }
                if normal && ids.len() == final_tasks.len() && !ids.is_empty() && !verified {
                    assert_eq!(final_tasks[&ids["conflict"]].state, "failed");
                    for label in ["download", "empty", "publish", "overwrite"] {
                        assert_eq!(
                            final_tasks[&ids[label]].state, "completed",
                            "{label}: {}",
                            final_tasks[&ids[label]].message
                        );
                    }
                    if case.scenario == "cleanup-failure" {
                        assert!(final_tasks[&ids["publish"]].residual.is_some());
                    }
                    let control = jobs.sftp_control(&case.job_id).unwrap();
                    let tasks = ["published", "existing"].map(|name| {
                        let task = Task::new(
                            format!("/checkpoint/{name}.bin"),
                            "download",
                            Local::Download(case.local_directory.join(format!("{name}.bin"))),
                            None,
                        );
                        ids.insert(name.into(), task.view.id.clone());
                        task
                    });
                    control.files(tasks.into()).unwrap();
                    verified = true;
                }
                if normal && verified && ids.len() == final_tasks.len() && listed && mutation_done {
                    for name in [
                        "中文 😀.txt",
                        "space 'double\".txt",
                        "back\\slash*?.txt",
                        "line\nfeed.txt",
                        "-leading.txt",
                        "page-299.txt",
                    ] {
                        assert!(names.contains(name), "missing exact remote name {name:?}");
                    }
                    for name in ["payload.bin", "published.bin", "existing.bin"] {
                        let mut actual = File::open(case.local_directory.join(name)).unwrap();
                        let mut expected = File::open(&case.expected_payload_file).unwrap();
                        let mut a = [0; 32768];
                        let mut b = [0; 32768];
                        loop {
                            let n = actual.read(&mut a).unwrap();
                            let m = expected.read(&mut b).unwrap();
                            assert_eq!(n, m);
                            assert_eq!(&a[..n], &b[..m], "downloaded bytes differ: {name}");
                            if n == 0 {
                                break;
                            }
                        }
                    }
                    assert!(std::fs::read(case.local_directory.join("empty.bin"))
                        .unwrap()
                        .is_empty());
                    jobs.cancel(&case.job_id);
                } else if !normal
                    && !mutation
                    && !natural_eof
                    && !final_tasks.is_empty()
                    && final_tasks.len() == ids.len()
                {
                    let expected = match case.scenario.as_str() {
                        "lost-link-ack" | "drop-before-link" | "journal-publish-failure" => {
                            "uncertain"
                        }
                        "cancel-write"
                        | "cancel-close"
                        | "invalidate-close"
                        | "download-cleanup-residual" => "cancelled",
                        "download-retry" => "completed",
                        _ => "failed",
                    };
                    assert!(
                        final_tasks.values().any(|task| task.state == expected
                            || expected == "failed" && task.state == "paused"),
                        "{}: expected {expected}",
                        case.scenario
                    );
                    jobs.cancel(&case.job_id);
                }
            }
            assert!(
                jobs.shutdown_and_wait(Duration::from_secs(10)),
                "owned SFTP process/thread did not clean up"
            );
            assert!(finished, "{} did not finish", case.scenario);
            if case.scenario == "download-cleanup-residual" {
                assert!(download_cleanup_cancelled);
                assert!(download_guard.is_some());
                let residual = final_tasks
                    .values()
                    .find_map(|t| t.residual.as_ref())
                    .expect("ordinary download cleanup failure lost its path");
                assert!(PathBuf::from(residual).is_file());
                assert!(!case.local_directory.join("payload.bin").exists());
                assert!(jobs
                    .journal()
                    .unwrap()
                    .page(0, false)
                    .unwrap()
                    .records
                    .iter()
                    .any(|r| r.residual.as_deref() == Some(residual.as_str())
                        && r.state == "cancelled"));
            }
            if case.scenario.starts_with("journal-") {
                let records = jobs.journal().unwrap().page(0, false).unwrap().records;
                assert!(records.iter().all(|r| !r.active));
                assert!(records.iter().any(|r| r.destination.as_deref()
                    == Some("/checkpoint/not-started.bin")
                    && r.state == "paused"));
                assert!(final_tasks.values().any(|t| t.message.contains("可靠记录")));
            }
            if mutation || case.scenario == "lost-link-ack" {
                let mut cursor = 0;
                let mut retained = false;
                loop {
                    let page = jobs
                        .sftp_snapshot(&case.job_id, cursor)
                        .expect("final snapshot released before explicit post-Finished pull");
                    if mutation {
                        retained |= page.operations.iter().any(|op| {
                            op.request_id == "lost"
                                && op.outcome == "uncertain"
                                && op.path.starts_with("/checkpoint/")
                        });
                    } else {
                        retained |= page.tasks.iter().any(|task| {
                            task.state == "uncertain"
                                && task.path == "/checkpoint/published.bin"
                                && task.residual.is_some()
                        });
                    }
                    if let Some(next) = page.next {
                        cursor = next;
                    } else {
                        break;
                    }
                }
                assert!(
                    retained,
                    "uncertain result/path lost after Finished and native cleanup"
                );
            }
            if normal {
                assert!(ready && verified && listed && mutation_done);
            }
            if case.scenario == "checkpoint" {
                assert!(
                    stale_rejected,
                    "same-path stale pagination consumed a refreshed listing"
                );
            }
            if mutation {
                assert!(
                    mutation_done,
                    "lost mutation ACK was not reported uncertain"
                );
            }
            if list_fault {
                assert!(
                    list_failed,
                    "malformed/invalid directory did not produce a request-specific failure"
                );
            }
            if case.scenario == "metadata-eof" {
                assert!(
                    observed_backpressure,
                    "fixture did not reach actual metadata credit wait"
                );
            }
            if case.scenario == "truncated-download" {
                assert_eq!(
                    std::fs::read(case.local_directory.join("payload.bin")).unwrap(),
                    b"ORIGINAL-LOCAL"
                );
            }
            if case.scenario == "download-retry" {
                assert!(retried_download);
                assert_eq!(
                    std::fs::read(case.local_directory.join("payload.bin")).unwrap(),
                    b"ORIGINAL-LOCAL"
                );
                assert_eq!(
                    std::fs::read(case.local_directory.join("renamed.bin")).unwrap(),
                    std::fs::read(&case.expected_payload_file).unwrap()
                );
            }
        }
    }
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn native_tree_fixture() {
        use crate::tool_jobs::{ConnectionFiles, ToolRequest};
        let plan: NativePlan = serde_json::from_slice(
            &std::fs::read(std::env::var_os("SUTERM_SFTP_PLAN").expect("SUTERM_SFTP_PLAN"))
                .unwrap(),
        )
        .unwrap();
        let mut output = std::io::BufWriter::new(File::create(&plan.output).unwrap());
        for case in plan.cases {
            let jobs = ToolJobs::default();
            let (sender, receiver) = mpsc::channel();
            jobs.start_internal(
                ToolRequest {
                    job_id: case.job_id.clone(),
                    host: case.host,
                    common_key_path: case.common_key_path,
                    forward: None,
                    command: String::new(),
                    timeout_ms: None,
                    output_budget: 1024 * 1024,
                    sftp: true,
                    sftp_target: None,
                },
                Arc::new(move |event| sender.send(event).is_ok()),
                Some(ConnectionFiles {
                    config: plan.config.clone(),
                    known_hosts: Some(plan.known_hosts.clone()),
                    fail_after_spawn: false,
                }),
            )
            .unwrap();
            let began = Instant::now();
            let mut ready = false;
            let mut phase = 0;
            let mut cancelled = false;
            let mut done = false;
            let mut last_version = 0;
            let mut answer = 0;
            let mut protections = HashSet::new();
            let mut listed = false;
            let mut final_state = None;
            while began.elapsed() < Duration::from_secs(120) && !done {
                if let Ok(event) = receiver.recv_timeout(Duration::from_millis(10)) {
                    serde_json::to_writer(
                        &mut output,
                        &serde_json::json!({"jobId":case.job_id,"event":event}),
                    )
                    .unwrap();
                    writeln!(output).unwrap();
                    output.flush().unwrap();
                    match event {
                        ToolEvent::Prompt { id, .. } => {
                            jobs.respond(
                                &case.job_id,
                                &id,
                                case.answers
                                    .get(answer)
                                    .expect("unexpected tree auth")
                                    .clone(),
                            )
                            .unwrap();
                            answer += 1;
                        }
                        ToolEvent::Output {
                            sequence, stream, ..
                        } => {
                            assert_eq!(stream, "stderr");
                            jobs.ack(&case.job_id, sequence).unwrap();
                        }
                        ToolEvent::Sftp { sequence, event } => {
                            if sequence > 0 {
                                jobs.ack(&case.job_id, sequence).unwrap();
                            }
                            match event {
                                Event::Ready { .. } => ready = true,
                                Event::Directory { .. } => listed = true,
                                _ => {}
                            }
                        }
                        ToolEvent::Finished { .. } => {}
                        _ => {}
                    }
                }
                if !ready {
                    continue;
                }
                let control = jobs.sftp_batch_control(&case.job_id).unwrap();
                if phase == 0 {
                    if case.scenario == "tree-journal-intent-failure" {
                        jobs.journal().unwrap().inject_failure("temporaryIntent");
                    }
                    if case.scenario == "tree-journal-publish-failure" {
                        jobs.journal().unwrap().inject_failure("cleanupIntent");
                    }
                    let upload = matches!(
                        case.scenario.as_str(),
                        "tree-roundtrip"
                            | "tree-cancel-write"
                            | "tree-cancel-close"
                            | "tree-uncertain"
                            | "tree-open-ack-lost"
                            | "tree-close-denied"
                            | "tree-journal-intent-failure"
                            | "tree-journal-publish-failure"
                    );
                    let batch = if upload {
                        let mut roots = vec![case.local_directory.join("sourceA")];
                        if case.scenario == "tree-roundtrip" {
                            roots.push(case.local_directory.join("sourceB"));
                        }
                        tree::Batch::upload(roots, "/checkpoint".into()).unwrap()
                    } else {
                        tree::Batch::download(
                            vec!["/checkpoint/treeA".into(), "/checkpoint/mixed.txt".into()],
                            case.local_directory.join("download"),
                        )
                        .unwrap()
                    };
                    control.submit_batch(batch).unwrap();
                    phase = 1;
                    let root = if upload {
                        "/checkpoint/sourceA"
                    } else {
                        "/checkpoint/treeA"
                    };
                    if case.scenario != "tree-cancel-scan" {
                        control
                            .action(Action::List {
                                request_id: "tree-browse".into(),
                                path: "/checkpoint".into(),
                                more: false,
                            })
                            .unwrap();
                        for action in [
                            Action::Mkdir {
                                request_id: "protected-child".into(),
                                path: format!("{root}/blocked"),
                            },
                            Action::Rename {
                                request_id: "protected-root".into(),
                                path: root.into(),
                                target: "/checkpoint/moved-by-mistake".into(),
                            },
                            Action::Remove {
                                request_id: "protected-parent".into(),
                                path: "/checkpoint".into(),
                            },
                            Action::Mkdir {
                                request_id: "allowed-sibling".into(),
                                path: "/checkpoint/independent".into(),
                            },
                        ] {
                            control.action(action).unwrap();
                        }
                    }
                    if case.scenario == "tree-cancel-scan" {
                        control
                            .cancel_batch(&tree::status(&control).unwrap().id)
                            .unwrap();
                        cancelled = true;
                    }
                }
                let Some(view) = tree::status(&control) else {
                    continue;
                };
                let details = tree::page(&control, &view.id, 0).unwrap();
                if view.version != last_version {
                    serde_json::to_writer(
                        &mut output,
                        &serde_json::json!({"jobId":case.job_id,"phase":phase,"batch":view}),
                    )
                    .unwrap();
                    writeln!(output).unwrap();
                    output.flush().unwrap();
                    last_version = view.version;
                }
                for operation in &control.page(0).operations {
                    if operation.request_id.starts_with("protected-") {
                        assert_eq!(operation.outcome, "failed");
                        assert!(
                            operation.message.contains("活动")
                                || operation.message.contains("排队")
                        );
                        protections.insert(operation.request_id.clone());
                    }
                    if operation.request_id == "allowed-sibling" {
                        assert_eq!(operation.outcome, "completed");
                        protections.insert(operation.request_id.clone());
                    }
                }
                if !cancelled
                    && case.scenario == "tree-cancel-write"
                    && view.bytes >= case.cancel_after_bytes.unwrap_or(32768)
                {
                    control
                        .cancel_batch(&tree::status(&control).unwrap().id)
                        .unwrap();
                    cancelled = true;
                }
                if !cancelled
                    && case.scenario == "tree-cancel-close"
                    && details
                        .entries
                        .iter()
                        .any(|entry| entry.state == "completing")
                {
                    control
                        .cancel_batch(&tree::status(&control).unwrap().id)
                        .unwrap();
                    cancelled = true;
                }
                if !cancelled
                    && case.scenario == "tree-local-cleanup-residual"
                    && view.bytes >= 65536
                {
                    fn readonly_part(root: &std::path::Path) -> Option<PathBuf> {
                        for entry in std::fs::read_dir(root).ok()? {
                            let entry = entry.ok()?;
                            let path = entry.path();
                            if path.is_dir() {
                                if let Some(part) = readonly_part(&path) {
                                    return Some(part);
                                }
                            } else if entry.file_name().to_str().is_some_and(|name| {
                                name.starts_with(".suterm-download-") && name.ends_with(".part")
                            }) {
                                let mut permissions = std::fs::metadata(&path).ok()?.permissions();
                                permissions.set_readonly(true);
                                if std::fs::set_permissions(&path, permissions).is_ok() {
                                    return Some(path);
                                }
                            }
                        }
                        None
                    }
                    if let Some(part) = readonly_part(&case.local_directory.join("download")) {
                        serde_json::to_writer(
                            &mut output,
                            &serde_json::json!({"jobId":case.job_id,"readonlyPart":part}),
                        )
                        .unwrap();
                        writeln!(output).unwrap();
                        output.flush().unwrap();
                        jobs.cancel(&case.job_id);
                        cancelled = true;
                    }
                }
                if tree::active(&view.state) {
                    continue;
                }
                // Summary polling can observe a fast terminal batch before
                // this test consumes its already-issued browse/operation events.
                // Drain those receipts instead of assuming one event per poll.
                if !matches!(
                    case.scenario.as_str(),
                    "tree-uncertain" | "tree-cancel-scan"
                ) {
                    let receipts = Instant::now();
                    while receipts.elapsed() < Duration::from_secs(3) {
                        let operations = control.page(0).operations;
                        let count = operations
                            .iter()
                            .filter(|operation| {
                                operation.request_id.starts_with("protected-")
                                    || operation.request_id == "allowed-sibling"
                            })
                            .count();
                        if listed && count == 4 {
                            break;
                        }
                        if let Ok(event) = receiver.recv_timeout(Duration::from_millis(10)) {
                            serde_json::to_writer(
                                &mut output,
                                &serde_json::json!({"jobId":case.job_id,"event":event}),
                            )
                            .unwrap();
                            writeln!(output).unwrap();
                            if let ToolEvent::Sftp { sequence, event } = event {
                                if sequence > 0 {
                                    jobs.ack(&case.job_id, sequence).unwrap();
                                }
                                if matches!(event, Event::Directory { .. }) {
                                    listed = true;
                                }
                            }
                        }
                    }
                    for operation in control.page(0).operations {
                        if operation.request_id.starts_with("protected-") {
                            assert_eq!(operation.outcome, "failed");
                            protections.insert(operation.request_id);
                        } else if operation.request_id == "allowed-sibling" {
                            assert_eq!(operation.outcome, "completed");
                            protections.insert(operation.request_id);
                        }
                    }
                }
                let mut cursor = 0;
                loop {
                    let page = tree::page(&control, &view.id, cursor).unwrap();
                    let next = page.next;
                    serde_json::to_writer(
                        &mut output,
                        &serde_json::json!({"jobId":case.job_id,"phase":phase,"page":page}),
                    )
                    .unwrap();
                    writeln!(output).unwrap();
                    if let Some(next) = next {
                        cursor = next;
                    } else {
                        break;
                    }
                }
                output.flush().unwrap();
                if case.scenario == "tree-roundtrip" && phase == 1 {
                    assert_eq!(view.state, "completed");
                    assert!(view.completed > 64);
                    control
                        .submit_batch(
                            tree::Batch::download(
                                vec!["/checkpoint/treeA".into(), "/checkpoint/mixed.txt".into()],
                                case.local_directory.join("download"),
                            )
                            .unwrap(),
                        )
                        .unwrap();
                    phase = 2;
                    last_version = 0;
                    continue;
                }
                let expected = match case.scenario.as_str() {
                    "tree-empty-pages" | "tree-repeat" | "tree-invalid-name" | "tree-depth" => {
                        "failed"
                    }
                    "tree-conflicts" | "tree-invalid-utf8" | "tree-permission"
                    | "tree-source-change" => "partial",
                    "tree-cancel-scan" | "tree-cancel-write" | "tree-cancel-close" => "cancelled",
                    "tree-uncertain" | "tree-journal-publish-failure" => "uncertain",
                    "tree-open-ack-lost"
                    | "tree-local-cleanup-residual"
                    | "tree-close-denied"
                    | "tree-journal-intent-failure" => "paused",
                    _ => "completed",
                };
                assert_eq!(view.state, expected, "{}: {}", case.scenario, view.message);
                if case.scenario == "tree-permission" && view.direction == "download" {
                    let store = jobs.journal().unwrap();
                    let mut cursor = 0;
                    let mut found = false;
                    loop {
                        let page = store.page(cursor, false).unwrap();
                        found |= page.records.iter().any(|r| {
                            r.source.as_deref() == Some("/checkpoint/treeA/scan-denied")
                                && r.state == "failed"
                        });
                        if let Some(next) = page.next {
                            cursor = next;
                        } else {
                            break;
                        }
                    }
                    assert!(found, "scan permission failure lost its exact durable path");
                }
                if expected == "cancelled" {
                    assert!(cancelled);
                }
                if case.scenario == "tree-local-cleanup-residual" {
                    assert!(cancelled);
                    assert!(view
                        .residual
                        .as_ref()
                        .is_some_and(|path| std::path::Path::new(path).is_file()));
                }
                if case.scenario == "tree-open-ack-lost" || case.scenario == "tree-close-denied" {
                    assert!(view.residual.as_deref().is_some_and(|path| path
                        .starts_with("/checkpoint/sourceA/.suterm-upload-")
                        && path.ends_with(".part")));
                }
                if expected == "uncertain" {
                    assert!(view
                        .uncertain_path
                        .as_deref()
                        .is_some_and(|path| path.starts_with("/checkpoint/sourceA/")));
                    assert!(control
                        .submit_batch(
                            tree::Batch::upload(
                                vec![case.local_directory.join("sourceA")],
                                "/checkpoint".into()
                            )
                            .unwrap()
                        )
                        .is_err());
                }
                assert!(
                    control.page(0).tasks.is_empty(),
                    "tree leaked child tasks into legacy snapshots"
                );
                final_state = Some(view);
                done = true;
            }
            assert!(
                done,
                "tree native case did not reach final state: {}",
                case.scenario
            );
            jobs.cancel(&case.job_id);
            assert!(
                jobs.shutdown_and_wait(Duration::from_secs(10)),
                "tree process cleanup failed"
            );
            let control = jobs.sftp_batch_control(&case.job_id).unwrap();
            let view = tree::status(&control).unwrap();
            assert_eq!(view.state, final_state.unwrap().state);
            if view.state == "uncertain" {
                tree::acknowledge(&control, &view.id).unwrap();
                assert!(tree::status(&control).unwrap().verified);
            }
            if !matches!(
                case.scenario.as_str(),
                "tree-uncertain" | "tree-cancel-scan"
            ) {
                assert_eq!(protections.len(), 4, "protection requests omitted");
                assert!(listed, "browse did not interleave with batch");
            }
        }
    }
}
