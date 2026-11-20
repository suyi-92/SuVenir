use std::collections::HashSet;
use std::env;
use std::ffi::{c_void, OsString};
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use std::ptr::{null, null_mut};

const NOTEPAD_PLUS_PLUS: &str = "notepad++.exe";
const HKEY_CURRENT_USER: *mut c_void = 0x80000001_u32 as i32 as isize as *mut c_void;
const HKEY_LOCAL_MACHINE: *mut c_void = 0x80000002_u32 as i32 as isize as *mut c_void;
const RRF_RT_REG_SZ: u32 = 0x00000002;
const RRF_RT_REG_EXPAND_SZ: u32 = 0x00000004;
const RRF_SUBKEY_WOW6464KEY: u32 = 0x00010000;
const RRF_SUBKEY_WOW6432KEY: u32 = 0x00020000;

#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(
        key: *mut c_void,
        subkey: *const u16,
        value: *const u16,
        flags: u32,
        value_type: *mut u32,
        data: *mut c_void,
        size: *mut u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetSystemDirectoryW(buffer: *mut u16, size: u32) -> u32;
}

fn registry_path(key: *mut c_void, subkey: &str, view: u32) -> Option<PathBuf> {
    const QUOTE: u16 = b'"' as u16;
    let subkey: Vec<u16> = subkey.encode_utf16().chain(Some(0)).collect();
    let mut buffer = [0u16; 32768];
    let mut bytes = (buffer.len() * size_of::<u16>()) as u32;
    let status = unsafe {
        RegGetValueW(
            key,
            subkey.as_ptr(),
            null(),
            view | RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if status != 0 {
        return None;
    }
    let value = buffer.split(|&unit| unit == 0).next()?;
    let value = match value {
        [QUOTE, unquoted @ .., QUOTE] => unquoted,
        _ => value,
    };
    Some(OsString::from_wide(value).into())
}

fn registered_notepad_plus_plus() -> impl Iterator<Item = PathBuf> {
    let app_paths = r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\notepad++.exe";
    let installer = r"SOFTWARE\Notepad++";
    [(app_paths, false), (installer, true)]
        .into_iter()
        .flat_map(move |(subkey, is_install_directory)| {
            [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE]
                .into_iter()
                .flat_map(move |root| {
                    [RRF_SUBKEY_WOW6464KEY, RRF_SUBKEY_WOW6432KEY]
                        .into_iter()
                        .filter_map(move |view| registry_path(root, subkey, view))
                })
                .map(move |path| {
                    if is_install_directory {
                        path.join(NOTEPAD_PLUS_PLUS)
                    } else {
                        path
                    }
                })
        })
}

fn windows_notepad() -> Result<PathBuf, String> {
    let mut buffer = [0u16; 32768];
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if length == 0 || length >= buffer.len() {
        return Err("无法确定 Windows 系统目录。".into());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..length])).join("notepad.exe"))
}

fn editor_path(source: &str) -> PathBuf {
    let path = Path::new(source);
    match path.components().next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::VerbatimDisk(_) => source[4..].into(),
            Prefix::VerbatimUNC(..) => format!(r"\\{}", &source[8..]).into(),
            _ => path.to_owned(),
        },
        _ => path.to_owned(),
    }
}

fn open_with_editors(
    source: &Path,
    candidates: impl IntoIterator<Item = PathBuf>,
    fallback: impl FnOnce() -> Result<PathBuf, String>,
    mut spawn: impl FnMut(Command) -> io::Result<()>,
) -> Result<(), String> {
    for candidate in candidates {
        let mut command = Command::new(candidate);
        command.arg(source);
        if spawn(command).is_ok() {
            return Ok(());
        }
    }

    let mut command = Command::new(fallback()?);
    command.arg(source);
    spawn(command).map_err(|error| format!("无法启动 Windows 记事本：{error}"))
}

pub(super) fn open(source: &str) -> Result<(), String> {
    let installed = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|root| {
            PathBuf::from(root)
                .join("Notepad++")
                .join(NOTEPAD_PLUS_PLUS)
        });
    let search = env::var_os("PATH").unwrap_or_default();
    let path = env::split_paths(&search).map(|directory| directory.join(NOTEPAD_PLUS_PLUS));
    let mut checked = HashSet::new();
    let candidates = registered_notepad_plus_plus()
        .chain(installed)
        .chain(path)
        .filter(|path| {
            path.is_absolute()
                && path
                    .file_name()
                    .is_some_and(|name| name.eq_ignore_ascii_case(NOTEPAD_PLUS_PLUS))
                && checked.insert(path.clone())
                && path.is_file()
        });
    open_with_editors(
        &editor_path(source),
        candidates,
        windows_notepad,
        |mut command| command.spawn().map(|_| ()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_notepad_plus_plus_with_one_config_path_argument() {
        let source = editor_path(r"\\?\D:\SSH 文件\test & test\config");
        let preferred = PathBuf::from(r"C:\Program Files\Notepad++\notepad++.exe");
        open_with_editors(
            &source,
            [preferred.clone()],
            || panic!("Notepad fallback should not be resolved"),
            |command| {
                assert_eq!(command.get_program(), preferred.as_os_str());
                assert_eq!(
                    command.get_args().collect::<Vec<_>>(),
                    [r"D:\SSH 文件\test & test\config"]
                );
                Ok(())
            },
        )
        .unwrap();
    }

    #[test]
    fn falls_back_when_notepad_plus_plus_is_missing_or_fails_to_start() {
        let source = editor_path(r"\\?\UNC\server\SSH 文件\config");
        let preferred = PathBuf::from(r"C:\Program Files\Notepad++\notepad++.exe");
        let fallback = PathBuf::from(r"C:\Windows\System32\notepad.exe");
        for candidates in [vec![], vec![preferred.clone()]] {
            let mut attempts = Vec::new();
            let mut expected = candidates.clone();
            expected.push(fallback.clone());
            open_with_editors(
                &source,
                candidates,
                || Ok(fallback.clone()),
                |command| {
                    let program = command.get_program();
                    attempts.push(PathBuf::from(program));
                    assert_eq!(
                        command.get_args().collect::<Vec<_>>(),
                        [r"\\server\SSH 文件\config"]
                    );
                    if program == preferred.as_os_str() {
                        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
                    }
                    Ok(())
                },
            )
            .unwrap();
            assert_eq!(attempts, expected);
        }
    }
}
