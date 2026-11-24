#[cfg(test)]
#[path = "sftp_resume_native.rs"]
mod resume_native;
#[path = "sftp_tree.rs"]
pub(crate) mod tree;
#[path = "sftp_maintenance.rs"]
pub(crate) mod maintenance;
#[path = "sftp_workspace.rs"]
pub(crate) mod workspace;
#[path = "sftp_rate.rs"]
mod rate;
#[path = "sftp_relay.rs"]
pub(crate) mod relay;
use crate::{
    sftp_protocol::{self as protocol, Entry, Handle, Protocol},
    tool_jobs::{Job, ToolEvent, ToolJobs},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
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
    Queue {
        state: String,
    },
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
    pub phase_progress: Option<PhaseProgress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remote_copy: Option<&'static str>,
}
/// Live observation only; never part of recovery authority or a checkpoint.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PhaseProgress {
    pub stage: String,
    pub role: String,
    pub path: Option<String>,
    pub done: u64,
    pub total: Option<u64>,
    pub checks_done: Option<usize>,
    pub checks_total: Option<usize>,
}
impl PhaseProgress {
    fn new(stage: &str, role: &str, path: Option<String>, done: u64, total: Option<u64>) -> Self {
        Self {
            stage: stage.into(),
            role: role.into(),
            path,
            done,
            total,
            checks_done: None,
            checks_total: None,
        }
    }
}
#[derive(Serialize)]
pub struct TaskPage {
    pub tasks: Vec<TaskView>,
    pub operations: Vec<OperationView>,
    pub next: Option<usize>,
    #[serde(rename = "pauseState")]
    pub pause_state: String,
    #[serde(rename = "relayPending")]
    pub relay_pending: bool,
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
    Maintenance(maintenance::Envelope),
    InspectDirectory {
        path: String,
        reply: SyncSender<Result<Vec<Entry>, String>>,
    },
    Batch(tree::Batch),
    Action(Action),
    Files(Vec<Task>),
    DownloadDestination {
        task_id: String,
        destination: PathBuf,
        overwrite: bool,
    },
    UploadSource {
        task_id: String,
        source: File,
        label: String,
        name: Option<String>,
        overwrite: bool,
    },
}
pub struct Control {
    maintenance_cancelled: AtomicBool,
    maintenance_busy: AtomicBool,
    sender: SyncSender<Command>,
    receiver: Mutex<Option<Receiver<Command>>>,
    alive: Arc<AtomicBool>,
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
    batch_write_cancel: Mutex<Arc<AtomicBool>>,
    batch_pause: AtomicUsize,
    #[cfg(test)]
    tree_continue_gap: AtomicUsize,
    journal: Mutex<Option<Result<crate::sftp_journal::Context, String>>>,
    pause: AtomicUsize,
    transfer_limit: AtomicUsize,
    relay_pending: AtomicBool,
    protocol_ready: AtomicBool,
    safe_publish: AtomicBool,
    copy_data: AtomicBool,
    publishing: AtomicBool,
}
impl Default for Control {
    fn default() -> Self {
        let (sender, receiver) = mpsc::sync_channel(32);
        Self {
            maintenance_cancelled: AtomicBool::new(false),
            maintenance_busy: AtomicBool::new(false),
            sender,
            receiver: Mutex::new(Some(receiver)),
            alive: Arc::new(AtomicBool::new(true)),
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
            batch_write_cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            batch_pause: AtomicUsize::new(0),
            #[cfg(test)]
            tree_continue_gap: AtomicUsize::new(0),
            pause: AtomicUsize::new(0),
            transfer_limit: AtomicUsize::new(0),
            relay_pending: AtomicBool::new(false),
            protocol_ready: AtomicBool::new(false),
            safe_publish: AtomicBool::new(false),
            copy_data: AtomicBool::new(false),
            publishing: AtomicBool::new(false),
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
        // A false flag after completion implies the worker already stored its summary.
        let relay_pending = self.relay_pending.load(Ordering::Acquire);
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
                pause_state: self.pause_state().into(),
                relay_pending,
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
            pause_state: self.pause_state().into(),
            relay_pending,
        }
    }
    pub(crate) fn invalidate(&self) {
        // Store writers may be waiting while holding submission. Publish the
        // stop signal before acquiring that mutex so they can leave the wait.
        self.alive.store(false, Ordering::Release);
        let _submission = self.submission.lock().unwrap_or_else(|e| e.into_inner());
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
    fn pause_state(&self) -> &'static str {
        match self.pause.load(Ordering::Acquire) {
            1 => "pausing",
            2 => "paused",
            _ => "running",
        }
    }
    fn set_pause(&self, paused: bool) -> Result<(), String> {
        let _guard = self.submission.lock().map_err(|_| "文件状态不可用")?;
        self.check()?;
        if paused
            && (self.batch_busy.load(Ordering::Acquire) || self.selecting.load(Ordering::Acquire))
        {
            return Err(
                "目录批次或系统选择器正在使用此连接，请先完成或取消后暂停普通文件队列".into(),
            );
        }
        if paused && self.publishing.load(Ordering::Acquire) {
            return Err("目标正在发布，不能回退到暂停；请等待确定结果".into());
        }
        self.pause
            .store(if paused { 1 } else { 0 }, Ordering::Release);
        Ok(())
    }
    fn send(&self, command: Command) -> Result<(), String> {
        let _submission = self.submission.lock().map_err(|_| "文件请求状态不可用")?;
        self.check()?;
        self.sender
            .try_send(command)
            .map_err(|_| "文件请求队列已满或连接已结束".into())
    }
    pub(crate) fn ensure_queue_ready(&self, add_count: usize) -> Result<(), String> {
        let _submission = self.submission.lock().map_err(|_| "文件状态不可用")?;
        self.check()?;
        if self.pause.load(Ordering::Acquire) != 0 {
            return Err("普通文件队列已暂停，请先继续后再选择文件".into());
        }
        if self.selecting.load(Ordering::Acquire) {
            return Err("此连接已有文件选择器打开".into());
        }
        if self
            .count
            .load(Ordering::Acquire)
            .checked_add(add_count)
            .is_none_or(|n| n > QUEUE_LIMIT)
        {
            return Err("每条连接最多排队64个文件，请等待完成后再选择".into());
        }
        Ok(())
    }
    pub(crate) fn ensure_batch_ready(&self) -> Result<(), String> {
        let _submission = self.submission.lock().map_err(|_| "批次提交状态不可用")?;
        self.check()?;
        if self.pause.load(Ordering::Acquire) != 0 {
            return Err("普通文件队列已暂停，请先继续后再启动目录批次".into());
        }
        if self.selecting.load(Ordering::Acquire) {
            return Err("此连接已有文件选择器打开".into());
        }
        if self.batch_busy.load(Ordering::Acquire)
            && tree::status(self).is_none_or(|batch| tree::retained(&batch))
        {
            return Err("当前连接已有目录批次，请等待完成或取消".into());
        }
        if tree::status(self).is_some_and(|b| b.state == "uncertain" && !b.verified) {
            return Err("请先人工核实上个目录批次的结果并明确标记已核实".into());
        }
        Ok(())
    }
    pub(crate) fn all_tasks(&self) -> (Vec<TaskView>, String, Option<tree::View>) {
        let tasks = self
            .snapshots
            .lock()
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        (tasks, self.pause_state().into(), tree::status(self))
    }
    pub(crate) fn list_directory_once(
        &self,
        path: &str,
        timeout: Duration,
    ) -> Result<Vec<Entry>, String> {
        protocol::path(path)?;
        if !path.starts_with('/') {
            return Err("远端目录路径必须以 / 开头".into());
        }
        let (tx, rx) = mpsc::sync_channel(1);
        self.send(Command::InspectDirectory {
            path: path.to_owned(),
            reply: tx,
        })?;
        rx.recv_timeout(timeout)
            .map_err(|_| "远端目录读取超时或连接尚未就绪".to_string())?
    }
    pub(crate) fn cancel_batch_by_id(&self, batch_id: &str) -> Result<(), String> {
        self.cancel_batch(batch_id)
    }
    #[cfg(test)]
    pub(crate) fn record_task_for_test(&self, task: TaskView) {
        self.record(task);
    }
    #[cfg(test)]
    pub(crate) fn update_batch_state_for_test(&self, state: &str, message: &str) {
        if let Some(shared) = self.batch.lock().unwrap().clone() {
            let mut snap = shared.lock().unwrap();
            snap.view.state = state.into();
            snap.view.message = message.into();
            snap.view.version += 1;
        }
        if matches!(state, "completed" | "failed" | "cancelled") {
            self.batch_busy.store(false, Ordering::Release);
        }
    }
    pub(crate) fn action(&self, action: Action) -> Result<(), String> {
        self.check()?;
        if self.pause.load(Ordering::Acquire) != 0
            && matches!(
                &action,
                Action::Mkdir { .. }
                    | Action::Rename { .. }
                    | Action::Remove { .. }
                    | Action::Retry { .. }
            )
        {
            return Err("普通文件队列已暂停，请先继续或取消任务再修改文件".into());
        }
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
    RelayStage(File),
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
    recovery: Option<crate::sftp_resume::Session>,
    seed: Option<crate::sftp_resume::Session>,
    seed_file: Option<File>,
    restart: bool,
    recovery_id: Option<String>,
    tree_recovery: Option<Arc<Mutex<crate::sftp_tree_resume::Session>>>,
    relay: Option<relay::Leg>,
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
                phase_progress: None,
                remote_copy: None,
            },
            local,
            overwrite: false,
            batch: None,
            batch_id: None,
            source_label: None,
            journal: None,
            recovery: None,
            seed: None,
            seed_file: None,
            restart: false,
            recovery_id: None,
            tree_recovery: None,
            relay: None,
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
                local.clone()
            },
            self.overwrite,
            Vec::new(),
        )?);
        if self.batch.is_none() && self.relay.is_none() {
            let (source, destination) = if upload {
                (local.clone(), Some(self.view.path.clone()))
            } else {
                (Some(self.view.path.clone()), local.clone())
            };
            if self.seed.is_none()
                && self.recovery.is_none()
                && [&source, &destination]
                    .iter()
                    .any(|p| p.as_ref().is_some_and(|p| p.len() > 16384))
            {
                self.view.message =
                    "路径超出恢复资料预算；沿用普通从头传输，本任务没有恢复资格".into();
                return Ok(());
            }
            let retry = self.recovery.is_some();
            let mut session = context.store.recovery()?.create(
                context,
                &self.view.id,
                &self.view.direction,
                source,
                destination,
                self.recovery.as_ref().or(self.seed.as_ref()),
            )?;
            if self.restart || retry {
                session.change(|r| {
                    r.sha256 = None;
                    r.total = None;
                    r.offset = 0;
                    r.prefix_sha256 = None;
                    r.temporary = None;
                    r.seed = None;
                })?;
            }
            self.recovery = Some(session);
            self.recovery_id = self.recovery.as_ref().map(|r| r.record.id.clone());
        }
        Ok(())
    }
    fn has_flow(&self) -> bool {
        self.recovery.is_some() || self.tree_recovery.is_some() || self.relay.is_some()
    }
    fn flow_checkpoint(&mut self, offset: u64, hash: &Sha256) -> Result<(), String> {
        if self.relay.is_some() {
            return Ok(());
        }
        if let Some(session) = &self.tree_recovery {
            let mut session = session
                .lock()
                .map_err(|_| "directory recovery state unavailable")?;
            let mut checkpoint = session
                .checkpoint
                .clone()
                .ok_or("directory checkpoint missing")?;
            checkpoint.offset = offset;
            checkpoint.prefix_sha256 = Some(crate::sftp_resume::hex(hash));
            checkpoint.seed = None;
            checkpoint.phase = "transferring".into();
            session.checkpoint(checkpoint)
        } else {
            self.recovery
                .as_mut()
                .ok_or("recovery missing")?
                .checkpoint(offset, hash)
        }
    }
    fn flow_baseline(&mut self, total: u64, digest: String) -> Result<(), String> {
        if let Some(relay) = self.relay.as_mut() {
            relay.baseline = Some((total, digest));
            return Ok(());
        }
        if let Some(session) = &self.tree_recovery {
            let mut session = session
                .lock()
                .map_err(|_| "directory recovery state unavailable")?;
            let mut checkpoint = session
                .checkpoint
                .clone()
                .ok_or("directory checkpoint missing")?;
            checkpoint.total = Some(total);
            checkpoint.sha256 = Some(digest);
            checkpoint.phase = "baseline".into();
            session.checkpoint(checkpoint)
        } else {
            self.recovery
                .as_mut()
                .ok_or("recovery missing")?
                .change(|r| {
                    r.total = Some(total);
                    r.sha256 = Some(digest);
                    r.phase = "baseline".into();
                })
        }
    }
    fn flow_state(&mut self, state: &str, message: &str) -> Result<(), String> {
        if let Some(session) = &self.tree_recovery {
            let mut session = session
                .lock()
                .map_err(|_| "directory recovery state unavailable")?;
            if state == "completed" || session.record.terminal() {
                Ok(())
            } else if state == "abandoned" {
                session.abandon()
            } else if state == "uncertain" {
                session.node(
                    self.batch.ok_or("directory node missing")?,
                    crate::sftp_tree_resume::Progress {
                        state: "uncertain".into(),
                        bytes: self.view.bytes,
                        message: message.into(),
                        residual: self.view.residual.clone(),
                        identity: None,
                    },
                )?;
                session.state(state, "publishing", message)
            } else {
                session.state(
                    state,
                    if state == "uncertain" {
                        "publishing"
                    } else {
                        "transferring"
                    },
                    message,
                )
            }
        } else {
            self.recovery
                .as_mut()
                .map_or(Ok(()), |r| r.state(state, message))
        }
    }
    fn phase(&mut self, phase: &str, temporary: Option<String>) -> Result<(), String> {
        if let Some(session) = &self.tree_recovery {
            let mut session = session
                .lock()
                .map_err(|_| "directory recovery state unavailable")?;
            let mut checkpoint = session
                .checkpoint
                .clone()
                .ok_or("directory checkpoint missing")?;
            if let Some(path) = &temporary {
                checkpoint.seed = checkpoint.seed();
                checkpoint.temporary = Some(path.clone());
                checkpoint.offset = 0;
                checkpoint.prefix_sha256 = Some(crate::sftp_resume::hex(&Sha256::new()));
            }
            checkpoint.phase = if phase == "publishIntent" {
                "publishing"
            } else {
                phase
            }
            .into();
            session.checkpoint(checkpoint)?;
        }
        if let Some(recovery) = self.recovery.as_mut() {
            recovery.change(|r| {
                if let Some(p) = temporary.as_ref() {
                    r.temporary = Some(p.clone());
                    r.offset = 0;
                    r.prefix_sha256 = Some(crate::sftp_resume::hex(&Sha256::new()));
                }
                r.phase = if phase == "publishIntent" {
                    "publishing"
                } else {
                    phase
                }
                .into();
            })?;
        }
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
fn wait_progress(job: &Job, task: &mut Task, stage: &str) {
    task.view.phase_progress = Some(PhaseProgress::new(stage, "metadata", None, 0, None));
    update(job, task);
}
fn finish_task_record(job: &Job, task: &mut Task) {
    task.view.phase_progress = None;
    if let Some(recovery) = task.recovery.as_mut() {
        let state = match task.view.state.as_str() {
            "completed" => "completed",
            "uncertain" => "uncertain",
            "cancelled" => "abandoned",
            "paused" | "interrupted" => "interrupted",
            _ => "failed",
        };
        if let Err(error) = recovery.state(state, &task.view.message) {
            if task.view.state == "completed" {
                task.view.state = "uncertain".into();
            }
            task.view.message = format!("{}；{error}", task.view.message);
            job.cancel(crate::tool_jobs::EndReason::Failed, &error);
        }
    }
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
    if let Some(leg) = task.relay.take() {
        leg.finish(&task.view);
        task.local = Local::Invalid("请重新选择远端文件并发起新的复制".into());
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
    owned_temporary: Option<crate::sftp_local::OrdinaryTemporary>,
    part: Option<String>,
    publishing: bool,
    started: Instant,
    progress: Instant,
    flow: Option<Flow>,
}
impl Active {
    fn needs_data_window(&self) -> bool {
        self.flow
            .as_ref()
            .is_none_or(|flow| flow.stage == Stage::Transfer && flow.position < flow.total)
    }
}
#[derive(PartialEq)]
enum Stage {
    Baseline,
    Seed,
    Transfer,
    Verify,
    SourceCheck,
}
struct Flow {
    stage: Stage,
    hash: Sha256,
    position: u64,
    total: u64,
    baseline: Option<String>,
    expected: Option<(u64, String)>,
    seed: Option<crate::sftp_resume::Seed>,
    seed_file: Option<File>,
    seed_remote: Option<Handle>,
    last_checkpoint: u64,
}
impl Flow {
    fn phase_progress(&self, task: &Task) -> Option<PhaseProgress> {
        let (stage, role, total) = match self.stage {
            Stage::Baseline => ("baseline", "source", self.total),
            Stage::Seed => ("prefixCopy", "oldPrefix", self.seed.as_ref()?.offset),
            Stage::Verify => ("verify", "temporary", self.total),
            Stage::SourceCheck => ("sourceRecheck", "source", self.total),
            Stage::Transfer => return None,
        };
        let path = match self.stage {
            Stage::Seed => self.seed.as_ref().map(|seed| seed.temporary.clone()),
            Stage::Verify => task
                .recovery
                .as_ref()
                .and_then(|s| s.record.temporary.clone())
                .or_else(|| {
                    task.tree_recovery
                        .as_ref()?
                        .lock()
                        .ok()?
                        .checkpoint
                        .as_ref()?
                        .temporary
                        .clone()
                }),
            _ if task.view.direction == "upload" => match &task.local {
                Local::TreeUpload {
                    grant, relative, ..
                } => Some(grant.label.join(relative).display().to_string()),
                _ => task.source_label.clone(),
            },
            _ => Some(task.view.path.clone()),
        };
        Some(PhaseProgress::new(
            stage,
            role,
            path,
            self.position,
            Some(total),
        ))
    }
    fn new(task: &mut Task) -> Self {
        let record = task.recovery.as_ref().map(|s| &s.record);
        let tree = task
            .tree_recovery
            .as_ref()
            .map(|session| session.lock().unwrap());
        let expected = tree
            .as_ref()
            .and_then(|s| {
                let node = s.plan.nodes.get(task.batch?)?;
                Some((node.size?, node.sha256.clone()?))
            })
            .or_else(|| record.and_then(|r| Some((r.total?, r.sha256.clone()?))))
            .or_else(|| task.relay.as_ref().and_then(|leg| leg.baseline.clone()));
        let seed = if task.restart {
            None
        } else {
            tree.as_ref()
                .and_then(|s| s.checkpoint.as_ref()?.seed())
                .or_else(|| record.and_then(|r| r.seed()))
        };
        Self {
            stage: Stage::Baseline,
            hash: Sha256::new(),
            position: 0,
            total: 0,
            baseline: None,
            expected,
            seed,
            seed_file: task.seed_file.take(),
            seed_remote: None,
            last_checkpoint: 0,
        }
    }
}
struct Actor<'a> {
    job: &'a Arc<Job>,
    control: Arc<Control>,
    protocol: Protocol<File, File>,
    listings: VecDeque<Listing>,
    queue: VecDeque<Task>,
    history: VecDeque<Task>,
    active: Option<Active>,
    tree: Option<tree::Batch>,
    pacer: rate::DataPacer,
}
impl Actor<'_> {
    fn ordinary_advance(&mut self, active: &mut Active) -> Result<bool, String> {
        let mut flow = active.flow.take().ok_or("恢复阶段状态缺失")?;
        active.task.view.phase_progress = flow.phase_progress(&active.task);
        let result = (|| -> Result<bool, String> {
            let upload = active.task.view.direction == "upload";
            let handle = active.remote.as_ref().ok_or("远端句柄不可用")?;
            if flow.stage == Stage::Seed {
                let seed = flow.seed.as_ref().ok_or("恢复前缀资料缺失")?;
                if flow.position < seed.offset {
                    let count = (seed.offset - flow.position).min(protocol::CHUNK as u64) as usize;
                    let bytes = if upload {
                        if flow.seed_remote.is_none() {
                            let attrs = self.protocol.lstat(&seed.temporary)?;
                            if protocol::kind(&attrs) != "file" {
                                return Err("旧临时对象已不是普通文件；未修改旧对象".into());
                            }
                            flow.seed_remote = Some(self.protocol.open(&seed.temporary, false)?);
                            let attrs = self.protocol.fstat(flow.seed_remote.as_ref().unwrap())?;
                            if protocol::kind(&attrs) != "file"
                                || attrs.get_size().is_none_or(|n| n < seed.offset)
                            {
                                return Err("旧临时对象大小/类型不符合可信前缀".into());
                            }
                        }
                        ensure_modification_allowed(self.job, &self.control)?;
                        self.protocol.copy_data(
                            flow.seed_remote.as_ref().unwrap(),
                            handle,
                            flow.position,
                            count as u64,
                        )?;
                        ensure_modification_allowed(self.job, &self.control)?;
                        let bytes = self.protocol.read(handle, flow.position)?;
                        if bytes.len() != count {
                            return Err("新临时对象复制范围不完整，未发布".into());
                        }
                        bytes
                    } else {
                        let source = flow.seed_file.as_mut().ok_or("请重新选择旧本地临时文件")?;
                        let mut bytes = vec![0; count];
                        source
                            .read_exact(&mut bytes)
                            .map_err(|e| format!("旧本地前缀不完整：{e}"))?;
                        ensure_modification_allowed(self.job, &self.control)?;
                        active
                            .file
                            .as_mut()
                            .unwrap()
                            .write_all(&bytes)
                            .map_err(|e| e.to_string())?;
                        bytes
                    };
                    flow.hash.update(&bytes);
                    flow.position += bytes.len() as u64;
                    active.task.view.phase_progress = flow.phase_progress(&active.task);
                    if active.progress.elapsed() >= Duration::from_millis(100) {
                        update(self.job, &active.task);
                        active.progress = Instant::now();
                    }
                    return Ok(false);
                }
                if crate::sftp_resume::hex(&flow.hash) != seed.prefix_sha256 {
                    return Err("旧临时文件完整前缀 SHA-256 不一致；未写入或删除旧对象".into());
                }
                if let Some(handle) = flow.seed_remote.take() {
                    if let Err(error) = self.protocol.close(handle) {
                        self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                        return Err(error);
                    }
                }
                flow.seed_file.take();
                wait_progress(self.job, &mut active.task, "saving");
                if upload {
                    active
                        .file
                        .as_mut()
                        .unwrap()
                        .seek(SeekFrom::Start(seed.offset))
                        .map_err(|e| e.to_string())?;
                } else {
                    active
                        .file
                        .as_mut()
                        .unwrap()
                        .sync_data()
                        .map_err(|e| e.to_string())?;
                }
                active.task.view.bytes = seed.offset;
                active.task.flow_checkpoint(seed.offset, &flow.hash)?;
                if let Some(recovery) = active.task.recovery.as_mut() {
                    recovery.change(|r| r.seed = None)?;
                }
                active.task.seed.take();
                flow.last_checkpoint = seed.offset;
                flow.stage = Stage::Transfer;
                active.task.view.phase_progress = None;
                active.task.view.state = "transferring".into();
                active.task.view.message =
                    "可信前缀已复制到新的独占临时文件；旧临时文件保留".into();
                update(self.job, &active.task);
                return Ok(false);
            }
            let source = matches!(
                flow.stage,
                Stage::Baseline | Stage::Transfer | Stage::SourceCheck
            );
            let transfer = flow.stage == Stage::Transfer;
            let window = flow
                .total
                .saturating_sub(flow.position)
                .min(protocol::PIPELINE_BYTES as u64) as usize;
            let job = self.job;
            let control = &self.control;
            let may_continue = || {
                !Self::task_cancel_requested(job, control, &active.task)
                    && if active.task.batch.is_some() {
                        control.batch_pause.load(Ordering::Acquire) == 0
                    } else {
                        control.pause.load(Ordering::Acquire) == 0
                    }
            };
            if !may_continue() {
                return Ok(false);
            }
            if transfer && window != 0 {
                self.pacer.charge(window, Instant::now());
            }
            let mut bytes = if source && !upload || !source && upload {
                if window == 0 {
                    // Keep the EOF probe: the size from FSTAT is a bound, not
                    // evidence that the opened file still ends at that byte.
                    self.protocol.read(handle, flow.position)?
                } else {
                    self.protocol
                        .read_window(handle, flow.position, window, may_continue)?
                }
            } else if transfer && upload && window != 0 {
                let mut bytes = vec![0; window];
                active
                    .file
                    .as_mut()
                    .unwrap()
                    .read_exact(&mut bytes)
                    .map_err(|e| format!("读取本地上传源失败，未发布目标：{e}"))?;
                bytes
            } else {
                let mut bytes = vec![0; protocol::CHUNK];
                let n = active
                    .file
                    .as_mut()
                    .unwrap()
                    .read(&mut bytes)
                    .map_err(|e| e.to_string())?;
                bytes.truncate(n);
                bytes
            };
            if !bytes.is_empty() {
                if flow
                    .position
                    .checked_add(bytes.len() as u64)
                    .is_none_or(|n| n > flow.total)
                {
                    return Err("源或临时文件超出已确认大小，未发布目标".into());
                }
                let mut write_failure = None;
                if transfer {
                    if !may_continue() {
                        if upload {
                            active
                                .file
                                .as_mut()
                                .unwrap()
                                .seek(SeekFrom::Start(flow.position))
                                .map_err(|e| e.to_string())?;
                        }
                        return Ok(false);
                    }
                    ensure_modification_allowed(self.job, &self.control)?;
                    if upload {
                        let outcome = self.protocol.write_window(handle, flow.position, &bytes);
                        bytes.truncate(outcome.acknowledged);
                        write_failure = outcome.failure;
                    } else {
                        active
                            .file
                            .as_mut()
                            .unwrap()
                            .write_all(&bytes)
                            .map_err(|e| e.to_string())?;
                    }
                }
                flow.hash.update(&bytes);
                flow.position += bytes.len() as u64;
                if transfer {
                    active.task.view.bytes = flow.position;
                    active.task.view.speed = (flow.position as f64
                        / active.started.elapsed().as_secs_f64().max(0.001))
                        as u64;
                    if active.task.relay.is_none()
                        && (flow.position - flow.last_checkpoint >= 1024 * 1024
                            || write_failure.is_some() && flow.position > flow.last_checkpoint)
                    {
                        wait_progress(self.job, &mut active.task, "saving");
                        if !upload {
                            active
                                .file
                                .as_mut()
                                .unwrap()
                                .sync_data()
                                .map_err(|e| e.to_string())?;
                        }
                        active.task.flow_checkpoint(flow.position, &flow.hash)?;
                        flow.last_checkpoint = flow.position;
                        active.task.view.phase_progress = flow.phase_progress(&active.task);
                    }
                }
                if let Some(failure) = write_failure {
                    return Err(failure);
                }
                if active.progress.elapsed() >= Duration::from_millis(100) {
                    active.task.view.phase_progress = flow.phase_progress(&active.task);
                    update(self.job, &active.task);
                    active.progress = Instant::now();
                }
                return Ok(false);
            }
            if flow.position != flow.total {
                return Err("源或临时文件提前结束，未发布目标".into());
            }
            let digest = crate::sftp_resume::hex(&flow.hash);
            match flow.stage {
                Stage::Baseline => {
                    if flow
                        .expected
                        .as_ref()
                        .is_some_and(|(n, hash)| *n != flow.total || hash != &digest)
                    {
                        return Err(if active.task.relay.is_some() {
                            "复制暂存内容 SHA-256 与远端源基线不一致，未发布目标"
                        } else {
                            "重新选择的完整源内容 SHA-256 与原基线不一致；不能续传，请核实后从头开始新传输"
                        }.into());
                    }
                    if !upload {
                        let attrs = self.protocol.fstat(handle)?;
                        if protocol::kind(&attrs) != "file" || attrs.get_size() != Some(flow.total)
                        {
                            return Err("远端源句柄在完整校验时改变".into());
                        }
                    }
                    wait_progress(self.job, &mut active.task, "saving");
                    active.task.flow_baseline(flow.total, digest.clone())?;
                    flow.baseline = Some(digest);
                    flow.position = 0;
                    flow.hash = Sha256::new();
                    active
                        .file
                        .as_mut()
                        .unwrap()
                        .seek(SeekFrom::Start(0))
                        .map_err(|e| e.to_string())?;
                    flow.stage = if flow.seed.is_some() {
                        Stage::Seed
                    } else {
                        Stage::Transfer
                    };
                    active.task.view.state = if flow.stage == Stage::Seed {
                        "verifying"
                    } else {
                        "transferring"
                    }
                    .into();
                    active.task.view.message = if flow.stage == Stage::Seed {
                        "正在只读复用旧前缀并校验新的独占临时文件"
                    } else {
                        "完整源 SHA-256 基线已建立"
                    }
                    .into();
                    active.task.view.phase_progress = flow.phase_progress(&active.task);
                    update(self.job, &active.task);
                    Ok(false)
                }
                Stage::Transfer => {
                    if flow.baseline.as_deref() != Some(&digest) {
                        return Err("传输内容与完整源 SHA-256 基线不一致；未发布".into());
                    }
                    wait_progress(self.job, &mut active.task, "saving");
                    if !upload {
                        active
                            .file
                            .as_mut()
                            .unwrap()
                            .sync_data()
                            .map_err(|e| e.to_string())?;
                    }
                    active.task.flow_checkpoint(flow.position, &flow.hash)?;
                    flow.last_checkpoint = flow.position;
                    flow.stage = Stage::Verify;
                    flow.position = 0;
                    flow.hash = Sha256::new();
                    if !upload {
                        active
                            .file
                            .as_mut()
                            .unwrap()
                            .seek(SeekFrom::Start(0))
                            .map_err(|e| e.to_string())?;
                    }
                    active.task.view.state = "verifying".into();
                    active.task.view.message =
                        "正在完整回读临时文件校验 SHA-256；校验成功后才发布目标".into();
                    active.task.view.phase_progress = flow.phase_progress(&active.task);
                    update(self.job, &active.task);
                    Ok(false)
                }
                Stage::Verify => {
                    if flow.baseline.as_deref() != Some(&digest) {
                        return Err("临时文件完整 SHA-256 不一致；未发布目标".into());
                    }
                    if !upload && (active.task.tree_recovery.is_some() || active.task.relay.is_some()) {
                        let old = active.remote.take().ok_or("remote source handle missing")?;
                        tree::close_handle(&mut self.protocol, old)?;
                        tree::remote_parents(&mut self.protocol, &active.task.view.path)?;
                        if protocol::kind(&self.protocol.lstat(&active.task.view.path)?) != "file" {
                            return Err("安全阻断：原远端源路径不再是普通文件".into());
                        }
                        active.remote = Some(self.protocol.open(&active.task.view.path, false)?);
                        let attrs = self.protocol.fstat(active.remote.as_ref().unwrap())?;
                        if protocol::kind(&attrs) != "file" || attrs.get_size() != Some(flow.total)
                        {
                            return Err("原远端源路径大小或类型改变".into());
                        }
                        flow.stage = Stage::SourceCheck;
                        flow.position = 0;
                        flow.hash = Sha256::new();
                        active.task.view.message =
                            "发布前正在再次完整读取原远端源路径核实 SHA-256".into();
                        active.task.view.phase_progress = flow.phase_progress(&active.task);
                        update(self.job, &active.task);
                        Ok(false)
                    } else {
                        Ok(true)
                    }
                }
                Stage::SourceCheck => {
                    if flow.baseline.as_deref() != Some(&digest) {
                        return Err("原远端源路径在传输期间内容 SHA-256 已改变，未发布".into());
                    }
                    Ok(true)
                }
                Stage::Seed => unreachable!(),
            }
        })();
        active.flow = Some(flow);
        result
    }
    fn checkpoint_active(&mut self, active: &mut Active) -> Result<(), String> {
        if active.task.relay.is_some() {
            return Ok(());
        }
        if let Some(flow) = active.flow.as_mut() {
            wait_progress(self.job, &mut active.task, "saving");
            if active.task.view.direction == "download" {
                active
                    .file
                    .as_mut()
                    .unwrap()
                    .sync_data()
                    .map_err(|e| e.to_string())?;
            }
            if flow.stage == Stage::Transfer {
                active.task.flow_checkpoint(flow.position, &flow.hash)?;
                flow.last_checkpoint = flow.position;
            }
            active.task.view.phase_progress = flow.phase_progress(&active.task);
        }
        Ok(())
    }
    fn preserve(&mut self, active: &mut Active, state: &str, message: &str) -> Result<(), String> {
        // Releasing a connection never grants permission to delete a partial.
        if let Some(path) = active.temporary.take() {
            let label = path.display().to_string();
            let _ = path.keep().map_err(|e| format!("保留临时文件失败：{e}"))?;
            active.task.view.residual = Some(label);
        }
        if let Some(temporary) = active.anchored_temporary.take() {
            active.task.view.residual = Some(temporary.keep());
        }
        if let Some(owned) = active.owned_temporary.take() {
            active.task.view.residual = Some(owned.residual());
        }
        if let Some(part) = active.part.as_ref() {
            active.task.view.residual = Some(part.clone());
        }
        active.file.take();
        if let Some(handle) = active.remote.take() {
            if !self.protocol.broken && !self.job.cancelled() {
                let result = if active.task.batch.is_some() {
                    tree::close_handle(&mut self.protocol, handle)
                } else {
                    self.protocol.close(handle)
                };
                if let Err(error) = result {
                    self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                }
            }
        }
        if let Some(flow) = active.flow.as_mut() {
            if let Some(handle) = flow.seed_remote.take() {
                if !self.protocol.broken && !self.job.cancelled() {
                    if let Err(error) = self.protocol.close(handle) {
                        self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                    }
                }
            }
            flow.seed_file.take();
        }
        active.task.flow_state(state, message)?;
        active.task.view.state = state.into();
        active.task.view.message = message.into();
        Ok(())
    }
    fn cancel_requested(&self, task: &Task) -> bool {
        Self::task_cancel_requested(self.job, &self.control, task)
    }
    fn task_cancel_requested(job: &Job, control: &Control, task: &Task) -> bool {
        job.cancelled()
            || !control.alive.load(Ordering::Acquire)
            || control.is_cancelled(&task.view.id)
            || task.batch.is_some() && control.batch_cancelled.load(Ordering::Acquire)
    }
    fn stop_before_publish(&mut self, active: &mut Active) {
        let explicit = self.control.is_cancelled(&active.task.view.id)
            || active.task.batch.is_some() && self.control.batch_cancelled.load(Ordering::Acquire);
        if (active.task.batch.is_none() || active.task.tree_recovery.is_some()) && !explicit {
            let _ = self.checkpoint_active(active);
            let message = if active.task.relay.is_some() {
                "连接已停止，复制未发布；如需继续，请重新选择文件"
            } else if active.flow.is_some() {
                "连接已停止，未发布目标；请手动重连并重新授权后恢复"
            } else {
                "连接已停止，未发布目标；普通文件临时对象保留，此任务没有安全恢复资格"
            };
            if let Err(error) = self.preserve(active, "interrupted", message) {
                active.task.view.message = error;
            }
        } else {
            active.task.view.state = "cancelled".into();
            self.cleanup(active);
        }
    }
    fn keep(&mut self, mut task: Task) {
        task.view.phase_progress = None;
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
        if matches!(&task.local, Local::Upload(_)) {
            task.local = Local::Invalid("请重新选择源文件授权后重试".into());
        }
        task.seed.take();
        task.seed_file.take();
        task.recovery.take();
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
            let path = self.protocol.realpath(&value)?;
            if let Some(index) = self.listings.iter().position(|entry| entry.path == path) {
                self.protocol.close(self.listings.remove(index).unwrap().handle)?;
            }
            // An inactive, partially read directory can be reopened explicitly
            // after eviction. Never continue it with another directory's cursor.
            if self.listings.len() >= 32 {
                self.protocol.close(self.listings.pop_front().unwrap().handle)?;
            }
            let handle = self.protocol.opendir(&path)?;
            self.listings.push_back(Listing {
                handle,
                path,
                request_id: request_id.clone(),
                pending: VecDeque::new(),
                seen: 0,
                eof: false,
                idle: 0,
            });
        }
        let index = self.listings.iter().position(|entry| entry.request_id == request_id)
            .ok_or("此目录分页已过期，请刷新此目录")?;
        if more && self.listings[index].path != value {
            return Err("目录分页路径已改变，请刷新".into());
        }
        let mut listing = self.listings.remove(index).unwrap();
        match self.read_listing_page(&mut listing, request_id, more) {
            Ok(true) => {
                self.listings.push_back(listing);
                Ok(())
            }
            Ok(false) => self.protocol.close(listing.handle),
            Err(error) => {
                let _ = self.protocol.close(listing.handle);
                Err(error)
            }
        }
    }

    fn read_listing_page(&mut self, listing: &mut Listing, request_id: String, more: bool) -> Result<bool, String> {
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
        Ok(more_entries && listing.seen < protocol::ENTRY_LIMIT)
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
                    t.view.id == task_id && t.view.remote_copy.is_none()
                        && ["failed", "cancelled"].contains(&t.view.state.as_str())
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
                        if task.recovery.is_none()
                            && task.seed.is_none()
                            && old_view.state == "failed"
                        {
                            if let Some(id) = task.recovery_id.as_ref() {
                                task.seed = Some(
                                    self.control.journal()?.store.recovery()?.claim(id, false)?,
                                );
                            }
                        }
                        task.restart = true;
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
                        if matches!(&task.local, Local::Upload(_)) {
                            task.local = Local::Invalid("请重新选择源文件授权后重试".into());
                        }
                        task.seed.take();
                        task.recovery.take();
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
        let mut flow = task.has_flow().then(|| Flow::new(&mut task));
        let result = (|| -> Result<_, String> {
            protocol::path(&task.view.path)?;
            let upload = task.view.direction == "upload";
            if task.relay.is_some() {
                tree::remote_parents(&mut self.protocol, &task.view.path)?;
            }
            let (remote, file, temporary, anchored_temporary, owned_temporary, part) = if upload {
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
                        if task.relay.is_some() {
                            return Err("复制目标已存在，原目标保留".into());
                        }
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
                ensure_modification_allowed(self.job, &self.control)?;
                let handle = match if flow.is_some() {
                    self.protocol.open_verified_part(&part)
                } else {
                    self.protocol.open(&part, true)
                } {
                    Ok(handle) => handle,
                    Err(error) => {
                        if !self.protocol.broken {
                            task.view.residual = None;
                        }
                        if flow.is_some() && !self.protocol.broken {
                            return Err(format!("无法创建可读写的独占临时文件；普通安全上传需要临时对象读写权限，以完成 SHA-256 回读校验：{error}"));
                        }
                        return Err(error);
                    }
                };
                task.view.residual = None;
                (handle, file, None, None, None, Some(part))
            } else {
                let attrs = self.protocol.lstat(&task.view.path)?;
                if protocol::kind(&attrs) != "file" {
                    return Err("只传输普通文件，不跟随链接或目录".into());
                }
                task.view.total = attrs.get_size();
                if task.relay.is_some() {
                    relay::checked_size(task.view.total)?;
                }
                let (file, mut temporary, mut anchored, owned): (
                    File,
                    Option<tempfile::TempPath>,
                    Option<crate::sftp_local::Temporary>,
                    Option<crate::sftp_local::OrdinaryTemporary>,
                ) = match &task.local {
                    Local::RelayStage(file) => (file.try_clone().map_err(|e| e.to_string())?, None, None, None),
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
                        (file, None, Some(temporary), None)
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
                        let destination = destination.clone();
                        let (file, temporary) = crate::sftp_local::OrdinaryTemporary::create(
                            &destination,
                            |candidate| {
                                task.phase("temporaryIntent", Some(candidate.into()))
                                    .and_then(|_| {
                                        ensure_modification_allowed(self.job, &self.control)
                                    })
                                    .map_err(std::io::Error::other)
                            },
                        )
                        .map_err(|e| e.to_string())?;
                        (file, None, None, Some(temporary))
                    }
                    Local::Invalid(message) => return Err(message.clone()),
                    _ => return Err("本地目标不可用".into()),
                };
                let handle = match self.protocol.open(&task.view.path, false) {
                    Ok(handle) => handle,
                    Err(error) => {
                        drop(file);
                        if let Some(pending) = owned.as_ref() {
                            task.view.residual = Some(pending.residual());
                        }
                        if let Some(mut pending) = anchored.take() {
                            task.view.residual = if task.tree_recovery.is_some() {
                                Some(pending.keep())
                            } else {
                                pending.cleanup()
                            };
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
                (handle, file, temporary, anchored, owned, None)
            };
            Ok((
                remote,
                file,
                temporary,
                anchored_temporary,
                owned_temporary,
                part,
            ))
        })();
        match result {
            Ok((remote, file, temporary, anchored_temporary, owned_temporary, part)) => {
                let mut preparation_error = None;
                if let Some(flow) = flow.as_mut() {
                    let size = if task.view.direction == "upload" {
                        file.metadata()
                            .map(|m| Some(m.len()))
                            .map_err(|e| e.to_string())
                    } else {
                        self.protocol.fstat(&remote).and_then(|a| {
                            if protocol::kind(&a) == "file" {
                                Ok(a.get_size())
                            } else {
                                Err("远端源句柄不是普通文件".into())
                            }
                        })
                    };
                    match size {
                        Ok(size) if task.relay.is_some() => match relay::checked_size(size) {
                            Ok(n) => {
                                flow.total = n;
                                task.view.total = Some(n);
                            }
                            Err(error) => preparation_error = Some((false, error)),
                        },
                        Ok(Some(n)) if n <= 9_007_199_254_740_991 => {
                            flow.total = n;
                            task.view.total = Some(n);
                        }
                        Ok(None) if task.seed.is_none() && task.tree_recovery.is_none() => {
                            preparation_error = Some((
                                true,
                                "远端未提供大小；沿用普通从头传输，本任务不具备安全恢复资格".into(),
                            ));
                        }
                        Ok(_) => {
                            preparation_error = Some((false, "文件大小不适用于安全恢复".into()))
                        }
                        Err(e) => preparation_error = Some((false, e)),
                    }
                }
                if preparation_error
                    .as_ref()
                    .is_some_and(|(fallback, _)| *fallback)
                {
                    let message = preparation_error.take().unwrap().1;
                    if let Err(error) = task.recovery.as_mut().unwrap().change(|r| {
                        r.retired = true;
                        r.state = "abandoned".into();
                        r.phase = "terminal".into();
                        r.message = message.clone();
                    }) {
                        preparation_error = Some((false, error));
                    } else {
                        flow = None;
                        task.recovery.take();
                        task.recovery_id = None;
                        task.view.message = message;
                    }
                }
                task.view.state = if flow.is_some() {
                    "verifying"
                } else {
                    "transferring"
                }
                .into();
                if flow.is_some() {
                    task.view.message =
                        "正在完整读取源文件建立 SHA-256 基线；这会额外读取全部源数据".into();
                }
                task.view.phase_progress =
                    flow.as_ref().and_then(|flow| flow.phase_progress(&task));
                update(self.job, &task);
                let mut active = Active {
                    task,
                    remote: Some(remote),
                    file: Some(file),
                    temporary,
                    anchored_temporary,
                    owned_temporary,
                    part,
                    publishing: false,
                    started: Instant::now(),
                    progress: Instant::now(),
                    flow,
                };
                if let Some((_, error)) = preparation_error {
                    if let Some(handle) = active.remote.take() {
                        if !self.protocol.broken && !self.job.cancelled() {
                            if let Err(error) = self.protocol.close(handle) {
                                self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                            }
                        }
                    }
                    let _ = self.preserve(&mut active, "failed", &error);
                    return Err((active.task, error));
                }
                Ok(active)
            }
            Err(error) => Err((task, error)),
        }
    }
    fn cleanup(&mut self, active: &mut Active) {
        if active.task.batch.is_none()
            && active.flow.is_none()
            && (self.job.cancelled() || !self.control.alive.load(Ordering::Acquire))
            && !self.control.is_cancelled(&active.task.view.id)
        {
            let message = if active.task.view.message.is_empty() {
                "连接已停止，普通文件临时对象保留；此任务没有安全恢复资格".into()
            } else {
                active.task.view.message.clone()
            };
            if let Err(error) = self.preserve(active, "interrupted", &message) {
                active.task.view.message = error;
            }
            return;
        }
        if active.flow.is_some() {
            if active.task.view.state != "cancelled" {
                let state = active.task.view.state.clone();
                let message = active.task.view.message.clone();
                if let Err(e) = self.preserve(active, &state, &message) {
                    active.task.view.message.push_str(&e);
                    self.job.cancel(crate::tool_jobs::EndReason::Failed, &e);
                }
                return;
            }
            if let Err(error) = active.task.flow_state(
                "abandoned",
                "用户显式取消本次传输；先放弃恢复资格，再清理本次拥有的临时对象",
            ) {
                let _ = self.preserve(active, "failed", &error);
                active.task.view.state = "failed".into();
                self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                return;
            }
        }
        if let Some(flow) = active.flow.as_mut() {
            flow.seed_file.take();
            if let Some(handle) = flow.seed_remote.take() {
                if !self.protocol.broken && !self.job.cancelled() {
                    if let Err(error) = self.protocol.close(handle) {
                        self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                    }
                }
            }
        }
        active.file.take();
        if let Some(mut temporary) = active.owned_temporary.take() {
            active.task.view.residual = temporary.cleanup();
        }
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
                    if let Err(error) = self.protocol.close(handle) {
                        self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                    }
                }
            }
            if let Some(part) = &active.part {
                if !self.protocol.broken
                    && !self.job.cancelled()
                    && self.control.alive.load(Ordering::Acquire)
                    && self.protocol.remove(part, false).is_ok()
                {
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
        if self.active.as_ref().is_some_and(|active| {
            active.task.batch.is_some()
                && (self.control.batch_pause.load(Ordering::Acquire) != 0
                    || active.task.view.state == "paused")
        }) {
            // Continue can clear the control flag between tree_step and step.
            // A retained paused file must first be preserved and closed by
            // continue_live before any further transfer or read-only preflight.
            return;
        }
        if self.control.pause.load(Ordering::Acquire) != 0 {
            let mut retained = VecDeque::new();
            while let Some(mut task) = self.queue.pop_front() {
                if self.control.is_cancelled(&task.view.id) {
                    task.view.state = "cancelled".into();
                    self.keep(task);
                } else {
                    retained.push_back(task);
                }
            }
            self.queue = retained;
            let mut failed = None;
            if let Some(mut active) = self.active.take() {
                if active.task.batch.is_some() {
                    self.active = Some(active);
                    return;
                }
                if self.control.is_cancelled(&active.task.view.id) {
                    active.task.view.state = "cancelled".into();
                    self.cleanup(&mut active);
                    self.keep(active.task);
                } else {
                    if self.control.pause.load(Ordering::Acquire) == 1 {
                        if let Err(error) = self.checkpoint_active(&mut active).and_then(|_| {
                            active.task.recovery.as_mut().map_or(Ok(()), |r| {
                                r.state("paused", "普通文件队列已安全暂停，连接和句柄保留")
                            })
                        }) {
                            failed = Some(error);
                        } else {
                            active.task.view.state = "paused".into();
                            update(self.job, &active.task);
                        }
                    }
                    self.active = Some(active);
                }
            }
            if let Some(error) = failed {
                self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                return;
            }
            if self
                .control
                .pause
                .compare_exchange(1, 2, Ordering::AcqRel, Ordering::Acquire)
                .is_ok()
            {
                emit(
                    self.job,
                    Event::Queue {
                        state: "paused".into(),
                    },
                );
            }
            return;
        }
        if let Some(active) = self.active.as_mut() {
            if active.task.view.state == "paused" {
                active.task.view.state = if active
                    .flow
                    .as_ref()
                    .is_some_and(|f| f.stage != Stage::Transfer)
                {
                    "verifying"
                } else {
                    "transferring"
                }
                .into();
            }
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
        if active.needs_data_window()
            && !self.pacer.remaining(
                self.control.transfer_limit.load(Ordering::Acquire), Instant::now(),
            ).is_zero()
        {
            self.active = Some(active);
            return;
        }
        let result = (|| -> Result<bool, String> {
            if active.flow.is_some() && !self.ordinary_advance(&mut active)? {
                return Ok(false);
            }
            let handle = active.remote.as_ref().ok_or("远端文件句柄不可用")?;
            let upload = active.task.view.direction == "upload";
            if active.flow.is_none() {
                self.pacer.charge(protocol::CHUNK, Instant::now());
            }
            let bytes = if active.flow.is_some() {
                Vec::new()
            } else if upload {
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
                ensure_modification_allowed(self.job, &self.control)?;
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
            let target = match &active.task.local {
                Local::Download(path) => Some(path.display().to_string()),
                Local::TreeDownload {
                    grant, relative, ..
                } => Some(grant.label.join(relative).display().to_string()),
                _ => Some(active.task.view.path.clone()),
            };
            active.task.view.phase_progress = Some(PhaseProgress::new(
                "publishing",
                "metadata",
                target,
                0,
                None,
            ));
            if active.task.batch.is_none() {
                let _guard = self
                    .control
                    .submission
                    .lock()
                    .map_err(|_| "发布状态不可用")?;
                if self.control.pause.load(Ordering::Acquire) != 0 {
                    return Ok(false);
                }
                self.control.publishing.store(true, Ordering::Release);
            }
            update(self.job, &active.task);
            let handle = active.remote.take().unwrap();
            if active.task.batch.is_some() {
                tree::close_handle(&mut self.protocol, handle)?;
            } else {
                if let Err(error) = self.protocol.close(handle) {
                    self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                    return Err(error);
                }
            }
            // Cancellation may arrive during the final READ/CLOSE roundtrip.
            // No final path has been changed yet, so stop before publication.
            if self.cancel_requested(&active.task) {
                self.stop_before_publish(&mut active);
                return Ok(true);
            }
            if matches!(active.task.local, Local::RelayStage(_)) {
                let file = active.file.as_mut().ok_or("复制暂存句柄缺失")?;
                file.flush().map_err(|e| e.to_string())?;
                active.task.view.state = "completed".into();
                active.task.view.message = "远端源已核实并完成暂存".into();
                return Ok(true);
            }
            if upload {
                if active.task.relay.is_some() {
                    tree::remote_parents(&mut self.protocol, &active.task.view.path)?;
                }
                active.task.phase("publishIntent", None)?;
                if self.cancel_requested(&active.task) {
                    self.stop_before_publish(&mut active);
                    return Ok(true);
                }
                let part = active.part.as_ref().unwrap();
                active.publishing = true;
                self.protocol
                    .rename(part, &active.task.view.path, active.task.overwrite, true)?;
                // Publication has succeeded. A cleanup failure cannot undo success.
                active.task.view.state = "completed".into();
                if active.task.relay.is_some() {
                    active.task.view.message = "核实内容后安全发布了复制目标".into();
                }
                active.task.flow_state("completed", "目标发布已获得确认")?;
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
                    self.stop_before_publish(&mut active);
                    return Ok(true);
                }
                active.task.phase("publishIntent", None)?;
                if self.cancel_requested(&active.task) {
                    self.stop_before_publish(&mut active);
                    return Ok(true);
                }
                active.publishing = true;
                if let Some(temporary) = active.owned_temporary.as_mut() {
                    temporary
                        .publish(active.task.overwrite)
                        .map_err(|e| e.to_string())?;
                    active.file.take();
                    active.owned_temporary.take();
                } else if let Some(temporary) = active.anchored_temporary.as_mut() {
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
                active.task.flow_state("completed", "目标发布已获得确认")?;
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
        if active.task.batch.is_none() {
            self.control.publishing.store(false, Ordering::Release);
        }
        match result {
            Ok(false) => self.active = Some(active),
            Ok(true) => {
                active.file.take();
                self.keep(active.task)
            }
            Err(message) => {
                if active.task.tree_recovery.is_some()
                    && crate::sftp_tree_resume::wait_cancelled(&message)
                    && self.control.batch_cancelled.load(Ordering::Acquire)
                    && self.control.alive.load(Ordering::Acquire)
                {
                    // The next tree step retires the authority before cleaning
                    // the still-owned current part. No Drop is allowed here.
                    self.active = Some(active);
                    return;
                }
                if message.contains("可靠记录") {
                    self.job
                        .cancel(crate::tool_jobs::EndReason::Failed, &message);
                }
                let publishing = active.publishing;
                let uncertain =
                    publishing && (self.protocol.broken || message.contains("可靠记录"));
                active.task.view.state = if uncertain {
                    "uncertain"
                } else if active.task.tree_recovery.is_some() {
                    "interrupted"
                } else {
                    "failed"
                }
                .into();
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
                    task.view.state = if self
                        .job
                        .sftp
                        .as_ref()
                        .is_some_and(|c| c.is_cancelled(&task.view.id))
                    {
                        "cancelled"
                    } else {
                        "paused"
                    }
                    .into();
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
        listings: VecDeque::new(),
        queue: VecDeque::new(),
        history: VecDeque::new(),
        active: None,
        tree: None,
        pacer: rate::DataPacer::default(),
    };
    job.request_deadline(true);
    let path = actor.protocol.realpath(".")?;
    job.request_deadline(false);
    let hardlink = actor
        .protocol
        .extensions
        .contains(openssh_sftp_client_lowlevel::Extensions::HARDLINK);
    actor.control.safe_publish.store(hardlink, Ordering::Release);
    actor.control.protocol_ready.store(true, Ordering::Release);
    emit(
        job,
        Event::Ready {
            path,
            hardlink,
            posix_rename: actor
                .protocol
                .extensions
                .contains(openssh_sftp_client_lowlevel::Extensions::POSIX_RENAME),
        },
    );
    job.emit(ToolEvent::Ready { forward: None });
    actor.control.copy_data.store(
        actor
            .protocol
            .extensions
            .contains(openssh_sftp_client_lowlevel::Extensions::COPY_DATA),
        Ordering::Release,
    );
    let mut last_pause = usize::MAX;
    while !job.cancelled() && !actor.protocol.broken && actor.control.alive.load(Ordering::Acquire)
    {
        let wait = if actor.active.as_ref().is_some_and(Active::needs_data_window) {
            actor.pacer.remaining(actor.control.transfer_limit.load(Ordering::Acquire), Instant::now())
        } else {
            Duration::ZERO
        };
        let command = if !wait.is_zero()
            && !actor.tree.as_ref().is_some_and(tree::Batch::preparing_transfer)
        {
            // Commands wake immediately. Pause, cancellation and rate changes
            // also use atomics and are checked at least every 10 ms between windows.
            receiver.recv_timeout(wait.min(Duration::from_millis(10))).ok()
        } else if actor.active.is_some() || !actor.queue.is_empty() || actor.tree.is_some() {
            receiver.try_recv().ok()
        } else {
            receiver.recv_timeout(Duration::from_millis(25)).ok()
        };
        if let Some(command) = command {
            match command {
                Command::Maintenance(envelope) => actor.maintenance(envelope),
                Command::InspectDirectory { path, reply } => {
                    let result = (|| -> Result<Vec<Entry>, String> {
                        let handle = actor.protocol.opendir(&path)?;
                        let read_res = (|| -> Result<Vec<Entry>, String> {
                            let mut collected = Vec::new();
                            let mut idle = 0usize;
                            while collected.len() < 256 {
                                let page = actor.protocol.readdir_page(&handle)?;
                                let eof = page.eof;
                                let page_entries: Vec<Entry> =
                                    page.entries.into_iter().collect::<Result<_, _>>()?;
                                if page_entries.is_empty() && !eof {
                                    idle += 1;
                                    if idle >= 16 {
                                        break;
                                    }
                                } else {
                                    idle = 0;
                                    for item in page_entries {
                                        collected.push(item);
                                        if collected.len() >= 256 {
                                            break;
                                        }
                                    }
                                }
                                if eof {
                                    break;
                                }
                            }
                            Ok(collected)
                        })();
                        let close_res = actor.protocol.close(handle);
                        let entries = read_res?;
                        close_res?;
                        Ok(entries)
                    })();
                    let _ = reply.send(result);
                }
                Command::UploadSource {
                    task_id,
                    source,
                    label,
                    name,
                    overwrite,
                } => {
                    if let Some(task) = actor.history.iter_mut().find(|t| {
                        t.view.id == task_id
                            && t.view.remote_copy.is_none()
                            && t.view.direction == "upload"
                            && ["failed", "cancelled"].contains(&t.view.state.as_str())
                    }) {
                        task.local = Local::Upload(source);
                        task.source_label = Some(label);
                        if let Err(message) = actor.action(Action::Retry {
                            task_id,
                            name,
                            overwrite,
                        }) {
                            emit(job, Event::Error { message });
                        }
                    } else {
                        emit(
                            job,
                            Event::Error {
                                message: "此上传任务已改变，请重新选择文件".into(),
                            },
                        );
                    }
                }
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
                            && t.view.remote_copy.is_none()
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
        let pause = actor.control.pause.load(Ordering::Acquire);
        if last_pause != pause {
            emit(
                job,
                Event::Queue {
                    state: actor.control.pause_state().into(),
                },
            );
            last_pause = pause;
        }
        if !actor.protocol.broken && !job.cancelled() {
            actor.tree_step();
            #[cfg(test)]
            actor.control.continue_tree_between_steps();
            actor.step();
        }
        job.request_deadline(false);
    }
    actor.control.invalidate();
    if let Some(mut active) = actor.active.take() {
        if (active.task.batch.is_none() || active.task.tree_recovery.is_some())
            && !actor.control.is_cancelled(&active.task.view.id)
            && !(active.task.batch.is_some()
                && actor.control.batch_cancelled.load(Ordering::Acquire))
        {
            let checkpoint = actor.checkpoint_active(&mut active);
            let message = checkpoint.err().unwrap_or_else(|| {
                if active.task.relay.is_some() {
                    "连接已停止，复制已中止；重新选择文件可发起新复制".into()
                } else if active.flow.is_some() {
                    "连接已停止，普通文件已保留；请手动连接并重新授权后校验恢复".into()
                } else {
                    "连接已停止，普通文件临时对象已保留；此任务没有安全恢复资格，需重新选择从头传输"
                        .into()
                }
            });
            if let Err(error) = actor.preserve(&mut active, "interrupted", &message) {
                active.task.view.message = error;
            }
        } else {
            active.task.view.state = "cancelled".into();
            active.task.view.message = "连接已停止，部分文件未发布".into();
            actor.cleanup(&mut active);
        }
        actor.keep(active.task);
    }
    actor.stop_tree();
    for mut task in actor.queue.drain(..) {
        task.view.state = if actor.control.is_cancelled(&task.view.id) {
            "cancelled"
        } else {
            "paused"
        }
        .into();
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
pub fn sftp_pause(state: State<'_, ToolJobs>, job_id: String, paused: bool) -> Result<(), String> {
    state.sftp_control(&job_id)?.set_pause(paused)
}

#[tauri::command]
pub fn sftp_transfer_limit(
    state: State<'_, ToolJobs>,
    job_id: String,
    mib_per_second: usize,
) -> Result<(), String> {
    if mib_per_second > rate::MAX_MIB_PER_SECOND {
        return Err("传输限速请输入 0 至 256 MiB/s 的整数。".into());
    }
    let control = state.sftp_control(&job_id)?;
    control.check()?;
    control.transfer_limit.store(mib_per_second, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub async fn sftp_upload_retry(
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    task_id: String,
    name: Option<String>,
    overwrite: Option<bool>,
) -> Result<(), String> {
    if task_id.is_empty() || task_id.len() > 200 {
        return Err("任务标识无效".into());
    }
    if let Some(n) = name.as_ref() {
        protocol::name(n)?;
    }
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = dialog.clone()
            .set_title("重新选择上传源文件授权后重试")
            .pick_file()
        else {
            return Ok(());
        };
        let source = selected_readonly(&path)?;
        selection.0.send(Command::UploadSource {
            task_id,
            source,
            label: path.display().to_string(),
            name,
            overwrite: overwrite.unwrap_or(false),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn selected_readonly(path: &std::path::Path) -> Result<File, String> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1).custom_flags(0x00200000);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("请选择真实普通文件，不跟随链接或重解析点".into());
        }
    }
    if !meta.is_file() {
        return Err("请选择普通文件".into());
    }
    Ok(file)
}
fn approve_download_destination(
    path: &std::path::Path,
    overwrite: bool,
    confirmed: Option<&str>,
) -> Result<bool, String> {
    let approved = overwrite && path.to_str().is_some_and(|p| confirmed == Some(p));
    match std::fs::symlink_metadata(path) {
        Ok(_) if !approved => {
            return Err(format!(
                "SFTP_RECOVERY_CONFLICT:{}",
                serde_json::json!({"path":path.display().to_string()})
            ))
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    Ok(approved)
}
#[tauri::command]
pub async fn sftp_recover(
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    recovery_id: String,
    restart: bool,
    overwrite: Option<bool>,
    overwrite_target: Option<String>,
) -> Result<(), String> {
    let control = state.sftp_control(&job_id)?;
    let selection = Selecting::new(control.clone())?;
    let context = control.journal()?;
    let seed = context.store.recovery()?.claim(&recovery_id, false)?;
    if !seed.record.same_target(&context.target) {
        return Err("当前连接与恢复资料的原主机身份不匹配，请手动连接原目标".into());
    }
    if seed.record.direction == "upload"
        && !restart
        && seed.record.seed().is_some()
        && !control.copy_data.load(Ordering::Acquire)
    {
        return Err("服务器不支持 copy-data，不能安全复用旧远端前缀；请明确选择从头重新传输，旧临时对象保留".into());
    }
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let upload = seed.record.direction == "upload";
        let mut candidate = None;
        let local = if upload {
            let Some(path) = dialog.clone()
                .set_title("重新授权原上传源文件（完整 SHA-256 校验）")
                .pick_file()
            else {
                return Ok(());
            };
            let file = selected_readonly(&path)?;
            (
                Local::Upload(file),
                Some(path.display().to_string()),
                seed.record
                    .destination
                    .clone()
                    .ok_or("恢复资料缺少远端目标")?,
                overwrite.unwrap_or(false),
            )
        } else {
            if !restart && seed.record.seed().is_some() {
                let Some(path) = dialog.clone()
                    .set_title("重新授权旧下载临时文件（只读，不会修改或删除）")
                    .pick_file()
                else {
                    return Ok(());
                };
                candidate = Some(selected_readonly(&path)?);
            }
            let filename = seed
                .record
                .destination
                .as_deref()
                .and_then(|p| std::path::Path::new(p).file_name())
                .and_then(|s| s.to_str())
                .unwrap_or("download");
            let Some(path) = dialog.clone()
                .set_title("重新授权下载最终目标（默认拒绝覆盖）")
                .set_file_name(filename)
                .save_file()
            else {
                return Ok(());
            };
            let approved = approve_download_destination(
                &path,
                overwrite.unwrap_or(false),
                overwrite_target.as_deref(),
            )?;
            (
                Local::Download(path),
                None,
                seed.record.source.clone().ok_or("恢复资料缺少远端源")?,
                approved,
            )
        };
        selection.0.check()?;
        let mut task = Task::new(
            local.2,
            if upload { "upload" } else { "download" },
            local.0,
            seed.record.total,
        );
        task.source_label = local.1;
        task.overwrite = local.3;
        task.seed = Some(seed);
        task.seed_file = candidate;
        task.restart = restart;
        selection.0.files(vec![task])
    })
    .await
    .map_err(|e| e.to_string())?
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
        let guard = control
            .submission
            .lock()
            .map_err(|_| "文件选择器状态不可用")?;
        control.check()?;
        if control.pause.load(Ordering::Acquire) != 0 {
            return Err("普通文件队列已暂停，请先继续后再选择文件或启动目录批次".into());
        }
        control
            .selecting
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "此连接已有文件选择器打开")?;
        drop(guard);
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
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    directory: String,
    drop_id: Option<u64>,
) -> Result<(), String> {
    use tauri::Manager;
    protocol::path(&directory)?;
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    let dropped = drop_id.map(|id| app.state::<crate::sftp_drop::Drops>().paths(id, &job_id, &directory, false)).transpose()?;
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let paths = dropped.or_else(|| dialog.clone()
            .set_title("选择上传文件（支持多选）")
            .pick_files());
        selection.0.check()?;
        let mut tasks = Vec::new();
        for path in paths.unwrap_or_default().into_iter().take(QUEUE_LIMIT + 1) {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .ok_or("上传文件名不是有效 UTF-8")?;
            let remote = protocol::join(&directory, name)?;
            let file = selected_readonly(&path);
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
    app: tauri::AppHandle,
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
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let single = paths.len() == 1;
        let destination = if single {
            dialog.clone()
                .set_title("保存下载文件")
                .set_file_name(protocol::filename(&paths[0]))
                .save_file()
        } else {
            dialog.clone()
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
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    task_id: String,
    overwrite: bool,
) -> Result<(), String> {
    if task_id.is_empty() || task_id.len() > 200 || task_id.contains('\0') {
        return Err("任务标识无效".into());
    }
    let selection = Selecting::new(state.sftp_control(&job_id)?)?;
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let destination = dialog.clone().set_title("下载另存为").save_file();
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
    fn unrepresentable_recovery_label_keeps_audited_ordinary_transfer_available() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(b"source").unwrap();
        let mut task = Task::new(
            "/destination".into(),
            "upload",
            Local::Upload(file),
            Some(6),
        );
        let label = "x".repeat(17000);
        task.source_label = Some(label.clone());
        task.start_journal(&context).unwrap();
        assert!(task.recovery.is_none());
        assert!(task.view.message.contains("没有恢复资格"));
        let records = context.store.page(0, false).unwrap().records;
        assert_eq!(records[0].source.as_deref(), Some(label.as_str()));
        assert!(context
            .store
            .recovery()
            .unwrap()
            .page(0)
            .unwrap()
            .records
            .is_empty());
    }
    #[test]
    fn recovery_overwrite_requires_confirmation_of_the_actual_picker_target() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original");
        let other = dir.path().join("other");
        std::fs::write(&original, b"ORIGINAL").unwrap();
        std::fs::write(&other, b"OTHER").unwrap();
        assert!(approve_download_destination(&original, false, None)
            .unwrap_err()
            .starts_with("SFTP_RECOVERY_CONFLICT:"));
        assert!(approve_download_destination(&other, true, original.to_str()).is_err());
        assert!(approve_download_destination(&other, true, other.to_str()).unwrap());
        assert!(!approve_download_destination(&dir.path().join("new"), false, None).unwrap());
        assert_eq!(std::fs::read(original).unwrap(), b"ORIGINAL");
        assert_eq!(std::fs::read(other).unwrap(), b"OTHER");
    }
    #[test]
    #[cfg(windows)]
    fn terminal_upload_releases_source_while_history_remains() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source");
        std::fs::write(&path, b"source").unwrap();
        let control = Arc::new(Control::default());
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let mut task = Task::new(
            "/target".into(),
            "upload",
            Local::Upload(selected_readonly(&path).unwrap()),
            Some(6),
        );
        task.start_journal(&control.journal().unwrap()).unwrap();
        task.view.state = "completed".into();
        control.count.store(1, Ordering::Release);
        actor.keep(task);
        assert_eq!(actor.history.len(), 1);
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_ok());
        assert!(std::fs::remove_file(path).is_ok());
    }
    #[test]
    fn pause_picker_and_directory_submission_are_mutually_exclusive() {
        let control = Arc::new(Control::default());
        let picker = Selecting::new(control.clone()).unwrap();
        assert!(control.set_pause(true).is_err());
        drop(picker);
        control.set_pause(true).unwrap();
        assert_eq!(control.pause_state(), "pausing");
        assert!(Selecting::new(control.clone()).is_err());
        let dir = tempfile::tempdir().unwrap();
        let batch =
            tree::Batch::download(vec!["/source".into()], dir.path().to_path_buf()).unwrap();
        assert!(control.submit_batch(batch).is_err());
        control.set_pause(false).unwrap();
        control.batch_busy.store(true, Ordering::Release);
        assert!(control.set_pause(true).is_err());
        control.batch_busy.store(false, Ordering::Release);
        control.publishing.store(true, Ordering::Release);
        assert!(control.set_pause(true).is_err());
        assert_eq!(control.pause_state(), "running");
    }
    #[test]
    fn paused_queued_cancel_is_durable_even_if_connection_immediately_stops() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let job = Job::sftp_for_test(control.clone());
        let task = Task::new(
            "/queued".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        let id = task.view.id.clone();
        control.files(vec![task]).unwrap();
        let tasks = match control
            .receiver
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .try_recv()
            .unwrap()
        {
            Command::Files(tasks) => tasks,
            _ => panic!("files"),
        };
        let mut actor = idle_actor(&job, control.clone());
        actor.queue.extend(tasks);
        control.set_pause(true).unwrap();
        control.action(Action::Cancel { task_id: id }).unwrap();
        actor.step();
        assert!(actor.queue.is_empty());
        job.cancel(crate::tool_jobs::EndReason::Cancelled, "exit");
        drop(actor);
        let page = context.store.recovery().unwrap().page(0).unwrap();
        assert_eq!(page.records[0].state, "abandoned");
        assert!(page.records[0].retired || page.records[0].phase == "terminal");
    }
    #[test]
    fn accepted_cancel_before_shutdown_cannot_return_as_resumable() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let job = Job::sftp_for_test(control.clone());
        let task = Task::new(
            "/accepted-cancel".into(),
            "download",
            Local::Invalid("fixture".into()),
            None,
        );
        let id = task.view.id.clone();
        control.files(vec![task]).unwrap();
        control.action(Action::Cancel { task_id: id }).unwrap();
        let receiver = control.receiver.lock().unwrap().take().unwrap();
        drop(Accepted {
            job: &job,
            receiver: &receiver,
        });
        let records = context.store.recovery().unwrap().page(0).unwrap().records;
        assert_eq!(records[0].state, "abandoned");
    }
    #[test]
    fn pause_persists_confirmed_prefix_without_releasing_owned_local_partial() {
        let control = Arc::new(Control::default());
        let context = control.journal().unwrap();
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".partial");
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        file.write_all(b"prefix").unwrap();
        let mut task = Task::new(
            "/source".into(),
            "download",
            Local::Download(dir.path().join("destination")),
            Some(6),
        );
        task.start_journal(&context).unwrap();
        let mut hash = Sha256::new();
        hash.update(b"prefix");
        task.recovery
            .as_mut()
            .unwrap()
            .change(|r| {
                r.total = Some(6);
                r.sha256 = Some(crate::sftp_resume::hex(&hash));
                r.temporary = Some(path.display().to_string());
            })
            .unwrap();
        let mut flow = Flow::new(&mut task);
        flow.stage = Stage::Transfer;
        flow.total = 6;
        flow.position = 6;
        flow.hash = hash;
        task.view.bytes = 6;
        actor.active = Some(Active {
            task,
            remote: None,
            file: Some(file),
            temporary: Some(tempfile::TempPath::try_from_path(path.clone()).unwrap()),
            anchored_temporary: None,
            owned_temporary: None,
            part: None,
            publishing: false,
            started: Instant::now(),
            progress: Instant::now(),
            flow: Some(flow),
        });
        control.set_pause(true).unwrap();
        actor.step();
        assert_eq!(control.pause_state(), "paused");
        let active = actor.active.as_ref().unwrap();
        assert!(active.file.is_some());
        assert_eq!(active.task.view.state, "paused");
        assert_eq!(active.task.recovery.as_ref().unwrap().record.offset, 6);
        assert_eq!(std::fs::read(&path).unwrap(), b"prefix");
        let mut active = actor.active.take().unwrap();
        job.cancel(crate::tool_jobs::EndReason::Cancelled, "exit");
        actor.stop_before_publish(&mut active);
        assert!(path.exists());
        assert_eq!(active.task.view.state, "interrupted");
        assert_ne!(
            active.task.recovery.as_ref().unwrap().record.state,
            "abandoned"
        );
    }
    #[test]
    fn tree_continue_gap_does_not_advance_the_retained_paused_file() {
        let control = Arc::new(Control::default());
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".partial");
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&path)
            .unwrap();
        file.write_all(b"prefix").unwrap();
        let mut task = Task::new(
            "/source".into(),
            "download",
            Local::Download(dir.path().join("destination")),
            Some(12),
        );
        task.batch = Some(0);
        task.view.bytes = 6;
        let id = task.view.id.clone();
        actor.active = Some(Active {
            task,
            remote: None,
            file: Some(file),
            temporary: Some(tempfile::TempPath::try_from_path(path.clone()).unwrap()),
            anchored_temporary: None,
            owned_temporary: None,
            part: None,
            publishing: false,
            started: Instant::now(),
            progress: Instant::now(),
            flow: None,
        });
        actor.tree =
            Some(tree::Batch::download(vec!["/source".into()], dir.path().into()).unwrap());
        control.batch_pause.store(1, Ordering::Release);
        actor.tree_step();
        assert_eq!(control.batch_pause.load(Ordering::Acquire), 2);
        assert_eq!(actor.active.as_ref().unwrap().task.view.state, "paused");
        control.batch_pause.store(0, Ordering::Release);
        actor.step();
        let active = actor.active.as_mut().unwrap();
        assert_eq!(active.task.view.id, id);
        assert_eq!(active.task.view.state, "paused");
        assert_eq!(active.task.view.bytes, 6);
        assert_eq!(active.file.as_mut().unwrap().stream_position().unwrap(), 6);
        assert_eq!(std::fs::read(&path).unwrap(), b"prefix");
        assert!(!job.cancelled() && !actor.protocol.broken);
    }
    #[test]
    #[cfg(windows)]
    fn ordinary_source_authorization_rejects_concurrent_writers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source");
        std::fs::write(&path, b"baseline").unwrap();
        let owned = selected_readonly(&path).unwrap();
        assert!(std::fs::OpenOptions::new().write(true).open(&path).is_err());
        drop(owned);
        assert!(std::fs::OpenOptions::new().write(true).open(path).is_ok());
    }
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
    #[test]
    fn sftp_rate_wait_does_not_block_pause_or_cancel() {
        let control = Arc::new(Control::default());
        let job = Job::sftp_for_test(control.clone());
        let mut actor = idle_actor(&job, control.clone());
        let task = Task::new(
            "/payload".into(),
            "upload",
            Local::Invalid("fixture".into()),
            None,
        );
        let id = task.view.id.clone();
        let now = Instant::now();
        actor.active = Some(Active {
            task,
            remote: None,
            file: None,
            temporary: None,
            anchored_temporary: None,
            owned_temporary: None,
            part: None,
            publishing: false,
            started: now,
            progress: now,
            flow: None,
        });
        control.count.store(1, Ordering::Release);
        control.transfer_limit.store(1, Ordering::Release);
        actor.pacer.remaining(1, now);
        actor.pacer.charge(protocol::PIPELINE_BYTES, now);
        actor.step();
        assert!(actor.active.is_some(), "a paced actor must defer the next data window");

        control.set_pause(true).unwrap();
        actor.step();
        assert_eq!(control.pause_state(), "paused");
        assert_eq!(actor.active.as_ref().unwrap().task.view.state, "paused");
        control.cancelled.lock().unwrap().insert(id);
        actor.step();
        assert!(actor.active.is_none());
        assert_eq!(actor.history.back().unwrap().view.state, "cancelled");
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
            listings: VecDeque::new(),
            queue: VecDeque::new(),
            history: VecDeque::new(),
            active: None,
            tree: None,
            pacer: rate::DataPacer::default(),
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

    #[cfg(windows)]
    fn native_copy_fixture(plan: &NativePlan, case: &NativeCase, output: &mut impl Write) {
        use crate::tool_jobs::{ConnectionFiles, ToolRequest};
        let jobs = ToolJobs::default();
        let target_id = format!("{}-target", case.job_id);
        let mut target_host = case.host.clone();
        target_host.user = target_id.clone();
        target_host.ssh_alias = Some(target_id.clone());
        let (sender, receiver) = mpsc::channel();
        for (id, host) in [(&case.job_id, case.host.clone()), (&target_id, target_host)] {
            let (id, sender) = (id.clone(), sender.clone());
            jobs.start_internal(
                ToolRequest {
                    expected_config_revision: None,
                    expected_security_context: None,
                    job_id: id.clone(),
                    host,
                    common_key_path: case.common_key_path.clone(),
                    forward: None,
                    command: String::new(),
                    timeout_ms: None,
                    output_budget: 1024 * 1024,
                    sftp: true,
                    sftp_target: None,
                },
                Arc::new(move |event| sender.send((id.clone(), event)).is_ok()),
                Some(ConnectionFiles {
                    config: plan.config.clone(),
                    known_hosts: Some(plan.known_hosts.clone()),
                    fail_after_spawn: false,
                }),
            ).unwrap();
        }
        let (mut ready, mut finished) = (0, 0);
        let mut summary = None;
        let until = Instant::now() + Duration::from_secs(45);
        while Instant::now() < until && finished < 2 {
            if let Ok((id, event)) = receiver.recv_timeout(Duration::from_millis(20)) {
                match event {
                    ToolEvent::Sftp { sequence, event } => {
                        jobs.ack(&id, sequence).unwrap();
                        if matches!(event, Event::Ready { .. }) {
                            ready += 1;
                            if ready == 2 {
                                relay::start(
                                    jobs.sftp_control(&case.job_id).unwrap(),
                                    jobs.sftp_control(&target_id).unwrap(),
                                    ["payload.bin", "existing.bin", "empty.bin"].into_iter()
                                        .map(|name| format!("/checkpoint/{name}")).collect(),
                                    "/checkpoint/child".into(),
                                ).unwrap();
                            }
                        }
                    }
                    ToolEvent::Output { sequence, .. } => jobs.ack(&id, sequence).unwrap(),
                    ToolEvent::Finished { .. } => finished += 1,
                    _ => {}
                }
            }
            if ready == 2 && summary.is_none() {
                let page = jobs.sftp_snapshot(&case.job_id, 0).unwrap();
                summary = page.operations.into_iter().find(|value| value.request_id.starts_with("remote-copy-"));
                if summary.is_some() {
                    jobs.cancel(&case.job_id);
                    jobs.cancel(&target_id);
                }
            }
        }
        assert_eq!(finished, 2, "remote copy jobs failed to finish");
        let summary = summary.expect("remote copy did not finish");
        assert_eq!(summary.outcome, "failed");
        assert!(summary.message.contains("2/3"), "{}", summary.message);
        let journal = jobs.journal().unwrap();
        let records = journal.page(0, false).unwrap().records;
        assert_eq!(records.iter().filter(|r| r.kind == "upload" && r.state == "completed").count(), 2);
        assert!(journal.recovery().unwrap().page(0).unwrap().records.is_empty());
        writeln!(output, "{}", serde_json::json!({"jobId": case.job_id, "remoteCopy": summary})).unwrap();
        output.flush().unwrap();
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
        for case in &plan.cases {
            if case.scenario == "remote-copy" {
                native_copy_fixture(&plan, case, &mut output);
                continue;
            }
            let jobs = ToolJobs::default();
            let (sender, receiver) = mpsc::channel();
            let request = ToolRequest {
            expected_config_revision: None,
            expected_security_context: None,
                job_id: case.job_id.clone(),
                host: case.host.clone(),
                common_key_path: case.common_key_path.clone(),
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
            let mut branch_counts = [0; 2];
            let mut observed_backpressure = false;
            let mut retried_download = false;
            let mut download_cleanup_cancelled = false;
            let mut download_guard: Option<File> = None;
            let mut handled_prompts = HashSet::new();
            while began.elapsed() < Duration::from_secs(150) && !finished {
                for prompt in crate::ssh_shared::ssh_shared_auth_state() {
                    if prompt.waiting_tool_job_ids.contains(&case.job_id)
                        && handled_prompts.insert(prompt.prompt_id.clone())
                    {
                        crate::ssh_shared::ssh_shared_auth_respond(
                            prompt.transport_id,
                            prompt.prompt_id,
                            case.answers
                                .get(answer)
                                .expect("unexpected authentication prompt")
                                .clone(),
                            None,
                        )
                        .unwrap();
                        answer += 1;
                    }
                }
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
                        if case.scenario == "checkpoint" && matches!(request_id.as_str(), "left" | "right") {
                            let index = usize::from(request_id == "right");
                            assert_eq!(path, format!("/checkpoint/{request_id}"));
                            assert!(entries.iter().all(|entry| entry.name.starts_with("same-")));
                            branch_counts[index] += entries.len();
                            if more {
                                jobs.sftp_control(&case.job_id).unwrap().action(Action::List {
                                    request_id, path, more: true,
                                }).unwrap();
                            }
                            continue;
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
                            for branch in ["left", "right"] {
                                control.action(Action::List {
                                    request_id: branch.into(), path: format!("/checkpoint/{branch}"), more: false,
                                }).unwrap();
                            }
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
                                    // The owned DELETE handle now prevents a
                                    // late observer from denying delete-share.
                                    // A real read-only attribute still makes
                                    // FileDisposition fail and exercises the
                                    // production residual/journal path.
                                    let mut permissions =
                                        std::fs::metadata(&path).unwrap().permissions();
                                    permissions.set_readonly(true);
                                    std::fs::set_permissions(&path, permissions).unwrap();
                                    download_guard = Some(File::open(&path).unwrap());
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
                        if [
                            "completed",
                            "cancelled",
                            "failed",
                            "uncertain",
                            "paused",
                            "interrupted",
                        ]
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
                        "cancel-write" | "cancel-close" | "download-cleanup-residual" => {
                            "cancelled"
                        }
                        "invalidate-close" => "interrupted",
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
                assert_eq!(branch_counts, [270, 270], "independent directory pages");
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
            expected_config_revision: None,
            expected_security_context: None,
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
            let mut handled_prompts = HashSet::new();
            while began.elapsed() < Duration::from_secs(120) && !done {
                for prompt in crate::ssh_shared::ssh_shared_auth_state() {
                    if prompt.waiting_tool_job_ids.contains(&case.job_id)
                        && handled_prompts.insert(prompt.prompt_id.clone())
                    {
                        crate::ssh_shared::ssh_shared_auth_respond(
                            prompt.transport_id,
                            prompt.prompt_id,
                            case.answers
                                .get(answer)
                                .expect("unexpected tree auth")
                                .clone(),
                            None,
                        )
                        .unwrap();
                        answer += 1;
                    }
                }
                if let Ok(event) = receiver.recv_timeout(Duration::from_millis(10)) {
                    serde_json::to_writer(
                        &mut output,
                        &serde_json::json!({"jobId":case.job_id,"event":event}),
                    )
                    .unwrap();
                    writeln!(output).unwrap();
                    output.flush().unwrap();
                    match event {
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
