use super::{atomic::Directory, io_error, paths};
use chrono::Local;
use std::{
    io::Read,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};
use suwifi_core::{
    error::CoreError,
    runtime::Report,
    setup::{FileId, FileReadState, MutexGuard, Result, SetupFs},
    storage::{
        baseline::{ConfigBaseline, ConfigSnapshot},
        logs, status,
    },
};
use uuid::Uuid;

const SETTINGS_LIMIT: u64 = 400_000;
static LOG_LOCK: Mutex<()> = Mutex::new(());
const FIXED: [&str; 6] = [
    "settings.xml",
    "suwifi-service.exe",
    "status.txt",
    "events.log",
    "events.log.1",
    "setup.log",
];
#[cfg(test)]
#[path = "../../../../tests/native/files.rs"]
mod tests;
#[derive(Clone)]
pub struct Files(Directory);

fn local() -> Result<Directory> {
    Ok(Directory {
        root: paths::local()?,
        machine: false,
    })
}
fn backup_name(file: FileId, id: Uuid) -> String {
    format!("{}.{}.bak", file.name(), id.simple())
}

impl Files {
    pub fn machine() -> Result<Self> {
        Ok(Self(Directory {
            root: paths::machine()?,
            machine: true,
        }))
    }
    pub fn is_installed_image(&self, path: &Path) -> bool {
        paths::same(&self.0.root.join(FileId::Binary.name()), path)
    }
    pub fn snapshot(&self) -> ConfigSnapshot {
        let read = self.0.read("settings.xml", SETTINGS_LIMIT);
        if matches!(&read, Err(e) if e.kind == "size") {
            return ConfigSnapshot {
                baseline: ConfigBaseline::Corrupt,
                settings: None,
            };
        }
        ConfigSnapshot::from_read(
            read.as_ref()
                .map(|v| v.as_deref())
                .map_err(ToString::to_string),
        )
    }
    pub fn settings(&self) -> Result<Vec<u8>> {
        self.0
            .read("settings.xml", SETTINGS_LIMIT)?
            .ok_or_else(|| CoreError::new("missing", "未找到服务配置。"))
    }
    pub fn events(&self) -> Result<Option<String>> {
        text(&self.0, "events.log", logs::MAX_LOG as u64)
    }
    pub fn previous_events(&self) -> Result<Option<String>> {
        text(&self.0, "events.log.1", logs::MAX_LOG as u64)
    }
    pub fn setup_log(&self) -> Result<Option<String>> {
        text(&self.0, "setup.log", 65536)
    }
    pub fn has_events(&self) -> Result<bool> {
        let Some(_dir) = self.0.root_handle(false)? else {
            return Ok(false);
        };
        Ok(self
            .0
            .open(&self.0.root.join("events.log"), false, 0)?
            .is_some())
    }
    pub fn status(&self) -> Result<Option<(String, SystemTime)>> {
        let Some(_dir) = self.0.root_handle(false)? else {
            return Ok(None);
        };
        let Some(file) = self.0.open(
            &self.0.root.join("status.txt"),
            false,
            windows_sys::Win32::Storage::FileSystem::FILE_GENERIC_READ,
        )?
        else {
            return Ok(None);
        };
        let modified = file
            .metadata()
            .and_then(|m| m.modified())
            .map_err(io_error)?;
        let mut body = String::new();
        file.take(65536)
            .read_to_string(&mut body)
            .map_err(io_error)?;
        Ok(Some((body, modified)))
    }
}

