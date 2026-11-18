//! Only the native drop event supplies local paths. The webview chooses a
//! remote destination and redeems each part of the selection at most once.
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{DragDropEvent, Emitter, Manager};

const MAX_ROOTS: usize = 128;
const LIFETIME: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Drops(Mutex<DropState>);

#[derive(Default)]
struct DropState {
    sequence: u64,
    page: u64,
    dragging: Option<u64>,
    selection: Option<(u64, Instant, Vec<PathBuf>)>,
    claimed: HashMap<u64, Grant>,
}

struct Grant {
    created: Instant,
    job: String,
    directory: String,
    files: Vec<PathBuf>,
    folders: Vec<PathBuf>,
}

#[derive(Clone, Serialize)]
struct Position<'a> {
    phase: &'a str,
    id: u64,
    x: f64,
    y: f64,
}

#[derive(Serialize)]
pub struct Counts {
    files: usize,
    folders: usize,
}

impl Drops {
    pub fn reset(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.page += 1;
            state.dragging = None;
            state.selection = None;
            state.claimed.clear();
        }
    }

    pub fn paths(
        &self,
        id: u64,
        job: &str,
        directory: &str,
        folders: bool,
    ) -> Result<Vec<PathBuf>, String> {
        let mut state = self.0.lock().map_err(|_| "拖放状态不可用")?;
        let grant = state.claimed.get_mut(&id).ok_or("请重新拖入文件或目录")?;
        if grant.created.elapsed() > LIFETIME || grant.job != job || grant.directory != directory {
            return Err("拖放已过期或目标已变化，请重新拖入".into());
        }
        let paths = std::mem::take(if folders {
            &mut grant.folders
        } else {
            &mut grant.files
        });
        if grant.files.is_empty() && grant.folders.is_empty() {
            state.claimed.remove(&id);
        }
        if paths.is_empty() {
            Err("该部分已处理或不包含所需类型".into())
        } else {
            Ok(paths)
        }
    }
}

pub fn event(window: &tauri::Window, event: &DragDropEvent) {
    if window.label() != "main" {
        return;
    }
    let drops = window.state::<Drops>();
    let Ok(mut state) = drops.0.lock() else {
        return;
    };
    let (phase, id, x, y) = match event {
        DragDropEvent::Enter { position, .. } => {
            state.sequence += 1;
            let id = state.sequence;
            state.dragging = Some(id);
            state.selection = None;
            ("enter", id, position.x, position.y)
        }
        DragDropEvent::Over { position } => {
            let Some(id) = state.dragging else { return };
            ("over", id, position.x, position.y)
        }
        DragDropEvent::Leave => {
            let Some(id) = state.dragging.take() else {
                return;
            };
            ("leave", id, 0.0, 0.0)
        }
        DragDropEvent::Drop { paths, position } => {
            let Some(id) = state.dragging.take() else {
                return;
            };
            // Keep one extra item to report excessive selections without cloning an unbounded list.
            state.selection = Some((
                id,
                Instant::now(),
                paths.iter().take(MAX_ROOTS + 1).cloned().collect(),
            ));
            ("drop", id, position.x, position.y)
        }
        _ => return,
    };
    drop(state);
    let _ = window.emit_to("main", "sftp-native-drag", Position { phase, id, x, y });
}

fn classify(paths: Vec<PathBuf>, job: String, directory: String) -> Result<Grant, String> {
    if paths.is_empty() || paths.len() > MAX_ROOTS {
        return Err("每次最多拖入 64 个文件和 64 个目录".into());
    }
    let mut grant = Grant {
        created: Instant::now(),
        job,
        directory,
        files: vec![],
        folders: vec![],
    };
    let mut names = HashSet::new();
    for path in paths {
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or("拖放来源名称无效")?;
        if !names.insert(name.to_owned()) {
            return Err(format!("此批包含同名目标 {name}，请分开拖入"));
        }
        let meta = std::fs::symlink_metadata(&path).map_err(|e| format!("{name}：{e}"))?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(format!("请选择真实文件或目录：{name}"));
            }
        }
        if meta.is_dir() {
            grant.folders.push(path);
        } else if meta.is_file() {
            grant.files.push(path);
        } else {
            return Err(format!("请选择真实文件或目录：{name}"));
        }
    }
    if grant.files.len() > 64 || grant.folders.len() > 64 {
        return Err("每次最多拖入 64 个文件和 64 个目录".into());
    }
    Ok(grant)
}

#[tauri::command]
pub async fn sftp_claim_drop(
    drops: tauri::State<'_, Drops>,
    jobs: tauri::State<'_, crate::tool_jobs::ToolJobs>,
    id: u64,
    job_id: String,
    directory: String,
) -> Result<Counts, String> {
    crate::sftp_protocol::path(&directory)?;
    jobs.sftp_control(&job_id)?;
    let (paths, page) = {
        let mut state = drops.0.lock().map_err(|_| "拖放状态不可用")?;
        if !state
            .selection
            .as_ref()
            .is_some_and(|(pending, time, _)| *pending == id && time.elapsed() <= LIFETIME)
        {
            return Err("拖放已失效，请重新拖入".into());
        }
        (state.selection.take().unwrap().2, state.page)
    };
    let grant = tauri::async_runtime::spawn_blocking(move || classify(paths, job_id, directory))
        .await
        .map_err(|e| e.to_string())??;
    let counts = Counts {
        files: grant.files.len(),
        folders: grant.folders.len(),
    };
    let mut state = drops.0.lock().map_err(|_| "拖放状态不可用")?;
    if state.page != page {
        return Err("工作台已重新加载，请重新拖入".into());
    }
    state
        .claimed
        .retain(|_, old| old.created.elapsed() <= LIFETIME);
    if state.claimed.len() >= 16 {
        return Err("正在处理其他拖放，请稍后再试".into());
    }
    state.claimed.insert(id, grant);
    Ok(counts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_is_bound_to_job_and_directory_and_each_kind_is_claimed_once() {
        let sources = tempfile::tempdir().unwrap();
        let file = sources.path().join("部署.txt");
        let folder = sources.path().join("目录");
        std::fs::write(&file, "hello").unwrap();
        std::fs::create_dir(&folder).unwrap();
        let grant = classify(
            vec![file.clone(), folder.clone()],
            "job".into(),
            "/data".into(),
        )
        .unwrap();
        let drops = Drops::default();
        drops.0.lock().unwrap().claimed.insert(1, grant);
        assert!(drops.paths(1, "other", "/data", false).is_err());
        assert!(drops.paths(1, "job", "/elsewhere", true).is_err());
        assert_eq!(drops.paths(1, "job", "/data", false).unwrap(), vec![file]);
        assert!(drops.paths(1, "job", "/data", false).is_err());
        assert_eq!(drops.paths(1, "job", "/data", true).unwrap(), vec![folder]);
        assert!(drops.paths(1, "job", "/data", true).is_err());
    }
}
