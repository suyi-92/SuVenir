//! Verified copies through the existing per-connection file queues. The only
//! handoff between actors is an owned temporary file and its verified digest.
use super::*;
use std::sync::mpsc::RecvTimeoutError;

const MAX_STAGED_SIZE: u64 = 1024 * 1024 * 1024;
static COPY_RUNNING: AtomicBool = AtomicBool::new(false);

struct Permit {
    source: Arc<Control>,
    target: Arc<Control>,
}

impl Permit {
    fn acquire(source: Arc<Control>, target: Arc<Control>) -> Result<Self, String> {
        COPY_RUNNING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "已有远端复制，请等待完成或取消当前文件")?;
        source.relay_pending.store(true, Ordering::Release);
        target.relay_pending.store(true, Ordering::Release);
        Ok(Self { source, target })
    }
}

impl Drop for Permit {
    fn drop(&mut self) {
        self.source.relay_pending.store(false, Ordering::Release);
        self.target.relay_pending.store(false, Ordering::Release);
        COPY_RUNNING.store(false, Ordering::Release);
    }
}

pub(super) struct Leg {
    pub baseline: Option<(u64, String)>,
    completion: SyncSender<Result<(u64, String), Failure>>,
}

impl Leg {
    pub(super) fn finish(self, view: &TaskView) {
        let result = if view.state == "completed" {
            self.baseline
                .ok_or_else(|| Failure::failed("复制校验结果缺失"))
        } else {
            Err(Failure {
                state: view.state.clone(),
                message: view.message.clone(),
            })
        };
        let _ = self.completion.try_send(result);
    }
}

struct Failure {
    state: String,
    message: String,
}

impl Failure {
    fn failed(message: impl Into<String>) -> Self {
        Self {
            state: "failed".into(),
            message: message.into(),
        }
    }
}

pub(super) fn checked_size(size: Option<u64>) -> Result<u64, String> {
    let size = size.ok_or("远端源未提供大小，无法验证并暂存复制")?;
    if size > MAX_STAGED_SIZE {
        return Err("每个远端复制文件最多 1 GiB".into());
    }
    Ok(size)
}

fn exact_path(path: &str) -> Result<(), String> {
    protocol::path(path)?;
    let relative = path
        .strip_prefix('/')
        .ok_or("复制需要已核实的绝对远端路径")?;
    if !relative.is_empty() {
        let mut depth = 0;
        for component in relative.split('/') {
            protocol::name(component)?;
            depth += 1;
            if depth > 64 {
                return Err("远端复制路径最多包含 64 个组件".into());
            }
        }
    }
    Ok(())
}

fn targets(
    paths: Vec<String>,
    directory: &str,
    same_host: bool,
) -> Result<Vec<(String, String)>, String> {
    if paths.is_empty() || paths.len() > QUEUE_LIMIT {
        return Err("请选择 1 至 64 个远端普通文件".into());
    }
    exact_path(directory)?;
    let mut destinations = HashSet::new();
    let mut files = Vec::with_capacity(paths.len());
    for source in paths {
        exact_path(&source)?;
        let destination = protocol::join(directory, protocol::filename(&source))?;
        exact_path(&destination)?;
        if same_host && source == destination {
            return Err("请选择不同于原文件所在位置的目标目录".into());
        }
        if !destinations.insert(destination.clone()) {
            return Err("所选远端文件包含同名目标，请分开复制".into());
        }
        files.push((source, destination));
    }
    Ok(files)
}

fn submit(
    control: &Control,
    peer: &Control,
    mut task: Task,
    baseline: Option<(u64, String)>,
) -> Result<(u64, String), Failure> {
    let (completion, result) = mpsc::sync_channel(1);
    let id = task.view.id.clone();
    task.relay = Some(Leg {
        baseline,
        completion,
    });
    control.files(vec![task]).map_err(Failure::failed)?;
    let mut cancelled = false;
    loop {
        match result.recv_timeout(Duration::from_millis(100)) {
            Ok(result) => return result,
            Err(RecvTimeoutError::Disconnected) => {
                return Err(Failure {
                    state: "interrupted".into(),
                    message: "连接已结束，无法确认复制阶段结果".into(),
                });
            }
            Err(RecvTimeoutError::Timeout) if !cancelled && peer.check().is_err() => {
                cancelled = control
                    .action(Action::Cancel {
                        task_id: id.clone(),
                    })
                    .is_ok();
            }
            Err(RecvTimeoutError::Timeout) => {}
        }
    }
}