impl SetupFs for Files {
    fn lock(&self) -> Result<Box<dyn MutexGuard>> {
        crate::scm::mutex::acquire()
    }
    fn preflight(&self) -> Result<String> {
        self.0.check(&FIXED, false)?;
        let path = self.0.root.join(FileId::Binary.name());
        let path = path
            .to_str()
            .ok_or_else(|| CoreError::new("image", "服务路径无效。"))?;
        Ok(format!("\"{path}\" --service"))
    }
    fn read(&mut self, file: FileId) -> FileReadState {
        let limit = match file {
            FileId::Settings => SETTINGS_LIMIT,
            FileId::Binary => u64::MAX,
        };
        match self.0.read(file.name(), limit) {
            Ok(None) => FileReadState::Missing,
            Ok(Some(data)) => FileReadState::Present(data),
            Err(e) => FileReadState::ReadFailed(e),
        }
    }
    fn protect(&mut self) -> Result<()> {
        self.0.check(&FIXED, true)
    }
    fn backup(&mut self, file: FileId, id: Uuid, data: &[u8]) -> Result<String> {
        self.0.backup(&backup_name(file, id), data)
    }
    fn clean_backup(&mut self, file: FileId, id: Uuid) -> Result<()> {
        self.0.delete(&backup_name(file, id))
    }
    fn replace(&mut self, file: FileId, data: &[u8]) -> Result<()> {
        self.0.replace(file.name(), data)
    }
    fn delete(&mut self, file: FileId) -> Result<()> {
        self.0.delete(file.name())
    }
    fn report_removed(&mut self) {
        Reporter::new(self.clone()).report_status_and_event(
            "已卸载服务",
            "设置及历史日志保留",
            true,
        );
    }
    fn diagnostic(&mut self, id: Uuid, message: &str) -> Result<()> {
        record(&self.0, id, message).or_else(|_| record(&local()?, id, message))
    }
}
fn text(dir: &Directory, name: &str, limit: u64) -> Result<Option<String>> {
    dir.read(name, limit)?
        .map(|data| {
            String::from_utf8(data).map_err(|_| CoreError::new("encoding", "文本编码无效。"))
        })
        .transpose()
}
fn record(dir: &Directory, id: Uuid, message: &str) -> Result<()> {
    let old = text(dir, "setup.log", 65536)?.unwrap_or_default();
    let new = logs::record_setup(&old, id, Local::now().fixed_offset(), message);
    dir.replace("setup.log", new.as_bytes())
}
pub fn setup_detail(id: Uuid) -> Result<Option<String>> {
    find_setup(id, Files::machine(), local)
}
fn find_setup(
    id: Uuid,
    machine: Result<Files>,
    fallback: impl FnOnce() -> Result<Directory>,
) -> Result<Option<String>> {
    let lookup =
        |d: &Directory| -> Result<Option<String>> {
            Ok(text(d, "setup.log", 65536)?
                .and_then(|s| logs::setup_detail(&s, id).map(str::to_owned)))
        };
    let machine = machine.and_then(|f| lookup(&f.0));
    if matches!(machine, Ok(Some(_))) {
        return machine;
    }
    match lookup(&fallback()?)? {
        Some(s) => Ok(Some(s)),
        None => machine,
    }
}
pub fn read_ui() -> Result<Option<String>> {
    text(&local()?, "ui.xml", 4096)
}
pub fn write_ui(xml: &str) -> Result<()> {
    if xml.len() > 4096 {
        return Err(CoreError::new("size", "主题配置超过 4096 字节。"));
    }
    local()?.replace("ui.xml", xml.as_bytes())
}

pub struct Reporter {
    files: Files,
    pub validation: Option<String>,
    origin: Instant,
    online: Option<u64>,
}
impl Reporter {
    pub fn new(files: Files) -> Self {
        Self {
            files,
            validation: None,
            origin: Instant::now(),
            online: None,
        }
    }
    pub fn report(&mut self, report: Report) {
        self.report_status_and_event(&report.state, &report.detail, report.log);
    }
    pub fn report_status_and_event(&mut self, state: &str, detail: &str, log: bool) {
        self.write(state, detail, log, self.origin.elapsed().as_millis() as u64);
    }
    pub fn try_stop_event(&self, state: &str, detail: &str, deadline: Instant) {
        let Ok(_guard) = LOG_LOCK.try_lock() else {
            return;
        };
        if Instant::now() >= deadline {
            return;
        }
        let body = status::format_status(Local::now().naive_local(), state, detail, None);
        let _ = self.files.0.replace("status.txt", body.as_bytes());
        if Instant::now() < deadline {
            let _ = self.files.0.append(&logs::event_line(&body));
        }
    }
    fn write(&mut self, state: &str, detail: &str, log: bool, now: u64) {
        if !status::should_write(state, log, self.online, now) {
            return;
        }
        let time = Local::now().naive_local();
        let body = status::format_status(time, state, detail, self.validation.as_deref());
        self.online = None;
        for attempt in 0..3 {
            if self.files.0.replace("status.txt", body.as_bytes()).is_ok() {
                if state == "联网正常" {
                    self.online = Some(now);
                }
                break;
            }
            if attempt < 2 {
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        if log {
            let line = logs::event_line(&status::format_status(time, state, detail, None));
            let _lock = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let _ = self.files.0.append(&line);
        }
    }
}
