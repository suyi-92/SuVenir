use super::{acl, io_error, last, paths};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::windows::{fs::OpenOptionsExt, io::FromRawHandle},
    path::{Path, PathBuf},
    ptr::null,
};
use suwifi_core::{error::CoreError, setup::Result};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::*,
};

#[derive(Clone)]
pub(super) struct Directory {
    pub root: PathBuf,
    pub machine: bool,
}

impl Directory {
    pub(super) fn open(&self, path: &Path, directory: bool, access: u32) -> Result<Option<File>> {
        let mut opts = OpenOptions::new();
        opts.access_mode(
            access | FILE_READ_ATTRIBUTES | if self.machine { READ_CONTROL } else { 0 },
        )
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        if directory {
            opts.share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
        }
        match opts.open(path) {
            Ok(file) => {
                acl::check(&file, path, directory, self.machine)?;
                Ok(Some(file))
            }
            Err(e) if matches!(e.raw_os_error(), Some(2 | 3)) => Ok(None),
            Err(e) => Err(io_error(e)),
        }
    }

    pub fn root_handle(&self, create: bool) -> Result<Option<File>> {
        let dir = self.open(&self.root, true, 0)?;
        if dir.is_some() || !create {
            return Ok(dir);
        }
        let sd = self
            .machine
            .then(|| acl::Descriptor::machine(true))
            .transpose()?;
        let attr = sd.as_ref().map(acl::Descriptor::attributes);
        let name = paths::wide(&self.root);
        if unsafe { CreateDirectoryW(name.as_ptr(), attr.as_ref().map_or(null(), |s| s)) } == 0 {
            let err = last();
            if err.win32_code != Some(183) {
                return Err(err);
            }
        }
        self.open(&self.root, true, 0)?
            .map(Some)
            .ok_or_else(missing)
    }

    pub fn check(&self, names: &[&str], protect: bool) -> Result<()> {
        let Some(_dir) = self.root_handle(protect)? else {
            return Ok(());
        };
        for name in names {
            self.open(&self.root.join(name), false, 0)?;
        }
        if protect {
            let dir = self
                .open(&self.root, true, WRITE_DAC)?
                .ok_or_else(missing)?;
            acl::harden(&dir, true)?;
            for name in names {
                if let Some(file) = self.open(&self.root.join(name), false, WRITE_DAC)? {
                    acl::harden(&file, false)?;
                }
            }
        }
        Ok(())
    }

    pub fn read(&self, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
        let Some(_dir) = self.root_handle(false)? else {
            return Ok(None);
        };
        let Some(file) = self.open(&self.root.join(name), false, FILE_GENERIC_READ)? else {
            return Ok(None);
        };
        if file.metadata().map_err(io_error)?.len() > limit {
            return Err(CoreError::new("size", "文件超过长度限制。"));
        }
        let mut buf = Vec::new();
        file.take(limit.saturating_add(1))
            .read_to_end(&mut buf)
            .map_err(io_error)?;
        if buf.len() as u64 > limit {
            return Err(CoreError::new("size", "文件超过长度限制。"));
        }
        Ok(Some(buf))
    }

    fn create(&self, path: &Path, data: &[u8]) -> Result<()> {
        let sd = self
            .machine
            .then(|| acl::Descriptor::machine(false))
            .transpose()?;
        let attr = sd.as_ref().map(acl::Descriptor::attributes);
        let name = paths::wide(path);
        let raw = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                attr.as_ref().map_or(null(), |s| s),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            )
        };
        if raw == INVALID_HANDLE_VALUE {
            return Err(last());
        }
        let mut file = unsafe { File::from_raw_handle(raw) };
        let result = acl::check(&file, path, false, self.machine).and_then(|_| {
            file.write_all(data)
                .and_then(|_| file.sync_all())
                .map_err(io_error)
        });
        if result.is_err() {
            drop(file);
            let _ = fs::remove_file(path);
        }
        result
    }

    pub fn backup(&self, name: &str, data: &[u8]) -> Result<String> {
        let _dir = self.root_handle(false)?.ok_or_else(missing)?;
        let path = self.root.join(name);
        self.create(&path, data)?;
        let saved = self.read(name, data.len() as u64).map_err(|mut err| {
            err.message = format!("无法回读备份 {}，{err}", path.display());
            err
        })?;
        if saved.as_deref() != Some(data) {
            return Err(CoreError::new("backup", format!("备份校验失败 {name}")));
        }
        Ok(path.display().to_string())
    }

    pub fn replace(&self, name: &str, data: &[u8]) -> Result<()> {
        let _dir = self.root_handle(!self.machine)?.ok_or_else(missing)?;
        let dst = self.root.join(name);
        self.open(&dst, false, 0)?;
        let tmp = self.root.join(format!("{}.tmp", Uuid::new_v4().simple()));
        self.create(&tmp, data)?;
        let result = rename(&tmp, &dst);
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }

    pub fn delete(&self, name: &str) -> Result<()> {
        let Some(_dir) = self.root_handle(false)? else {
            return Ok(());
        };
        let path = self.root.join(name);
        if let Some(_check) = self.open(&path, false, 0)? {
            fs::remove_file(path).map_err(io_error)?;
        }
        Ok(())
    }

    pub fn append(&self, line: &str) -> Result<()> {
        use suwifi_core::storage::logs::{should_rotate, MAX_LOG};
        let _dir = self.root_handle(false)?.ok_or_else(missing)?;
        let path = self.root.join("events.log");
        let previous = self.root.join("events.log.1");
        let size = |path: &Path| -> Result<usize> {
            Ok(match self.open(path, false, 0)? {
                Some(f) => f.metadata().map_err(io_error)?.len() as usize,
                None => 0,
            })
        };
        let current = size(&path)?;
        let old = size(&previous)?;
        let trim = |path: &Path, name: &str| -> Result<()> {
            let mut bytes = Vec::new();
            self.open(path, false, FILE_GENERIC_READ)?
                .ok_or_else(missing)?
                .take(MAX_LOG as u64)
                .read_to_end(&mut bytes)
                .map_err(io_error)?;
            let valid = std::str::from_utf8(&bytes)
                .unwrap_or_else(|e| std::str::from_utf8(&bytes[..e.valid_up_to()]).unwrap());
            self.replace(
                name,
                &bytes[..valid.rfind('\n').map_or(valid.len(), |i| i + 1)],
            )
        };
        if should_rotate(current, line.len()) {
            if current > MAX_LOG {
                trim(&path, "events.log")?;
            }
            rename(&path, &previous)?;
        } else if old > MAX_LOG {
            trim(&previous, "events.log.1")?;
        }
        if let Some(mut file) = self.open(&path, false, FILE_APPEND_DATA)? {
            file.write_all(line.as_bytes()).map_err(io_error)
        } else {
            self.create(&path, line.as_bytes())
        }
    }
}
fn missing() -> CoreError {
    CoreError::new("missing", "目标文件或目录不存在。")
}
fn rename(src: &Path, dst: &Path) -> Result<()> {
    let (src, dst) = (paths::wide(src), paths::wide(dst));
    if unsafe {
        MoveFileExW(
            src.as_ptr(),
            dst.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        return Err(last());
    }
    Ok(())
}
