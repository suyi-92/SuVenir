//! Local directory grants for recursive transfers. Only the picker opens an
//! ambient root. Every descendant, temporary file and publication stays relative
//! to pinned directory handles; labels are never used for filesystem access.
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, Metadata, OpenOptions};
use std::{
    collections::HashMap,
    fs::File,
    io,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

fn denied(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, message)
}
pub fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Stamp {
    id: (u64, u64),
    size: u64,
    modified: Option<SystemTime>,
}
impl Stamp {
    pub fn of(meta: &Metadata) -> Self {
        Self {
            id: (MetadataExt::dev(meta), MetadataExt::ino(meta)),
            size: meta.len(),
            modified: meta.modified().ok().map(|t| t.into_std()),
        }
    }
    pub fn size(&self) -> u64 {
        self.size
    }
    pub fn identity(&self) -> (u64, u64) {
        self.id
    }
    pub fn matches(&self, meta: &Metadata) -> bool {
        !linked(meta) && self == &Self::of(meta)
    }
}
pub struct Grant {
    root: Dir,
    pub label: PathBuf,
    identities: Mutex<HashMap<String, (u64, u64)>>,
    _ancestors: Vec<Dir>,
}
pub struct Parent {
    pub dir: Dir,
    _ancestors: Vec<Dir>,
}
impl Grant {
    pub fn identity(&self) -> io::Result<(u64, u64)> {
        let meta = self.root.dir_metadata()?;
        Ok((MetadataExt::dev(&meta), MetadataExt::ino(&meta)))
    }
    pub fn verify_directory(&self, relative: &str, expected: Option<(u64, u64)>) -> io::Result<()> {
        let parent = self.directory(relative)?;
        let meta = parent.dir.dir_metadata()?;
        let id = (MetadataExt::dev(&meta), MetadataExt::ino(&meta));
        if expected.is_some_and(|value| value != id) {
            return Err(denied("目录父链身份已改变，请核实原目录"));
        }
        self.identities
            .lock()
            .map_err(|_| denied("目录授权失效"))?
            .insert(relative.into(), id);
        Ok(())
    }
    pub fn open(path: PathBuf) -> io::Result<Self> {
        #[cfg(windows)]
        let (root, label) = {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
            let file = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(0x02000000 | 0x00200000)
                .share_mode(3)
                .open(&path)?;
            let meta = file.metadata()?;
            if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                return Err(denied("所选根必须是真实目录，拒绝链接或重解析点"));
            }
            let final_path = final_path(&file)?;
            if final_path.len() < 7
                || final_path[..4] != [92, 92, 63, 92]
                || final_path[5] != 58
                || final_path[6] != 92
            {
                return Err(denied(
                    "目录传输暂不支持 UNC 或网络目录，请选择本地磁盘真实目录",
                ));
            }
            let drive = [final_path[4], 58, 92, 0];
            if !matches!(unsafe { GetDriveTypeW(drive.as_ptr()) }, 2 | 3 | 6) {
                return Err(denied(
                    "目录传输暂不支持网络映射磁盘，请选择本地磁盘真实目录",
                ));
            }
            use std::os::windows::ffi::OsStringExt;
            (
                Dir::from_std_file(file),
                PathBuf::from(std::ffi::OsString::from_wide(&final_path)),
            )
        };
        #[cfg(not(windows))]
        let (root, label) = {
            let parent = Dir::open_ambient_dir(
                path.parent().ok_or_else(|| denied("目录根不可用"))?,
                cap_std::ambient_authority(),
            )?;
            (
                parent
                    .open_dir_nofollow(path.file_name().ok_or_else(|| denied("目录名称不可用"))?)?,
                path.clone(),
            )
        };
        let meta = root.dir_metadata()?;
        let mut identities = HashMap::new();
        identities.insert(
            String::new(),
            (MetadataExt::dev(&meta), MetadataExt::ino(&meta)),
        );
        Ok(Self {
            root,
            label,
            identities: Mutex::new(identities),
            _ancestors: Vec::new(),
        })
    }
    pub fn subdirectory(&self, relative: &str) -> io::Result<Self> {
        let Parent {
            dir: root,
            _ancestors: chain,
        } = self.directory(relative)?;
        let mut ancestors = self
            ._ancestors
            .iter()
            .map(Dir::try_clone)
            .collect::<io::Result<Vec<_>>>()?;
        ancestors.extend(chain);
        let meta = root.dir_metadata()?;
        let identities = HashMap::from([(
            String::new(),
            (MetadataExt::dev(&meta), MetadataExt::ino(&meta)),
        )]);
        #[cfg(windows)]
        let label = {
            use std::os::windows::ffi::OsStringExt;
            PathBuf::from(std::ffi::OsString::from_wide(&final_path(
                &root.try_clone()?.into_std_file(),
            )?))
        };
        #[cfg(not(windows))]
        let label = self.label.join(relative);
        Ok(Self {
            root,
            label,
            identities: Mutex::new(identities),
            _ancestors: ancestors,
        })
    }
    pub fn components(relative: &str) -> io::Result<Vec<&str>> {
        if relative.is_empty() {
            return Ok(Vec::new());
        }
        relative
            .split('/')
            .map(|part| {
                super::sftp_files::windows_name(part).map_err(|e| denied(&e))?;
                Ok(part)
            })
            .collect()
    }
    pub fn directory(&self, relative: &str) -> io::Result<Parent> {
        let mut dir = self.root.try_clone()?;
        let mut ancestors = Vec::new();
        let mut prefix = String::new();
        for part in Self::components(relative)? {
            let before = dir.symlink_metadata(part)?;
            if linked(&before) || !before.is_dir() {
                return Err(denied("目录父链包含链接、重解析点或非目录"));
            }
            let next = dir.open_dir_nofollow(part)?;
            let meta = next.dir_metadata()?;
            if linked(&meta) || !meta.is_dir() {
                return Err(denied("目录父链包含链接或重解析点"));
            }
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            let id = (MetadataExt::dev(&meta), MetadataExt::ino(&meta));
            let mut ids = self.identities.lock().map_err(|_| denied("目录授权失效"))?;
            if ids.get(&prefix).is_some_and(|old| *old != id) {
                return Err(denied("目录父链身份已改变，请重新选择目录"));
            }
            ids.insert(prefix.clone(), id);
            ancestors.push(dir);
            dir = next;
        }
        Ok(Parent {
            dir,
            _ancestors: ancestors,
        })
    }
    pub fn parent(&self, relative: &str) -> io::Result<(Parent, String)> {
        Self::components(relative)?;
        let (parent, name) = relative.rsplit_once('/').unwrap_or(("", relative));
        if name.is_empty() {
            return Err(denied("必须选择具体文件"));
        }
        Ok((self.directory(parent)?, name.into()))
    }
    pub fn metadata(&self, relative: &str) -> io::Result<Metadata> {
        if relative.is_empty() {
            return self.root.dir_metadata();
        }
        let (parent, name) = self.parent(relative)?;
        parent.dir.symlink_metadata(name)
    }
    pub fn create_directory(&self, relative: &str) -> io::Result<()> {
        self.create_directory_recorded(relative, |_| Ok(()))
    }
    pub fn create_directory_recorded(
        &self,
        relative: &str,
        record: impl FnOnce(&str) -> io::Result<()>,
    ) -> io::Result<()> {
        self.create_directory_recorded_status(relative, record)
            .map_err(|(error, _)| error)
    }
    /// The boolean is evidence that this call did not create a directory.
    pub fn create_directory_recorded_status(
        &self,
        relative: &str,
        record: impl FnOnce(&str) -> io::Result<()>,
    ) -> Result<(), (io::Error, bool)> {
        let (parent, name) = self.parent(relative).map_err(|e| (e, true))?;
        match parent.dir.symlink_metadata(&name) {
            Ok(meta) if linked(&meta) => return Err((denied("目标父链包含链接或重解析点"), true)),
            Ok(meta) if !meta.is_dir() => {
                return Err((
                    io::Error::new(io::ErrorKind::AlreadyExists, "目录目标已被其他类型占用"),
                    true,
                ))
            }
            Ok(_) => {
                self.directory(relative).map_err(|e| (e, true))?;
                return Ok(());
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                record(&self.label.join(relative).display().to_string()).map_err(|e| (e, true))?;
                parent.dir.create_dir(&name).map_err(|e| (e, true))?;
            }
            Err(e) => return Err((e, true)),
        }
        self.directory(relative).map_err(|e| (e, false))?;
        Ok(())
    }
    pub fn file(&self, relative: &str, expected: &Stamp) -> io::Result<File> {
        let (parent, name) = self.parent(relative)?;
        let mut options = OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        #[cfg(windows)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        let file = parent.dir.open_with(name, &options)?;
        let meta = file.metadata()?;
        if !meta.is_file() || !expected.matches(&meta) {
            return Err(denied("本地源文件在扫描后已改变"));
        }
        Ok(file.into_std())
    }
    pub fn file_unchanged(&self, relative: &str, expected: &Stamp) -> io::Result<()> {
        let file = self.file(relative, expected)?;
        drop(file);
        Ok(())
    }
    #[cfg(test)]
    pub fn temporary(&self, relative: &str) -> io::Result<(File, Temporary)> {
        self.temporary_recorded(relative, |_| Ok(()))
    }
    pub fn temporary_recorded(
        &self,
        relative: &str,
        record: impl FnMut(&str) -> io::Result<()>,
    ) -> io::Result<(File, Temporary)> {
        self.temporary_recorded_mode(relative, false, record)
    }
    pub fn temporary_recorded_mode(
        &self,
        relative: &str,
        overwrite: bool,
        mut record: impl FnMut(&str) -> io::Result<()>,
    ) -> io::Result<(File, Temporary)> {
        let (parent, name) = self.parent(relative)?;
        match parent.dir.symlink_metadata(&name) {
            Ok(meta) if linked(&meta) => return Err(denied("目标包含链接或重解析点")),
            Ok(meta) if !overwrite || !meta.is_file() => {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "本地目标已存在，目录批次不会覆盖",
                ))
            }
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        for _ in 0..8 {
            let part = format!(".suterm-download-{}.part", super::sftp_files::unique());
            #[cfg(windows)]
            let candidate = {
                use std::os::windows::ffi::OsStringExt;
                let dir = parent.dir.try_clone()?.into_std_file();
                PathBuf::from(std::ffi::OsString::from_wide(&final_path(&dir)?)).join(&part)
            };
            #[cfg(not(windows))]
            let candidate = self.label.join(relative).parent().unwrap().join(&part);
            record(&candidate.display().to_string())?;
            let mut options = OpenOptions::new();
            options
                .read(true)
                .write(true)
                .create_new(true)
                .follow(FollowSymlinks::No);
            #[cfg(windows)]
            {
                use cap_std::fs::OpenOptionsExt;
                options.share_mode(3).access_mode(0xC0010000);
            }
            match parent.dir.open_with(&part, &options) {
                Ok(file) => {
                    let file = file.into_std();
                    let owned = file.try_clone()?;
                    return Ok((
                        file,
                        Temporary {
                            parent,
                            part: Some(part),
                            name,
                            label: self.label.join(Path::new(relative)).display().to_string(),
                            owned,
                        },
                    ));
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(denied("无法创建独占临时文件"))
    }
    /// Delete a single scanned leaf through its verified handle on Windows.
    /// Directories must already be empty. Saved display labels grant no access.
    pub fn remove_verified(&self, relative: &str, expected: &Stamp, directory: bool) -> io::Result<()> {
        let (parent, name) = self.parent(relative)?;
        let before = parent.dir.symlink_metadata(&name)?;
        if Stamp::of(&before) != *expected || before.is_dir() != directory {
            return Err(denied("清理目标在预览后已改变"));
        }
        #[cfg(windows)]
        {
            use cap_std::fs::OpenOptionsExt;
            let mut options = OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No).share_mode(3)
                .access_mode(0x80010000).custom_flags(0x02000000 | 0x00200000);
            let owned = parent.dir.open_with(&name, &options)?;
            let meta = owned.metadata()?;
            if Stamp::of(&meta) != *expected || linked(&meta) != linked(&before) {
                return Err(denied("清理目标身份已改变"));
            }
            delete_owned(&owned.into_std())
        }
        #[cfg(not(windows))]
        {
            if directory { parent.dir.remove_dir(name) } else { parent.dir.remove_file(name) }
        }
    }
}
pub struct Temporary {
    parent: Parent,
    part: Option<String>,
    name: String,
    label: String,
    owned: File,
}
/// The save picker authorizes this ordinary destination. Unlike a recursive
/// grant this supports the ordinary UNC/network-path scope. The resolved parent
/// is pinned, and the new file is published/removed through its owned handle.
pub struct OrdinaryTemporary {
    parent: Dir,
    owned: File,
    part: PathBuf,
    name: String,
    published: bool,
}
impl OrdinaryTemporary {
    pub fn create(
        destination: &Path,
        record: impl FnOnce(&str) -> io::Result<()>,
    ) -> io::Result<(File, Self)> {
        let path = destination
            .parent()
            .ok_or_else(|| denied("本地父目录不可用"))?;
        #[cfg(windows)]
        let parent = {
            use std::os::windows::fs::OpenOptionsExt;
            let file = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(3)
                .custom_flags(0x02000000)
                .open(path)?;
            if !file.metadata()?.is_dir() {
                return Err(denied("本地父目录不是目录"));
            }
            Dir::from_std_file(file)
        };
        #[cfg(not(windows))]
        let parent = Dir::open_ambient_dir(path, cap_std::ambient_authority())?;
        let name = destination
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| denied("本地文件名无效"))?
            .to_owned();
        let leaf = format!(".suterm-download-{}.part", super::sftp_files::unique());
        #[cfg(windows)]
        let part = {
            use std::os::windows::ffi::OsStringExt;
            PathBuf::from(std::ffi::OsString::from_wide(&final_path(
                &parent.try_clone()?.into_std_file(),
            )?))
            .join(&leaf)
        };
        #[cfg(not(windows))]
        let part = destination.parent().unwrap().join(&leaf);
        record(&part.display().to_string())?;
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No);
        #[cfg(windows)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.share_mode(1).access_mode(0xC0010000);
        }
        let file = parent.open_with(&leaf, &options)?.into_std();
        let owned = file.try_clone()?;
        Ok((
            file,
            Self {
                parent,
                owned,
                part,
                name,
                published: false,
            },
        ))
    }
    pub fn publish(&mut self, overwrite: bool) -> io::Result<()> {
        #[cfg(windows)]
        rename_owned_replace(&self.owned, &self.parent, &self.name, overwrite)?;
        #[cfg(not(windows))]
        {
            if overwrite {
                std::fs::rename(&self.part, self.part.parent().unwrap().join(&self.name))?;
            } else {
                self.parent
                    .hard_link(self.part.file_name().unwrap(), &self.parent, &self.name)?;
                self.parent.remove_file(self.part.file_name().unwrap())?;
            }
        }
        self.published = true;
        Ok(())
    }
    pub fn cleanup(&mut self) -> Option<String> {
        if self.published {
            return None;
        }
        #[cfg(windows)]
        let result = delete_owned(&self.owned);
        #[cfg(not(windows))]
        let result = self.parent.remove_file(self.part.file_name().unwrap());
        if result.is_ok() {
            self.published = true;
            None
        } else {
            Some(self.residual())
        }
    }
    pub fn residual(&self) -> String {
        self.part.display().to_string()
    }
}
impl Temporary {
    /// Release handles without deleting the object. Saved labels grant no access.
    pub fn keep(mut self) -> String {
        let residual = self.residual();
        self.part = None;
        residual
    }
    pub fn publish(&mut self) -> io::Result<()> {
        self.publish_mode(false)
    }
    pub fn publish_mode(&mut self, overwrite: bool) -> io::Result<()> {
        #[cfg(windows)]
        rename_owned_replace(&self.owned, &self.parent.dir, &self.name, overwrite)?;
        #[cfg(not(windows))]
        {
            if overwrite {
                self.parent.dir.rename(self.part.as_ref().unwrap(), &self.parent.dir, &self.name)?;
            } else {
                self.parent.dir.hard_link(self.part.as_ref().unwrap(), &self.parent.dir, &self.name)?;
                self.parent.dir.remove_file(self.part.as_ref().unwrap())?;
            }
        }
        self.part = None;
        Ok(())
    }
    pub fn cleanup(&mut self) -> Option<String> {
        self.part.as_ref()?;
        #[cfg(windows)]
        let result = delete_owned(&self.owned);
        #[cfg(not(windows))]
        let result = self.parent.dir.remove_file(self.part.as_ref().unwrap());
        match result {
            Ok(()) => {
                self.part = None;
                None
            }
            Err(_) => Some(self.residual()),
        }
    }
    pub fn residual(&self) -> String {
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStringExt;
            if let Ok(path) = final_path(&self.owned) {
                return PathBuf::from(std::ffi::OsString::from_wide(&path))
                    .display()
                    .to_string();
            }
        }
        Path::new(&self.label)
            .parent()
            .unwrap()
            .join(self.part.as_deref().unwrap_or("已发布"))
            .display()
            .to_string()
    }
}
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = self.cleanup();
    }
}