fn copy_file(
    source: &Control,
    target: &Control,
    source_path: &str,
    target_path: &str,
) -> Result<(), Failure> {
    // tempfile() creates an OS-owned, delete-on-close file. The original
    // handle survives only through the handoff and is never sent to WebView.
    let file =
        tempfile::tempfile().map_err(|e| Failure::failed(format!("无法创建复制暂存文件：{e}")))?;
    let reader = file
        .try_clone()
        .map_err(|e| Failure::failed(format!("无法打开复制暂存句柄：{e}")))?;
    let mut download = Task::new(
        source_path.into(),
        "download",
        Local::RelayStage(reader),
        None,
    );
    download.view.remote_copy = Some("source");
    download.view.destination_label = Some(target_path.into());
    let baseline = submit(source, target, download, None)?;
    target.check().map_err(Failure::failed)?;
    let mut upload = Task::new(
        target_path.into(),
        "upload",
        Local::Upload(file),
        Some(baseline.0),
    );
    upload.view.remote_copy = Some("destination");
    upload.source_label = Some(source_path.into());
    submit(target, source, upload, Some(baseline))?;
    Ok(())
}

pub(super) fn start(
    source: Arc<Control>,
    target: Arc<Control>,
    paths: Vec<String>,
    directory: String,
) -> Result<(), String> {
    source.check()?;
    target.check()?;
    if !source.protocol_ready.load(Ordering::Acquire)
        || !target.protocol_ready.load(Ordering::Acquire)
    {
        return Err("请先连接源端和目标端的文件服务".into());
    }
    if !target.safe_publish.load(Ordering::Acquire) {
        return Err("目标服务器不支持安全发布所需的 hardlink v1".into());
    }
    if source.pause_state() != "running" || target.pause_state() != "running" {
        return Err("请先继续源端和目标端文件队列，再发起远端复制".into());
    }
    let files = targets(paths, &directory, Arc::ptr_eq(&source, &target))?;
    let permit = Permit::acquire(source, target)?;
    permit.source.check()?;
    permit.target.check()?;
    tauri::async_runtime::spawn_blocking(move || {
        run(&permit.source, &permit.target, files, directory);
    });
    Ok(())
}

fn run(
    source: &Arc<Control>,
    target: &Arc<Control>,
    files: Vec<(String, String)>,
    directory: String,
) {
    let total = files.len();
    let mut completed = 0;
    let mut failed = 0;
    let mut uncertain = false;
    let mut last_error = None;
    for (source_path, target_path) in files {
        if source.check().is_err() || target.check().is_err() {
            last_error = Some("源端或目标端连接已结束".to_string());
            break;
        }
        match copy_file(source, target, &source_path, &target_path) {
            Ok(()) => completed += 1,
            Err(error) => {
                failed += 1;
                uncertain |= error.state == "uncertain";
                last_error = Some(error.message);
                if error.state != "failed" {
                    break;
                }
            }
        }
    }
    let mut message = format!(
        "远端复制：已完成 {completed}/{total}，未完成 {failed}，未开始 {}",
        total - completed - failed
    );
    if let Some(error) = last_error {
        message.push_str("。最后一项：");
        message.push_str(&error);
    }
    bounded_message(&mut message);
    let result = OperationView {
        request_id: format!("remote-copy-{}", unique()),
        path: directory,
        outcome: if uncertain {
            "uncertain"
        } else if completed == total {
            "completed"
        } else {
            "failed"
        }
        .into(),
        message,
    };
    source.record_operation(result.clone());
    if !Arc::ptr_eq(source, target) {
        target.record_operation(result);
    }
}

#[tauri::command]
pub(crate) fn sftp_copy_remote(
    state: State<'_, ToolJobs>,
    job_id: String,
    paths: Vec<String>,
    directory: String,
    destination_job_id: Option<String>,
) -> Result<(), String> {
    let source = state.sftp_control(&job_id)?;
    let target = state.sftp_control(destination_job_id.as_deref().unwrap_or(&job_id))?;
    start(source, target, paths, directory)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_copy_bounds_names_sizes_and_exact_target() {
        assert_eq!(
            checked_size(Some(MAX_STAGED_SIZE)).unwrap(),
            MAX_STAGED_SIZE
        );
        assert!(checked_size(Some(MAX_STAGED_SIZE + 1)).is_err());
        assert!(checked_size(None).is_err());
        assert!(targets(vec!["/a/file".into(), "/b/file".into()], "/dest", false).is_err());
        assert!(targets(vec!["/a/file".into()], "/a", true).is_err());
        assert!(targets(vec!["/a//file".into()], "/dest", false).is_err());
        assert!(targets(vec!["/a/../file".into()], "/dest", false).is_err());
        assert_eq!(
            targets(vec!["/a/file".into()], "/a", false).unwrap(),
            [("/a/file".into(), "/a/file".into())]
        );
    }
}
