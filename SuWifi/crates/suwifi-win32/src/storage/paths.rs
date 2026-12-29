use std::{
    ffi::OsString,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Path, PathBuf},
    ptr::null_mut,
};
use suwifi_core::{error::CoreError, setup::Result};
use windows_sys::{
    core::GUID,
    Win32::{System::Com::CoTaskMemFree, UI::Shell::*},
};

fn known(id: &GUID) -> Result<PathBuf> {
    let mut ptr = null_mut();
    unsafe {
        let hr = SHGetKnownFolderPath(id, 0, null_mut(), &mut ptr);
        if hr < 0 {
            CoTaskMemFree(ptr.cast());
            return Err(CoreError::new(
                "knownFolder",
                format!("无法获取系统目录 (0x{hr:08x})"),
            ));
        }
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        let path = OsString::from_wide(std::slice::from_raw_parts(ptr, len));
        CoTaskMemFree(ptr.cast());
        Ok(PathBuf::from(path).join("SuWifi"))
    }
}
pub fn machine() -> Result<PathBuf> {
    known(if cfg!(target_pointer_width = "64") {
        &FOLDERID_ProgramFiles
    } else {
        &FOLDERID_ProgramFilesX64
    })
}
pub fn local() -> Result<PathBuf> {
    known(&FOLDERID_LocalAppData)
}
pub(crate) fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}
pub(crate) fn same(a: &Path, b: &Path) -> bool {
    fn normal(p: &Path) -> String {
        p.to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_lowercase()
    }
    normal(a) == normal(b)
}
