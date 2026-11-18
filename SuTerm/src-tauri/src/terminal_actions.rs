use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{State, WebviewWindow};

#[derive(Clone, Default)]
pub struct TerminalActions(Arc<Mutex<ActionState>>);
struct ActionState {
    generation: u64,
    shutting_down: bool,
    active: HashMap<String, Arc<AtomicBool>>,
    cancelled: VecDeque<String>,
}
impl Default for ActionState {
    fn default() -> Self {
        Self {
            generation: 1,
            shutting_down: false,
            active: HashMap::new(),
            cancelled: VecDeque::new(),
        }
    }
}
impl TerminalActions {
    pub fn shutdown(&self) {
        let mut state = self.0.lock().unwrap();
        state.shutting_down = true;
        for cancel in state.active.values() {
            cancel.store(true, Ordering::Release);
        }
    }
    pub fn reset_page(&self) {
        let mut state = self.0.lock().unwrap();
        if state.shutting_down {
            return;
        }
        state.generation = state.generation.saturating_add(1);
        for cancel in state.active.values() {
            cancel.store(true, Ordering::Release);
        }
        state.cancelled.clear();
    }
    fn reserve(&self, id: &str, expected_epoch: u64) -> Result<Arc<AtomicBool>, String> {
        let mut state = self.0.lock().map_err(|_| "本地动作状态不可用")?;
        if state.shutting_down || state.generation != expected_epoch {
            return Err("本地动作所属页面已经变化或正在退出".into());
        }
        if state.cancelled.contains(&id.to_owned()) {
            return Err("本地程序动作已经取消".into());
        }
        if state.active.len() >= 4 || state.active.contains_key(id) {
            return Err("本地程序动作已运行或达到4项并发预算".into());
        }
        let cancel = Arc::new(AtomicBool::new(false));
        state.active.insert(id.to_owned(), cancel.clone());
        Ok(cancel)
    }
    pub fn is_idle(&self) -> bool {
        self.0.lock().unwrap().active.is_empty()
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionResult {
    code: Option<u32>,
    stdout: String,
    stderr: String,
    cancelled: bool,
    truncated: bool,
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("本地程序动作由主窗口管理".into());
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_action_epoch(
    window: WebviewWindow,
    state: State<'_, TerminalActions>,
) -> Result<u64, String> {
    main_only(&window)?;
    let state = state.0.lock().map_err(|_| "本地动作状态不可用")?;
    if state.shutting_down {
        return Err("应用正在退出".into());
    }
    Ok(state.generation)
}

#[tauri::command]
pub fn terminal_action_cancel(
    window: WebviewWindow,
    state: State<'_, TerminalActions>,
    id: String,
    expected_epoch: u64,
) -> Result<(), String> {
    main_only(&window)?;
    let mut actions = state.0.lock().map_err(|_| "本地动作状态不可用")?;
    if actions.generation != expected_epoch {
        return Ok(());
    }
    if let Some(cancel) = actions.active.get(&id) {
        cancel.store(true, Ordering::Release);
    }
    if !actions.cancelled.contains(&id) {
        actions.cancelled.push_back(id);
    }
    while actions.cancelled.len() > 256 {
        actions.cancelled.pop_front();
    }
    Ok(())
}

#[tauri::command]
pub async fn terminal_action_run(
    window: WebviewWindow,
    state: State<'_, TerminalActions>,
    id: String,
    expected_epoch: u64,
    program: PathBuf,
    arguments: Vec<String>,
) -> Result<ActionResult, String> {
    main_only(&window)?;
    if id.is_empty()
        || id.len() > 128
        || !program.is_absolute()
        || !program.is_file()
        || arguments.len() > 64
        || arguments
            .iter()
            .any(|arg| arg.contains('\0') || arg.len() > 4096)
        || arguments.iter().map(String::len).sum::<usize>() > 32768
    {
        return Err("本地程序或参数无效，请保存绝对程序路径及参数列表".into());
    }
    let cancel = state.reserve(&id, expected_epoch)?;
    let active = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = run_program(program, arguments, cancel);
        active.0.lock().unwrap().active.remove(&id);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(windows)]
fn run_program(
    program: PathBuf,
    arguments: Vec<String>,
    cancel: Arc<AtomicBool>,
) -> Result<ActionResult, String> {
    let arguments = arguments
        .into_iter()
        .map(std::ffi::OsString::from)
        .collect::<Vec<_>>();
    if cancel.load(Ordering::Acquire) {
        return Err("本地动作已取消".into());
    }
    let environment = std::env::vars_os()
        .filter(|(key, _)| {
            let key = key.to_string_lossy().to_ascii_uppercase();
            !key.starts_with("SUTERM_") && key != "SSH_ASKPASS" && key != "SSH_ASKPASS_REQUIRE"
        })
        .collect::<Vec<_>>();
    let (child, stdout, stderr) =
        crate::tool_jobs::process::NativeProcess::spawn(&program, &arguments, &environment)
            .map_err(|e| e.to_string())?;
    let over_budget = Arc::new(AtomicBool::new(false));
    let drain = |stream: std::fs::File| {
        let budget = over_budget.clone();
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let mut stream = stream;
            let mut buffer = [0u8; 8192];
            loop {
                match stream.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        let remaining = 65536usize.saturating_sub(bytes.len());
                        bytes.extend_from_slice(&buffer[..count.min(remaining)]);
                        if count > remaining {
                            budget.store(true, Ordering::Release);
                        }
                    }
                }
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let stdout = drain(stdout);
    let stderr = drain(stderr);
    let started = Instant::now();
    let mut cancelled = false;
    let code = loop {
        if cancel.load(Ordering::Acquire)
            || over_budget.load(Ordering::Acquire)
            || started.elapsed() > Duration::from_secs(15)
        {
            cancelled = true;
            child.terminate();
            break child.try_wait().ok().flatten();
        }
        if let Some(code) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(code);
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    child.wait_tree().map_err(|e| e.to_string())?;
    Ok(ActionResult {
        code,
        stdout: stdout.join().unwrap_or_default(),
        stderr: stderr.join().unwrap_or_default(),
        cancelled,
        truncated: over_budget.load(Ordering::Acquire),
    })
}
#[cfg(not(windows))]
fn run_program(
    _program: PathBuf,
    _arguments: Vec<String>,
    _cancel: Arc<AtomicBool>,
) -> Result<ActionResult, String> {
    Err("本地程序动作需要Windows桌面宿主".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn page_epoch_and_shutdown_reject_late_program_launches() {
        let state = TerminalActions::default();
        let old_epoch = state.0.lock().unwrap().generation;
        let old = state.reserve("old", old_epoch).unwrap();
        state.reset_page();
        assert!(old.load(Ordering::Acquire));
        assert!(state.reserve("late", old_epoch).is_err());
        let new_epoch = state.0.lock().unwrap().generation;
        let current = state.reserve("current", new_epoch).unwrap();
        state.shutdown();
        assert!(current.load(Ordering::Acquire));
        assert!(state.reserve("after-shutdown", new_epoch).is_err());
        state.reset_page();
        assert!(state.reserve("after-reset", new_epoch).is_err());
    }
    #[test]
    fn cancellation_and_per_attempt_queue_budgets_are_atomic() {
        let state = TerminalActions::default();
        state
            .0
            .lock()
            .unwrap()
            .cancelled
            .push_back("cancelled-before-start".into());
        assert!(state.reserve("cancelled-before-start", 1).is_err());
        for id in ["one", "two", "three", "four"] {
            state.reserve(id, 1).unwrap();
        }
        assert!(state.reserve("five", 1).is_err());
        assert!(state.reserve("one", 1).is_err());
    }
}