#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn SetFileInformationByHandle(
        file: *mut std::ffi::c_void,
        class: i32,
        information: *const std::ffi::c_void,
        size: u32,
    ) -> i32;
    fn GetFinalPathNameByHandleW(
        file: *mut std::ffi::c_void,
        path: *mut u16,
        size: u32,
        flags: u32,
    ) -> u32;
    fn GetDriveTypeW(root: *const u16) -> u32;
}
#[cfg(windows)]
fn final_path(file: &File) -> io::Result<Vec<u16>> {
    use std::os::windows::io::AsRawHandle;
    let length =
        unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), std::ptr::null_mut(), 0, 0) };
    if length == 0 || length > 32768 {
        return Err(io::Error::last_os_error());
    }
    let mut path = vec![0u16; length as usize + 1];
    let written = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            0,
        )
    };
    if written == 0 || written as usize >= path.len() {
        return Err(io::Error::last_os_error());
    }
    path.truncate(written as usize);
    Ok(path)
}
#[cfg(windows)]
fn rename_owned_replace(file: &File, parent: &Dir, name: &str, replace: bool) -> io::Result<()> {
    use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
    #[repr(C)]
    struct Rename {
        replace: u8,
        root: *mut std::ffi::c_void,
        length: u32,
        name: [u16; 1],
    }
    let directory = parent.try_clone()?.into_std_file();
    let mut path = final_path(&directory)?;
    if path.last() != Some(&92) {
        path.push(92);
    }
    path.extend(std::ffi::OsStr::new(name).encode_wide());
    let length_bytes = path.len() * 2;
    path.push(0); // Win32 path conversion also requires an explicit UTF-16 terminator.
    let offset = std::mem::offset_of!(Rename, name);
    let size = offset + path.len() * 2;
    let mut storage = vec![0u64; size.div_ceil(8)];
    let pointer = storage.as_mut_ptr().cast::<Rename>();
    // The aligned buffer owns FILE_RENAME_INFO and its variable UTF-16 tail.
    // Every ancestor remains pinned without FILE_SHARE_DELETE. The Win32 API
    // requires a full target path (RootDirectory is reserved); obtain it from
    // the held parent handle, never the UI label or an ambient source path.
    unsafe {
        (*pointer).replace = u8::from(replace);
        (*pointer).length = length_bytes as u32;
        std::ptr::copy_nonoverlapping(
            path.as_ptr(),
            storage.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>(),
            path.len(),
        );
        if SetFileInformationByHandle(file.as_raw_handle(), 3, pointer.cast(), size as u32) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}
#[cfg(windows)]
fn delete_owned(file: &File) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    let delete: u8 = 1;
    // FileDispositionInfo targets the retained file object, never a reused name.
    if unsafe {
        SetFileInformationByHandle(file.as_raw_handle(), 4, (&delete as *const u8).cast(), 1)
    } == 0
    {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    #[cfg(windows)]
    fn ordinary_temp_is_owned_across_verification_and_explicit_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("final.bin");
        std::fs::write(&target, b"ORIGINAL").unwrap();
        let mut label = String::new();
        let (mut writer, mut pending) = OrdinaryTemporary::create(&target, |path| {
            label = path.into();
            Ok(())
        })
        .unwrap();
        writer.write_all(b"VERIFIED").unwrap();
        writer.sync_all().unwrap();
        assert_eq!(std::fs::read(&label).unwrap(), b"VERIFIED");
        assert!(std::fs::OpenOptions::new()
            .write(true)
            .open(&label)
            .is_err());
        assert!(std::fs::rename(&label, dir.path().join("replaced.part")).is_err());
        assert!(std::fs::remove_file(&label).is_err());
        assert!(pending.publish(false).is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"ORIGINAL");
        pending.publish(true).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"VERIFIED");
        assert!(pending.cleanup().is_none());
        drop(writer);
        drop(pending);
        assert!(std::fs::OpenOptions::new().write(true).open(target).is_ok());
    }
    #[test]
    #[cfg(windows)]
    fn ordinary_temp_preserves_by_default_and_only_owned_cleanup_deletes() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("final.bin");
        let (mut writer, pending) = OrdinaryTemporary::create(&target, |_| Ok(())).unwrap();
        writer.write_all(b"partial").unwrap();
        let label = pending.residual();
        drop(writer);
        drop(pending);
        assert_eq!(std::fs::read(&label).unwrap(), b"partial");
        assert!(!target.exists());
        let (writer, mut pending) = OrdinaryTemporary::create(&target, |_| Ok(())).unwrap();
        let owned = pending.residual();
        assert!(pending.cleanup().is_none());
        drop(writer);
        drop(pending);
        assert!(!std::path::Path::new(&owned).exists());
        assert!(std::path::Path::new(&label).exists());
    }
    #[test]
    fn anchored_publication_never_clobbers_and_rejects_components() {
        let temp = tempfile::tempdir().unwrap();
        let grant = Grant::open(temp.path().into()).unwrap();
        for path in ["../escape", "a/../b", "/absolute", "a\\b", "C:drive", "NUL"] {
            assert!(Grant::components(path).is_err(), "{path}");
        }
        grant.create_directory("child").unwrap();
        let (mut writer, mut pending) = grant.temporary("child/file.bin").unwrap();
        writer.write_all(b"anchored").unwrap();
        writer.flush().unwrap();
        pending.publish().unwrap();
        drop(writer);
        assert!(pending.cleanup().is_none());
        drop(pending);
        assert_eq!(
            std::fs::read(temp.path().join("child/file.bin")).unwrap(),
            b"anchored"
        );
        assert!(grant.temporary("child/file.bin").is_err());
        for name in [
            "a",
            "ab",
            "abc",
            "abcd",
            "abcde",
            "mixed.txt",
            "as-file.bin",
            "中文 😀.txt",
        ] {
            let relative = format!("child/{name}");
            let (mut writer, mut pending) = grant.temporary(&relative).unwrap();
            writer.write_all(name.as_bytes()).unwrap();
            writer.flush().unwrap();
            pending.publish().unwrap();
            drop(writer);
            drop(pending);
            assert_eq!(
                std::fs::read(temp.path().join(&relative)).unwrap(),
                name.as_bytes(),
                "exact published name {name}"
            );
        }

        let (mut writer, mut raced) = grant.temporary("child/race.bin").unwrap();
        writer.write_all(b"NEW").unwrap();
        writer.flush().unwrap();
        std::fs::write(temp.path().join("child/race.bin"), b"EXISTING").unwrap();
        assert!(raced.publish().is_err());
        drop(writer);
        assert!(raced.cleanup().is_none());
        drop(raced);
        assert_eq!(
            std::fs::read(temp.path().join("child/race.bin")).unwrap(),
            b"EXISTING"
        );
        let (writer, mut pending) = grant.temporary("child/cancelled.bin").unwrap();
        let part = pending.part.clone().unwrap();
        drop(writer);
        assert!(pending.cleanup().is_none());
        drop(pending.owned.try_clone().unwrap());
        // On Windows deletion completes when the final owned handle closes.
        // Drop must not attempt a pathname deletion after cleanup has succeeded.
        assert!(pending.part.is_none());
        drop(pending);
        std::fs::write(temp.path().join("child").join(&part), b"replacement").unwrap();
        assert_eq!(
            std::fs::read(temp.path().join("child").join(part)).unwrap(),
            b"replacement"
        );
    }
    #[test]
    #[cfg(windows)]
    fn junction_roots_and_parents_are_rejected_and_open_parents_cannot_be_replaced() {
        let temp = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let link = temp.path().join("junction");
        assert!(std::process::Command::new("cmd.exe")
            .args(["/c", "mklink", "/J"])
            .arg(&link)
            .arg(outside.path())
            .output()
            .unwrap()
            .status
            .success());
        assert!(Grant::open(link).is_err());
        let grant = Grant::open(temp.path().into()).unwrap();
        assert!(grant.directory("junction").is_err());
        grant.create_directory("parent").unwrap();
        grant.create_directory("parent/child").unwrap();
        let (writer, pending) = grant.temporary("parent/child/item").unwrap();
        assert!(std::fs::rename(temp.path().join("parent"), temp.path().join("moved")).is_err());
        drop(writer);
        drop(pending);
        std::fs::rename(temp.path().join("parent"), temp.path().join("moved")).unwrap();
        std::fs::create_dir_all(temp.path().join("parent/child")).unwrap();
        assert!(grant.temporary("parent/child/item").is_err());
        assert!(std::fs::read_dir(outside.path()).unwrap().next().is_none());
    }
}
