//! A local browser rooted in a handle obtained from an explicit directory picker.
//! The webview presents only a revision and names from the bound snapshot.
use super::{protocol, tree, Local, Selecting, Task, ToolJobs, QUEUE_LIMIT};
use crate::sftp_local::{linked, Grant, Stamp};
use serde::Serialize;
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
};
use tauri::State;

const ENTRY_LIMIT: usize = 2_048;
const DEPTH_LIMIT: usize = 64;

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Directory,
    File,
    Other,
}

#[derive(Clone, Serialize)]
struct Entry {
    name: String,
    kind: Kind,
    #[serde(skip)]
    stamp: Stamp,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Directory {
    grant_id: String,
    revision: u64,
    path_label: String,
    at_root: bool,
    entries: Vec<Entry>,
    limited: bool,
    skipped: usize,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceEntrySummary {
    pub name: String,
    pub kind: &'static str,
    pub size: Option<u64>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceGrantSummary {
    pub job_id: String,
    pub grant_id: String,
    pub revision: u64,
    pub path_label: String,
    pub at_root: bool,
    pub limited: bool,
    pub skipped: usize,
    pub entries: Vec<WorkspaceEntrySummary>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UploadFilePreview {
    pub name: String,
    pub size: u64,
    pub local_label: String,
    pub remote_path: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UploadPreview {
    pub job_id: String,
    pub grant_id: String,
    pub revision: u64,
    pub local_directory_label: String,
    pub remote_directory: String,
    pub files: Vec<UploadFilePreview>,
    pub total_bytes: u64,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadPreview {
    pub job_id: String,
    pub grant_id: String,
    pub revision: u64,
    pub local_directory_label: String,
    pub remote_paths: Vec<String>,
    pub recoverable: bool,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadEnqueuedReceipt {
    pub batch_id: String,
    pub local_directory_label: String,
    pub remote_paths: Vec<String>,
}

#[derive(Clone)]
struct Scope {
    job_id: String,
    grant: Arc<Grant>,
    relative: String,
    directory: Arc<Directory>,
}

#[derive(Default)]
struct Slot {
    generation: u64,
    current: Option<Scope>,
}

#[derive(Clone, Default)]
pub(crate) struct LocalWorkspace(Arc<Mutex<Slot>>);

impl LocalWorkspace {
    pub(crate) fn reset(&self) {
        if let Ok(mut slot) = self.0.lock() {
            slot.generation = slot.generation.wrapping_add(1);
            slot.current = None;
        }
    }

    fn scope(&self, job_id: &str, grant_id: &str, revision: u64) -> Result<Scope, String> {
        self.0
            .lock()
            .map_err(|_| "本地目录授权不可用")?
            .current
            .as_ref()
            .filter(|scope| {
                scope.job_id == job_id
                    && scope.directory.grant_id == grant_id
                    && scope.directory.revision == revision
            })
            .cloned()
            .ok_or_else(|| "本地目录已变化，请重新选择或刷新。".into())
    }

    pub(crate) fn inspect_current(
        &self,
        job_id: Option<&str>,
    ) -> Result<Option<WorkspaceGrantSummary>, String> {
        let slot = self.0.lock().map_err(|_| "本地目录授权不可用")?;
        let Some(scope) = slot.current.as_ref() else {
            return Ok(None);
        };
        if let Some(expected_job) = job_id.map(str::trim).filter(|s| !s.is_empty()) {
            if scope.job_id != expected_job {
                return Ok(None);
            }
        }
        Ok(Some(summarize_scope(scope)))
    }

    pub(crate) fn preview_upload(
        &self,
        jobs: &ToolJobs,
        job_id: &str,
        grant_id: &str,
        revision: u64,
        names: &[String],
        remote_directory: &str,
    ) -> Result<UploadPreview, String> {
        protocol::path(remote_directory)?;
        if !remote_directory.starts_with('/') || names.is_empty() || names.len() > QUEUE_LIMIT {
            return Err("请选择当前目录中1至64个普通文件和远端绝对目录。".into());
        }
        let scope = self.scope(job_id, grant_id, revision)?;
        let control = jobs.sftp_control(job_id)?;
        control.ensure_queue_ready(names.len())?;

        let mut unique = HashSet::new();
        let mut files = Vec::with_capacity(names.len());
        let mut total_bytes: u64 = 0;

        for name in names {
            if !unique.insert(name.clone()) {
                return Err("不能重复选择同一文件。".into());
            }
            let entry = scope
                .directory
                .entries
                .iter()
                .find(|entry| entry.name == *name && entry.kind == Kind::File)
                .ok_or("请选择当前列表中的普通文件。")?;
            let relative = join(&scope.relative, name);
            scope
                .grant
                .file_unchanged(&relative, &entry.stamp)
                .map_err(|error| error.to_string())?;
            let remote_path = protocol::join(remote_directory, name)?;
            let size = entry.stamp.size();
            total_bytes = total_bytes.saturating_add(size);
            files.push(UploadFilePreview {
                name: name.clone(),
                size,
                local_label: scope.grant.label.join(&relative).display().to_string(),
                remote_path,
            });
        }

        Ok(UploadPreview {
            job_id: job_id.to_owned(),
            grant_id: grant_id.to_owned(),
            revision,
            local_directory_label: scope.directory.path_label.clone(),
            remote_directory: remote_directory.to_owned(),
            files,
            total_bytes,
        })
    }

    pub(crate) fn enqueue_upload(
        &self,
        jobs: &ToolJobs,
        job_id: &str,
        grant_id: &str,
        revision: u64,
        names: Vec<String>,
        remote_directory: String,
    ) -> Result<Vec<String>, String> {
        protocol::path(&remote_directory)?;
        if !remote_directory.starts_with('/') || names.is_empty() || names.len() > QUEUE_LIMIT {
            return Err("请选择当前目录中1至64个普通文件和远端绝对目录。".into());
        }
        let scope = self.scope(job_id, grant_id, revision)?;
        let selecting = Selecting::new(jobs.sftp_control(job_id)?)?;
        let mut unique = HashSet::new();
        let mut tasks = Vec::with_capacity(names.len());
        let mut task_ids = Vec::with_capacity(names.len());
        for name in names {
            if !unique.insert(name.clone()) {
                return Err("不能重复选择同一文件。".into());
            }
            let entry = scope
                .directory
                .entries
                .iter()
                .find(|entry| entry.name == name && entry.kind == Kind::File)
                .ok_or("请选择当前列表中的普通文件。")?;
            let relative = join(&scope.relative, &name);
            let file = scope
                .grant
                .file(&relative, &entry.stamp)
                .map_err(|error| error.to_string())?;
            let mut task = Task::new(
                protocol::join(&remote_directory, &name)?,
                "upload",
                Local::Upload(file),
                Some(entry.stamp.size()),
            );
            task.source_label = Some(scope.grant.label.join(&relative).display().to_string());
            task_ids.push(task.view.id.clone());
            tasks.push(task);
        }
        selecting.0.files(tasks)?;
        Ok(task_ids)
    }

    pub(crate) fn preview_download(
        &self,
        jobs: &ToolJobs,
        job_id: &str,
        grant_id: &str,
        revision: u64,
        remote_paths: &[String],
        recoverable: bool,
    ) -> Result<DownloadPreview, String> {
        if remote_paths.is_empty() || remote_paths.len() > QUEUE_LIMIT {
            return Err("请选择1至64个远端文件或目录。".into());
        }
        let scope = self.scope(job_id, grant_id, revision)?;
        let control = jobs.sftp_control(job_id)?;
        control.ensure_batch_ready()?;
        scope
            .grant
            .verify_directory(&scope.relative, None)
            .map_err(|error| error.to_string())?;

        let mut seen_remote = HashSet::new();
        let mut seen_local_upper = HashSet::new();
        let mut validated_paths = Vec::with_capacity(remote_paths.len());
        for remote in remote_paths {
            protocol::path(remote)?;
            if !remote.starts_with('/')
                || remote == "/"
                || remote.split('/').any(|v| v == "." || v == "..")
            {
                return Err("请选择具体远端绝对路径。".into());
            }
            let name = protocol::filename(remote);
            protocol::name(name)?;
            Grant::components(name).map_err(|error| error.to_string())?;
            if !seen_remote.insert(remote.clone()) {
                return Err("不能重复选择同一远端路径。".into());
            }
            if !seen_local_upper.insert(name.to_uppercase()) {
                return Err("目标文件名在 Windows 下存在大小写冲突。".into());
            }
            let target_rel = join(&scope.relative, name);
            if scope.grant.metadata(&target_rel).is_ok() {
                return Err(format!(
                    "本地受权目录中已存在同名条目「{name}」，不会覆盖已有文件或目录。"
                ));
            }
            validated_paths.push(remote.clone());
        }

        Ok(DownloadPreview {
            job_id: job_id.to_owned(),
            grant_id: grant_id.to_owned(),
            revision,
            local_directory_label: scope.directory.path_label.clone(),
            remote_paths: validated_paths,
            recoverable,
        })
    }

    pub(crate) fn enqueue_download(
        &self,
        jobs: &ToolJobs,
        job_id: &str,
        grant_id: &str,
        revision: u64,
        remote_paths: Vec<String>,
        recoverable: bool,
    ) -> Result<DownloadEnqueuedReceipt, String> {
        let preview =
            self.preview_download(jobs, job_id, grant_id, revision, &remote_paths, recoverable)?;
        let scope = self.scope(job_id, grant_id, revision)?;
        let selecting = Selecting::new(jobs.sftp_control(job_id)?)?;
        let batch = tree::Batch::download_in_workspace(
            preview.remote_paths.clone(),
            scope.grant,
            &scope.relative,
            recoverable,
        )?;
        let batch_id = batch
            .shared
            .lock()
            .map_err(|_| "目录批次状态不可用")?
            .view
            .id
            .clone();
        selecting.0.submit_batch(batch)?;
        Ok(DownloadEnqueuedReceipt {
            batch_id,
            local_directory_label: preview.local_directory_label,
            remote_paths: preview.remote_paths,
        })
    }

    #[cfg(test)]
    pub(crate) fn bind_for_test(
        &self,
        job_id: String,
        path: std::path::PathBuf,
        grant_id: String,
        revision: u64,
    ) -> Result<WorkspaceGrantSummary, String> {
        let grant = Arc::new(Grant::open(path).map_err(|e| e.to_string())?);
        let directory = Arc::new(scan(&grant, "", grant_id, revision)?);
        let scope = Scope {
            job_id,
            grant,
            relative: String::new(),
            directory,
        };
        let summary = summarize_scope(&scope);
        self.0.lock().unwrap().current = Some(scope);
        Ok(summary)
    }
}

fn summarize_scope(scope: &Scope) -> WorkspaceGrantSummary {
    let entries = scope
        .directory
        .entries
        .iter()
        .map(|entry| {
            let (kind, size) = match entry.kind {
                Kind::Directory => ("directory", None),
                Kind::File => ("file", Some(entry.stamp.size())),
                Kind::Other => ("other", None),
            };
            WorkspaceEntrySummary {
                name: entry.name.clone(),
                kind,
                size,
            }
        })
        .collect();
    WorkspaceGrantSummary {
        job_id: scope.job_id.clone(),
        grant_id: scope.directory.grant_id.clone(),
        revision: scope.directory.revision,
        path_label: scope.directory.path_label.clone(),
        at_root: scope.directory.at_root,
        limited: scope.directory.limited,
        skipped: scope.directory.skipped,
        entries,
    }
}

fn join(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_owned()
    } else {
        format!("{directory}/{name}")
    }
}

fn scan(
    grant: &Grant,
    relative: &str,
    grant_id: String,
    revision: u64,
) -> Result<Directory, String> {
    let parent = grant
        .directory(relative)
        .map_err(|error| error.to_string())?;
    let entries = parent.dir.entries().map_err(|error| error.to_string())?;
    let mut visible = Vec::new();
    let mut limited = false;
    let mut skipped = 0;
    for (index, entry) in entries.enumerate() {
        if index == ENTRY_LIMIT {
            limited = true;
            break;
        }
        let entry = entry.map_err(|error| error.to_string())?;
        let Ok(name) = entry.file_name().into_string() else {
            skipped += 1;
            continue;
        };
        if super::windows_name(&name).is_err() {
            skipped += 1;
            continue;
        }
        let Ok(metadata) = parent.dir.symlink_metadata(&name) else {
            skipped += 1;
            continue;
        };
        let kind = if linked(&metadata) {
            Kind::Other
        } else if metadata.is_dir() {
            Kind::Directory
        } else if metadata.is_file() {
            Kind::File
        } else {
            Kind::Other
        };
        visible.push(Entry {
            name,
            kind,
            stamp: Stamp::of(&metadata),
        });
    }
    visible.sort_unstable_by(|left, right| {
        (left.kind != Kind::Directory, &left.name)
            .cmp(&(right.kind != Kind::Directory, &right.name))
    });
    Ok(Directory {
        grant_id,
        revision,
        path_label: grant.label.join(relative).display().to_string(),
        at_root: relative.is_empty(),
        entries: visible,
        limited,
        skipped,
    })
}

#[tauri::command]
pub(crate) async fn sftp_workspace_pick(
    app: tauri::AppHandle,
    state: State<'_, LocalWorkspace>,
    jobs: State<'_, ToolJobs>,
    job_id: String,
) -> Result<Option<Directory>, String> {
    let selection = Selecting::new(jobs.sftp_control(&job_id)?)?;
    let generation = {
        let mut slot = state.0.lock().map_err(|_| "本地目录授权不可用")?;
        slot.generation = slot.generation.wrapping_add(1);
        slot.generation
    };
    let dialog = crate::native_sftp_window::file_dialog(&app);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = dialog
            .set_title("选择本地根目录，用于浏览及文件传输")
            .pick_folder()
        else {
            return Ok(None);
        };
        selection.0.check()?;
        let grant = Arc::new(Grant::open(path).map_err(|error| error.to_string())?);
        let grant_id = crate::tool_jobs::new_capability().map_err(|error| error.to_string())?;
        let directory = Arc::new(scan(&grant, "", grant_id, 1)?);
        selection.0.check()?;
        Ok::<_, String>(Some(Scope {
            job_id,
            grant,
            relative: String::new(),
            directory,
        }))
    })
    .await
    .map_err(|error| error.to_string())??;
    let Some(scope) = result else {
        return Ok(None);
    };
    let mut slot = state.0.lock().map_err(|_| "本地目录授权不可用")?;
    if generation != slot.generation {
        return Err("本地目录选择已失效，请重新选择。".into());
    }
    let view = scope.directory.as_ref().clone();
    slot.current = Some(scope);
    Ok(Some(view))
}

#[tauri::command]
pub(crate) async fn sftp_workspace_browse(
    state: State<'_, LocalWorkspace>,
    jobs: State<'_, ToolJobs>,
    job_id: String,
    grant_id: String,
    revision: u64,
    child: Option<String>,
    parent: bool,
) -> Result<Directory, String> {
    let control = jobs.sftp_control(&job_id)?;
    let scope = state.scope(&job_id, &grant_id, revision)?;
    let (relative, expected) = if let Some(name) = child {
        if parent || scope.relative.split('/').count() >= DEPTH_LIMIT {
            return Err("本地目录导航超出允许范围。".into());
        }
        let entry = scope
            .directory
            .entries
            .iter()
            .find(|entry| entry.name == name && entry.kind == Kind::Directory)
            .ok_or("请选择当前列表中的真实目录。")?;
        (
            join(&scope.relative, &entry.name),
            Some(entry.stamp.identity()),
        )
    } else if parent {
        (
            scope
                .relative
                .rsplit_once('/')
                .map(|(previous, _)| previous)
                .unwrap_or("")
                .to_owned(),
            None,
        )
    } else {
        (scope.relative.clone(), None)
    };
    let replacement = tauri::async_runtime::spawn_blocking(move || {
        scope
            .grant
            .verify_directory(&relative, expected)
            .map_err(|error| error.to_string())?;
        let directory = Arc::new(scan(
            &scope.grant,
            &relative,
            grant_id,
            revision.saturating_add(1),
        )?);
        control.check()?;
        Ok::<_, String>(Scope {
            relative,
            directory,
            ..scope
        })
    })
    .await
    .map_err(|error| error.to_string())??;
    let mut slot = state.0.lock().map_err(|_| "本地目录授权不可用")?;
    if !slot.current.as_ref().is_some_and(|current| {
        current.job_id == job_id
            && current.directory.grant_id == replacement.directory.grant_id
            && current.directory.revision == revision
    }) {
        return Err("本地目录已变化，请重新选择或刷新。".into());
    }
    let view = replacement.directory.as_ref().clone();
    slot.current = Some(replacement);
    Ok(view)
}

#[tauri::command]
pub(crate) fn sftp_workspace_release(
    state: State<'_, LocalWorkspace>,
    job_id: String,
    grant_id: String,
) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|_| "本地目录授权不可用")?;
    if slot
        .current
        .as_ref()
        .is_some_and(|scope| scope.job_id == job_id && scope.directory.grant_id == grant_id)
    {
        slot.current = None;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn sftp_workspace_upload(
    state: State<'_, LocalWorkspace>,
    jobs: State<'_, ToolJobs>,
    job_id: String,
    grant_id: String,
    revision: u64,
    names: Vec<String>,
    directory: String,
) -> Result<(), String> {
    protocol::path(&directory)?;
    if !directory.starts_with('/') || names.is_empty() || names.len() > QUEUE_LIMIT {
        return Err("请选择当前目录中1至64个普通文件和远端绝对目录。".into());
    }
    let scope = state.scope(&job_id, &grant_id, revision)?;
    let selecting = Selecting::new(jobs.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut unique = HashSet::new();
        let mut tasks = Vec::with_capacity(names.len());
        for name in names {
            if !unique.insert(name.clone()) {
                return Err("不能重复选择同一文件。".into());
            }
            let entry = scope
                .directory
                .entries
                .iter()
                .find(|entry| entry.name == name && entry.kind == Kind::File)
                .ok_or("请选择当前列表中的普通文件。")?;
            let relative = join(&scope.relative, &name);
            let file = scope
                .grant
                .file(&relative, &entry.stamp)
                .map_err(|error| error.to_string())?;
            let mut task = Task::new(
                protocol::join(&directory, &name)?,
                "upload",
                Local::Upload(file),
                Some(entry.stamp.size()),
            );
            task.source_label = Some(scope.grant.label.join(&relative).display().to_string());
            tasks.push(task);
        }
        selecting.0.files(tasks)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn sftp_workspace_download(
    state: State<'_, LocalWorkspace>,
    jobs: State<'_, ToolJobs>,
    job_id: String,
    grant_id: String,
    revision: u64,
    paths: Vec<String>,
    recoverable: bool,
) -> Result<(), String> {
    let scope = state.scope(&job_id, &grant_id, revision)?;
    let selecting = Selecting::new(jobs.sftp_control(&job_id)?)?;
    tauri::async_runtime::spawn_blocking(move || {
        let batch =
            tree::Batch::download_in_workspace(paths, scope.grant, &scope.relative, recoverable)?;
        selecting.0.submit_batch(batch)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_snapshot_carries_readable_entries_and_rejects_old_revisions() {
        let root = tempfile::tempdir().unwrap();
        let nested = root.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("a.txt"), "original").unwrap();
        let grant = Arc::new(Grant::open(root.path().to_path_buf()).unwrap());
        let outer = scan(&grant, "", "test-grant".into(), 1).unwrap();
        assert!(outer.at_root);
        assert!(outer
            .entries
            .iter()
            .any(|entry| entry.name == "nested" && entry.kind == Kind::Directory));
        let inner = scan(&grant, "nested", "test-grant".into(), 2).unwrap();
        let original = inner
            .entries
            .iter()
            .find(|entry| entry.name == "a.txt")
            .unwrap();
        assert!(grant.file("nested/a.txt", &original.stamp).is_ok());
        std::fs::write(nested.join("a.txt"), "changed size").unwrap();
        assert!(grant.file("nested/a.txt", &original.stamp).is_err());

        let local = LocalWorkspace::default();
        local.0.lock().unwrap().current = Some(Scope {
            job_id: "job".into(),
            grant,
            relative: "nested".into(),
            directory: Arc::new(inner),
        });
        assert!(local.scope("job", "test-grant", 2).is_ok());
        assert!(local.scope("job", "test-grant", 1).is_err());
        assert!(local.scope("different-job", "test-grant", 2).is_err());
        local.reset();
        assert!(local.scope("job", "test-grant", 2).is_err());
    }
}
