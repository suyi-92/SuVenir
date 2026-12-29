pub(crate) mod acl;
mod atomic;
mod files;
pub mod paths;
pub use files::{read_ui, setup_detail, write_ui, Files, Reporter};
use suwifi_core::error::CoreError;

pub fn open_companion(
    directory: &std::path::Path,
) -> suwifi_core::setup::Result<(std::fs::File, std::fs::File)> {
    use std::{fs::OpenOptions, os::windows::fs::OpenOptionsExt};
    use windows_sys::Win32::Storage::FileSystem::*;
    let dir = atomic::Directory {
        root: directory.to_owned(),
        machine: false,
    };
    let parent = dir.root_handle(false)?.ok_or_else(|| win_error(3))?;
    let path = directory.join("suwifi-service.exe");
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
        .map_err(io_error)?;
    acl::check(&file, &path, false, false)?;
    Ok((parent, file))
}

pub(crate) fn win_error(code: u32) -> CoreError {
    let mut e = CoreError::new(
        "windows",
        if code == 1072 {
            "服务已标记为删除 (1072)，请关闭服务管理窗口，等待删除完成后重试。".to_string()
        } else {
            std::io::Error::from_raw_os_error(code as i32).to_string()
        },
    );
    e.win32_code = Some(code);
    e
}
pub(crate) fn io_error(e: std::io::Error) -> CoreError {
    match e.raw_os_error() {
        Some(code) => win_error(code as u32),
        None => CoreError::new("io", e.to_string()),
    }
}
pub(crate) fn last() -> CoreError {
    io_error(std::io::Error::last_os_error())
}
