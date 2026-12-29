use super::{check, handle};
use std::{os::windows::io::AsRawHandle, ptr::null_mut};
use suwifi_core::setup::Result;
use windows_sys::Win32::{Security::*, System::Threading::*};

pub fn is_system() -> Result<bool> {
    unsafe {
        let mut raw = null_mut();
        check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw))?;
        let token = handle(raw)?;
        let mut buf = [0u64; 16];
        let mut size = 0;
        check(GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            buf.as_mut_ptr().cast(),
            size_of_val(&buf) as _,
            &mut size,
        ))?;
        let user = &*buf.as_ptr().cast::<TOKEN_USER>();
        Ok(IsWellKnownSid(user.User.Sid, WinLocalSystemSid) != 0)
    }
}
pub fn is_admin() -> Result<bool> {
    let mut buf = [0u64; 10];
    let mut size = size_of_val(&buf) as u32;
    let mut member = 0;
    unsafe {
        check(CreateWellKnownSid(
            WinBuiltinAdministratorsSid,
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        ))?;
        check(CheckTokenMembership(
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut member,
        ))?;
    }
    Ok(member != 0)
}
