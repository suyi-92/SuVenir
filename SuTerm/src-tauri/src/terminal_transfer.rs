//! Terminal protocols receive capabilities for picker-selected objects. Remote
//! names are resolved under pinned sftp_local::Grant handles, never ambient paths.
use crate::sftp_local::{Grant, Stamp, Temporary};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Write},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Manager, State, WebviewWindow};

const CHUNK: usize = 256 * 1024;
const FILE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const BATCH_BYTES: u64 = 64 * 1024 * 1024 * 1024;
const ENTRIES: usize = 10_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    path_id: usize,
    path: Vec<String>,
    size: u64,
    directory: bool,
}
struct Upload {
    file: Option<File>,
    grant: Arc<Grant>,
    relative: String,
    stamp: Stamp,
    size: u64,
    offset: u64,
    offered: bool,
}
struct Download {
    file: File,
    temporary: Option<Temporary>,
    offset: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    id: String,
    name: String,
    status: String,
    bytes: u64,
    residual: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EndResult {
    evidence: Vec<Evidence>,
    record_error: Option<String>,
}
struct Job {
    session: String,
    attempt: u64,
    uploads: HashMap<String, Upload>,
    downloads: HashMap<String, Download>,
    destination: Option<Arc<Grant>>,
    entries: Vec<Entry>,
    evidence: Vec<Evidence>,
    journal: PathBuf,
    bytes: u64,
    cancelled: bool,
}
impl Job {
    fn check(&self) -> Result<(), String> {
        if self.cancelled {
            Err("终端文件作业已结束".into())
        } else {
            Ok(())
        }
    }
    fn record(&self) -> Result<(), String> {
        let data = serde_json::to_vec(&serde_json::json!({ "version": 1, "session": self.session, "attempt": self.attempt, "files": self.evidence })).map_err(|e|e.to_string())?;
        let mut pending = tempfile::Builder::new()
            .prefix(".snapshot-")
            .tempfile_in(self.journal.parent().ok_or("证据目录不可用")?)
            .map_err(failure)?;
        pending.write_all(&data).map_err(failure)?;
        pending.as_file().sync_all().map_err(failure)?;
        pending.persist(&self.journal).map_err(failure)?;
        Ok(())
    }
    fn end(&mut self, reason: &str) -> EndResult {
        self.cancelled = true;
        for (id, upload) in &self.uploads {
            if let Some(evidence) = self.evidence.iter_mut().find(|item| {
                item.id == *id && item.status != "completed" && item.status != "skipped"
            }) {
                evidence.status = if !upload.offered && upload.offset == 0 {
                    reason.into()
                } else {
                    "unconfirmed".into()
                };
                evidence.bytes = upload.offset;
            }
        }
        self.uploads.clear();
        for evidence in &mut self.evidence {
            if evidence.status == "selected" {
                evidence.status = reason.into();
            }
        }
        for (id, mut file) in self.downloads.drain() {
            let residual = file.temporary.take().map(Temporary::keep);
            if let Some(evidence) = self
                .evidence
                .iter_mut()
                .find(|item| item.id == id && item.status == "receiving")
            {
                evidence.status = reason.into();
                evidence.bytes = file.offset;
                evidence.residual = residual;
            }
        }
        // Creation can fail after evidence registration and before a download
        // handle exists. Finish those entries after handled files keep offsets.
        for evidence in &mut self.evidence {
            if evidence.status == "receiving" {
                evidence.status = reason.into();
            }
        }
        self.destination = None;
        EndResult {
            record_error: self.record().err(),
            evidence: self.evidence.clone(),
        }
    }
}

#[derive(Default, Clone)]
pub struct TerminalTransfers {
    jobs: Arc<Mutex<HashMap<String, Arc<Mutex<Job>>>>>,
    selecting: Arc<AtomicBool>,
}
impl TerminalTransfers {
    fn job(&self, id: &str) -> Result<Arc<Mutex<Job>>, String> {
        self.jobs
            .lock()
            .map_err(|_| "终端文件状态不可用")?
            .get(id)
            .cloned()
            .ok_or("终端文件作业已失效".into())
    }
    pub fn shutdown(&self) {
        if let Ok(mut jobs) = self.jobs.lock() {
            for job in jobs.values() {
                if let Ok(mut job) = job.lock() {
                    let _ = job.end("interrupted");
                }
            }
            jobs.clear();
        }
    }
}
struct Selection(Arc<AtomicBool>);
impl Selection {
    fn new(state: &TerminalTransfers) -> Result<Self, String> {
        state
            .selecting
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "已有终端文件选择器打开")?;
        Ok(Self(state.selecting.clone()))
    }
}
impl Drop for Selection {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("此窗口不能访问终端文件授权".into())
    }
}
fn failure(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn recorded_directory(job: &mut Job, grant: &Grant, relative: &str) -> Result<(), String> {
    let id = crate::sftp_files::unique();
    let mut created = false;
    grant
        .create_directory_recorded(relative, |label| {
            created = true;
            job.evidence.push(Evidence {
                id: id.clone(),
                name: relative.into(),
                status: "directory-unconfirmed".into(),
                bytes: 0,
                residual: Some(label.into()),
            });
            job.record().map_err(std::io::Error::other)
        })
        .map_err(failure)?;
    if created {
        if let Some(item) = job.evidence.iter_mut().find(|item| item.id == id) {
            item.status = "completed".into();
            item.residual = None;
        }
        job.record()?;
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_transfer_begin(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, TerminalTransfers>,
    session_id: String,
    attempt: u64,
) -> Result<String, String> {
    main_only(&window)?;
    if session_id.is_empty() || session_id.len() > 200 {
        return Err("终端身份无效".into());
    }
    let mut jobs = state.jobs.lock().map_err(failure)?;
    if jobs.len() >= 16 {
        return Err("终端文件作业已达到16项上限".into());
    }
    let id = crate::sftp_files::unique();
    let directory = match std::env::var_os("SUTERM_TERMINAL_TRANSFER_DIR") {
        Some(directory) => PathBuf::from(directory),
        None => app
            .path()
            .app_data_dir()
            .map_err(failure)?
            .join("terminal-transfer-history-v1"),
    };
    std::fs::create_dir_all(&directory).map_err(failure)?;
    let job = Job {
        session: session_id,
        attempt,
        uploads: HashMap::new(),
        downloads: HashMap::new(),
        destination: None,
        entries: Vec::new(),
        evidence: Vec::new(),
        journal: directory.join(format!("{id}.json")),
        bytes: 0,
        cancelled: false,
    };
    job.record()?;
    jobs.insert(id.clone(), Arc::new(Mutex::new(job)));
    Ok(id)
}

fn collect_upload(
    job: &mut Job,
    grant: &Arc<Grant>,
    relative: &str,
    path_id: usize,
    path: Vec<String>,
    depth: usize,
) -> Result<(), String> {
    job.check()?;
    if depth > 64 || job.entries.len() >= ENTRIES {
        return Err("所选目录超过64层或10000项预算".into());
    }
    let meta = grant.metadata(relative).map_err(failure)?;
    if crate::sftp_local::linked(&meta) {
        return Err("所选路径包含链接或重解析点".into());
    }
    let id = crate::sftp_files::unique();
    if meta.is_dir() {
        job.evidence.push(Evidence {
            id: id.clone(),
            name: path.join("/"),
            status: "selected".into(),
            bytes: 0,
            residual: None,
        });
        job.entries.push(Entry {
            id,
            path_id,
            path: path.clone(),
            size: 0,
            directory: true,
        });
        let parent = grant.directory(relative).map_err(failure)?;
        for entry in parent.dir.entries().map_err(failure)? {
            let entry = entry.map_err(failure)?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "所选目录包含非UTF-8名称")?;
            let child = if relative.is_empty() {
                name.clone()
            } else {
                format!("{relative}/{name}")
            };
            let mut child_path = path.clone();
            child_path.push(name);
            collect_upload(job, grant, &child, path_id, child_path, depth + 1)?;
        }
    } else if meta.is_file() {
        if meta.len() > FILE_BYTES || job.bytes.saturating_add(meta.len()) > BATCH_BYTES {
            return Err("所选文件超过单文件16GiB或批次64GiB预算".into());
        }
        job.bytes += meta.len();
        job.evidence.push(Evidence {
            id: id.clone(),
            name: path.join("/"),
            status: "selected".into(),
            bytes: 0,
            residual: None,
        });
        job.uploads.insert(
            id.clone(),
            Upload {
                file: None,
                grant: grant.clone(),
                relative: relative.into(),
                stamp: Stamp::of(&meta),
                size: meta.len(),
                offset: 0,
                offered: false,
            },
        );
        job.entries.push(Entry {
            id,
            path_id,
            path,
            size: meta.len(),
            directory: false,
        });
    } else {
        return Err("仅支持普通文件和真实目录".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_transfer_pick_upload(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    directory: bool,
) -> Result<Vec<Entry>, String> {
    main_only(&window)?;
    let selection = Selection::new(&state)?;
    let job = state.job(&job_id)?;
    let dialog = crate::native_windows::file_dialog(&app).set_title(if directory {
        "选择 trzsz 上传目录"
    } else {
        "选择终端上传文件（支持多选）"
    });
    tauri::async_runtime::spawn_blocking(move || {
        let _selection = selection;
        let paths = if directory {
            dialog.pick_folders()
        } else {
            dialog.pick_files()
        };
        let mut job = job.lock().map_err(failure)?;
        job.check()?;
        if !job.entries.is_empty() {
            return Err("本次文件选择已完成".into());
        }
        let Some(paths) = paths else {
            return Ok(Vec::new());
        };
        if paths.len() > 64 {
            return Err("一次最多选择64个文件或目录".into());
        }
        for (index, path) in paths.into_iter().enumerate() {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("文件名不是有效UTF-8")?
                .to_string();
            if directory {
                let grant = Arc::new(Grant::open(path).map_err(failure)?);
                collect_upload(&mut job, &grant, "", index, vec![name], 0)?;
            } else {
                let parent = path.parent().ok_or("文件父目录不可用")?.to_path_buf();
                let grant = Arc::new(Grant::open(parent).map_err(failure)?);
                collect_upload(&mut job, &grant, &name, index, vec![name.clone()], 0)?;
            }
        }
        job.record()?;
        Ok(job.entries.clone())
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub async fn terminal_transfer_pick_download(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: State<'_, TerminalTransfers>,
    job_id: String,
) -> Result<bool, String> {
    main_only(&window)?;
    let selection = Selection::new(&state)?;
    let job = state.job(&job_id)?;
    let dialog = crate::native_windows::file_dialog(&app).set_title("选择终端下载目标目录");
    tauri::async_runtime::spawn_blocking(move || {
        let _selection = selection;
        let path = dialog.pick_folder();
        let mut job = job.lock().map_err(failure)?;
        job.check()?;
        let Some(path) = path else {
            return Ok(false);
        };
        if job.destination.is_some() {
            return Err("本作业已经绑定下载目录".into());
        }
        job.destination = Some(Arc::new(Grant::open(path).map_err(failure)?));
        Ok(true)
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub fn terminal_transfer_upload_started(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    file_id: String,
) -> Result<(), String> {
    main_only(&window)?;
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    if !job.entries.iter().any(|entry| entry.id == file_id) {
        return Err("上传条目无效".into());
    }
    if let Some(upload) = job.uploads.get_mut(&file_id) {
        upload.offered = true;
    }
    if let Some(evidence) = job.evidence.iter_mut().find(|item| item.id == file_id) {
        if evidence.status == "completed" || evidence.status == "skipped" {
            return Err("上传条目已完成".into());
        }
        evidence.status = "unconfirmed".into();
    }
    // Persist possible remote effects before the protocol can send metadata.
    job.record()
}

#[tauri::command]
pub fn terminal_transfer_read(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    file_id: String,
    offset: u64,
    length: usize,
) -> Result<Vec<u8>, String> {
    main_only(&window)?;
    if length == 0 || length > CHUNK {
        return Err("读取块必须在1至256KiB之间".into());
    }
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    let upload = job.uploads.get_mut(&file_id).ok_or("上传句柄无效")?;
    if offset != upload.offset {
        return Err("上传读取偏移失配".into());
    }
    upload
        .grant
        .file_unchanged(&upload.relative, &upload.stamp)
        .map_err(failure)?;
    if upload.file.is_none() {
        upload.file = Some(
            upload
                .grant
                .file(&upload.relative, &upload.stamp)
                .map_err(failure)?,
        );
    }
    let mut bytes = vec![0; length.min((upload.size - upload.offset) as usize)];
    upload
        .file
        .as_mut()
        .unwrap()
        .read_exact(&mut bytes)
        .map_err(failure)?;
    upload.offset += bytes.len() as u64;
    if upload.offset == upload.size {
        upload.file = None;
    }
    Ok(bytes)
}

#[tauri::command]
pub fn terminal_transfer_upload_finish(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    file_id: String,
    skipped: bool,
) -> Result<(), String> {
    main_only(&window)?;
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    let entry = job
        .entries
        .iter()
        .find(|entry| entry.id == file_id)
        .ok_or("上传条目无效")?;
    let size = entry.size;
    if !entry.directory
        && !skipped
        && job
            .uploads
            .get(&file_id)
            .is_none_or(|file| file.offset != size)
    {
        return Err("上传确认与已读取长度失配".into());
    }
    if let Some(evidence) = job.evidence.iter_mut().find(|item| item.id == file_id) {
        evidence.status = if skipped {
            "skipped".into()
        } else {
            "completed".into()
        };
        evidence.bytes = if skipped { 0 } else { size };
    }
    job.uploads.remove(&file_id);
    job.record()
}

#[tauri::command]
pub fn terminal_transfer_create(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    path: Vec<String>,
    directory: bool,
    conflict: String,
) -> Result<Entry, String> {
    main_only(&window)?;
    if path.is_empty() || path.len() > 64 || !matches!(conflict.as_str(), "fail" | "rename") {
        return Err("下载路径或冲突策略无效".into());
    }
    for part in &path {
        crate::sftp_files::windows_name(part)?;
    }
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    if job.evidence.len() >= ENTRIES || job.downloads.len() >= 128 {
        return Err("下载文件项数超过预算".into());
    }
    let grant = job
        .destination
        .as_ref()
        .cloned()
        .ok_or("请先通过系统选择器授权目标目录")?;
    for depth in 1..path.len() {
        recorded_directory(&mut job, &grant, &path[..depth].join("/"))?;
    }
    let mut relative = path.join("/");
    if conflict == "rename" {
        let original = path.last().unwrap();
        let parent = &path[..path.len() - 1];
        let mut available = false;
        for index in 0..1000 {
            let name = if index == 0 {
                original.clone()
            } else {
                format!("{original}.{index}")
            };
            let mut candidate = parent.to_vec();
            candidate.push(name);
            let candidate = candidate.join("/");
            match grant.metadata(&candidate) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    relative = candidate;
                    available = true;
                    break;
                }
                Ok(_) => {}
                Err(error) => return Err(error.to_string()),
            }
        }
        if !available {
            return Err("下载目标重名超过1000项".into());
        }
    }
    if directory {
        if grant.metadata(&relative).is_ok() {
            return Err("同名目标目录已存在，请选择自动另存或其他目录".into());
        }
        recorded_directory(&mut job, &grant, &relative)?;
        return Ok(Entry {
            id: String::new(),
            path_id: 0,
            path: relative.split('/').map(String::from).collect(),
            size: 0,
            directory: true,
        });
    }
    let id = crate::sftp_files::unique();
    job.evidence.push(Evidence {
        id: id.clone(),
        name: relative.clone(),
        status: "receiving".into(),
        bytes: 0,
        residual: None,
    });
    let (file, temporary) = grant
        .temporary_recorded(&relative, |name| {
            if let Some(item) = job.evidence.iter_mut().find(|item| item.id == id) {
                item.residual = Some(name.into());
            }
            job.record().map_err(std::io::Error::other)
        })
        .map_err(failure)?;
    job.downloads.insert(
        id.clone(),
        Download {
            file,
            temporary: Some(temporary),
            offset: 0,
        },
    );
    Ok(Entry {
        id,
        path_id: 0,
        path: relative.split('/').map(String::from).collect(),
        size: 0,
        directory: false,
    })
}

#[tauri::command]
pub fn terminal_transfer_write(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    file_id: String,
    offset: u64,
    bytes: Vec<u8>,
) -> Result<(), String> {
    main_only(&window)?;
    if bytes.len() > CHUNK {
        return Err("写入块超过256KiB".into());
    }
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    if job.bytes.saturating_add(bytes.len() as u64) > BATCH_BYTES {
        return Err("下载批次超过64GiB".into());
    }
    let file = job.downloads.get_mut(&file_id).ok_or("下载句柄无效")?;
    if file.offset != offset || offset.saturating_add(bytes.len() as u64) > FILE_BYTES {
        return Err("下载偏移失配或文件超过16GiB".into());
    }
    file.file.write_all(&bytes).map_err(failure)?;
    file.offset += bytes.len() as u64;
    job.bytes += bytes.len() as u64;
    Ok(())
}

#[tauri::command]
pub fn terminal_transfer_finish(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    file_id: String,
    expected_size: u64,
) -> Result<(), String> {
    main_only(&window)?;
    let job = state.job(&job_id)?;
    let mut job = job.lock().map_err(failure)?;
    job.check()?;
    let file = job.downloads.get_mut(&file_id).ok_or("下载句柄无效")?;
    if file.offset != expected_size {
        return Err("下载长度校验失败".into());
    }
    file.file.sync_all().map_err(failure)?;
    file.temporary
        .as_mut()
        .ok_or("文件已发布")?
        .publish()
        .map_err(failure)?;
    let bytes = file.offset;
    job.downloads.remove(&file_id);
    if let Some(item) = job
        .evidence
        .iter_mut()
        .find(|item| item.id == file_id && item.status == "receiving")
    {
        item.status = "completed".into();
        item.bytes = bytes;
        item.residual = None;
    }
    job.record()
}

#[tauri::command]
pub fn terminal_transfer_end(
    window: WebviewWindow,
    state: State<'_, TerminalTransfers>,
    job_id: String,
    reason: String,
) -> Result<EndResult, String> {
    main_only(&window)?;
    if !matches!(
        reason.as_str(),
        "completed" | "cancelled" | "interrupted" | "failed"
    ) {
        return Err("结束状态无效".into());
    }
    let job = state
        .jobs
        .lock()
        .map_err(failure)?
        .remove(&job_id)
        .ok_or("终端文件作业已失效")?;
    let result = job.lock().map_err(failure)?.end(&reason);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_name_create_failure_ends_registered_receiving_evidence_without_a_download_handle() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("existing.bin");
        std::fs::write(&destination, b"original bytes").unwrap();
        let grant = Arc::new(Grant::open(directory.path().to_path_buf()).unwrap());
        let mut job = Job {
            session: "test".into(), attempt: 1, uploads: HashMap::new(),
            downloads: HashMap::new(), destination: Some(grant.clone()), entries: vec![],
            evidence: vec![Evidence { id: "conflict".into(), name: "existing.bin".into(), status: "receiving".into(), bytes: 0, residual: None }],
            journal: directory.path().join("journal.json"), bytes: 0, cancelled: false,
        };
        let mut recorded_part = false;
        let creation = grant.temporary_recorded("existing.bin", |name| {
            recorded_part = true;
            job.evidence[0].residual = Some(name.into());
            job.record().map_err(std::io::Error::other)
        });
        let error = match creation {
            Ok(_) => panic!("Existing destination must reject temporary creation"),
            Err(error) => error,
        };
        assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
        assert!(!recorded_part);
        assert!(job.downloads.is_empty());
        let result = job.end("failed");
        assert!(result.record_error.is_none());
        assert_eq!(result.evidence[0].status, "failed");
        assert_eq!(result.evidence[0].bytes, 0);
        assert!(result.evidence[0].residual.is_none());
        assert_eq!(std::fs::read(destination).unwrap(), b"original bytes");
        let disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&job.journal).unwrap()).unwrap();
        assert_eq!(disk["files"][0]["status"], "failed");
    }

    #[test]
    fn upload_end_preserves_possible_remote_effects_before_the_first_read() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("empty"), []).unwrap();
        std::fs::write(directory.path().join("data"), b"abc").unwrap();
        let grant = Arc::new(Grant::open(directory.path().to_path_buf()).unwrap());
        let mut job = Job {
            session: "test".into(), attempt: 1, uploads: HashMap::new(),
            downloads: HashMap::new(), destination: None, entries: vec![],
            evidence: vec![], journal: directory.path().join("journal.json"),
            bytes: 0, cancelled: false,
        };
        for (index, name) in ["empty", "data"].iter().enumerate() {
            collect_upload(&mut job, &grant, name, index, vec![(*name).into()], 0).unwrap();
        }
        for upload in job.uploads.values_mut() { upload.offered = true; }
        let result = job.end("cancelled");
        assert!(result.record_error.is_none());
        let evidence = result.evidence;
        assert!(evidence.iter().all(|item| item.status == "unconfirmed" && item.bytes == 0));
        let disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&job.journal).unwrap()).unwrap();
        assert!(disk["files"].as_array().unwrap().iter().all(|item| item["status"] == "unconfirmed"));
    }

    #[test]
    fn upload_selected_without_an_offer_retains_the_definite_end_reason() {
        let directory = tempfile::tempdir().unwrap();
        std::fs::write(directory.path().join("empty"), []).unwrap();
        let grant = Arc::new(Grant::open(directory.path().to_path_buf()).unwrap());
        let mut job = Job {
            session: "test".into(), attempt: 1, uploads: HashMap::new(),
            downloads: HashMap::new(), destination: None, entries: vec![],
            evidence: vec![], journal: directory.path().join("journal.json"),
            bytes: 0, cancelled: false,
        };
        collect_upload(&mut job, &grant, "empty", 0, vec!["empty".into()], 0).unwrap();
        assert_eq!(job.end("cancelled").evidence[0].status, "cancelled");
    }

    #[test]
    fn end_returns_residual_and_completed_evidence_when_journal_replacement_fails() {
        let directory = tempfile::tempdir().unwrap();
        let grant = Arc::new(Grant::open(directory.path().to_path_buf()).unwrap());
        let journal = directory.path().join("journal-is-directory");
        std::fs::create_dir(&journal).unwrap();
        let mut job = Job {
            session: "test".into(), attempt: 1, uploads: HashMap::new(),
            downloads: HashMap::new(), destination: Some(grant.clone()), entries: vec![],
            evidence: vec![Evidence { id: "done".into(), name: "published".into(), status: "completed".into(), bytes: 3, residual: None }],
            journal, bytes: 0, cancelled: false,
        };
        let (mut file, temporary) = grant.temporary("partial.bin").unwrap();
        file.write_all(b"abc").unwrap();
        let residual = temporary.residual();
        job.evidence.push(Evidence { id: "partial".into(), name: "partial.bin".into(), status: "receiving".into(), bytes: 0, residual: Some(residual.clone()) });
        job.downloads.insert("partial".into(), Download { file, temporary: Some(temporary), offset: 3 });
        let result = job.end("interrupted");
        assert!(result.record_error.is_some());
        assert_eq!(result.evidence[0].status, "completed");
        assert_eq!(result.evidence[1].status, "interrupted");
        assert_eq!(result.evidence[1].bytes, 3);
        assert_eq!(result.evidence[1].residual.as_deref(), Some(residual.as_str()));
        assert_eq!(std::fs::read(residual).unwrap(), b"abc");
    }
}
