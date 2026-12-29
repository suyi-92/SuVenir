use super::{last, paths, win_error};
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{ffi::OsStringExt, io::AsRawHandle},
    path::Path,
    ptr::{null, null_mut},
};
use suwifi_core::{error::CoreError, setup::Result};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{Authorization::*, *},
    Storage::FileSystem::*,
};

pub(crate) struct Descriptor(PSECURITY_DESCRIPTOR);
impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}
impl Descriptor {
    pub(crate) fn new(sddl: &str) -> Result<Self> {
        let mut p = null_mut();
        let text: Vec<_> = sddl.encode_utf16().chain([0]).collect();
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                1,
                &mut p,
                null_mut(),
            )
        } == 0
        {
            return Err(last());
        }
        Ok(Self(p))
    }
    pub(crate) fn machine(directory: bool) -> Result<Self> {
        let flags = if directory { "OICI" } else { "" };
        Self::new(&format!(
            "D:P(A;{flags};FA;;;SY)(A;{flags};FA;;;BA)(A;{flags};0x1200a9;;;BU)"
        ))
    }
    pub(crate) fn attributes(&self) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as _,
            lpSecurityDescriptor: self.0,
            bInheritHandle: 0,
        }
    }
}

fn reject() -> CoreError {
    CoreError::new("unsafePath", "文件路径、类型或所有者不安全。")
}

pub(super) fn check(file: &File, path: &Path, directory: bool, machine: bool) -> Result<()> {
    let handle = file.as_raw_handle();
    unsafe {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        if GetFileInformationByHandle(handle, &mut info) == 0 {
            return Err(last());
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            || (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0) != directory
            || (!directory && info.nNumberOfLinks != 1)
        {
            return Err(reject());
        }
        let mut name = vec![0u16; 32768];
        let n = GetFinalPathNameByHandleW(handle, name.as_mut_ptr(), name.len() as _, 0) as usize;
        if n == 0 {
            return Err(last());
        }
        if n >= name.len() || !paths::same(path, Path::new(&OsString::from_wide(&name[..n]))) {
            return Err(reject());
        }
        if machine {
            let mut owner = null_mut();
            let mut sd = null_mut();
            let rc = GetSecurityInfo(
                handle,
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                &mut owner,
                null_mut(),
                null_mut(),
                null_mut(),
                &mut sd,
            );
            if rc != 0 {
                return Err(win_error(rc));
            }
            let _owner_buffer = Descriptor(sd);
            if owner.is_null()
                || (IsWellKnownSid(owner, WinBuiltinAdministratorsSid) == 0
                    && IsWellKnownSid(owner, WinLocalSystemSid) == 0)
            {
                return Err(reject());
            }
        }
    }
    Ok(())
}

pub(super) fn harden(file: &File, directory: bool) -> Result<()> {
    let sd = Descriptor::machine(directory)?;
    let mut dacl = null_mut();
    let (mut present, mut defaulted) = (0, 0);
    unsafe {
        if GetSecurityDescriptorDacl(sd.0, &mut present, &mut dacl, &mut defaulted) == 0 {
            return Err(last());
        }
        if present == 0 || dacl.is_null() {
            return Err(reject());
        }
        let rc = SetSecurityInfo(
            file.as_raw_handle(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            null_mut(),
            null_mut(),
            dacl,
            null(),
        );
        if rc != 0 {
            return Err(win_error(rc));
        }
    }
    Ok(())
}
