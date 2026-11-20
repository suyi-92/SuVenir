use super::super::SavedSshPassword;
use std::{ffi::c_void, ptr, slice};
use windows::{
    core::{w, HRESULT, PCWSTR, PWSTR},
    Win32::{
        Foundation::{CloseHandle, ERROR_NOT_FOUND, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0},
        Security::Credentials::{
            CredDeleteW, CredEnumerateW, CredFree, CredReadW, CredWriteW, CREDENTIALW,
            CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
        },
        System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
    },
};
use zeroize::{Zeroize, Zeroizing};

#[cfg(not(test))]
const PREFIX: &str = "SuTerm/SSH/password/v1/";
#[cfg(test)]
const PREFIX: &str = "SuTerm/SSH/test-password/v1/";
const MAX_ID_SIZE: usize = 2 * (1024 + 1024 + 3);

#[derive(PartialEq, Eq)]
pub(super) struct Endpoint {
    host: String,
    user: String,
    port: u16,
}

impl Endpoint {
    fn new(host: &str, user: &str, port: u16) -> Option<Self> {
        let valid = |part: &str| {
            !part.is_empty() && part.len() <= 1024 && !part.contains(['\0', '\t', '\r', '\n'])
        };
        (port != 0 && valid(host) && valid(user)).then(|| Self {
            host: host.to_ascii_lowercase(),
            user: user.into(),
            port,
        })
    }

    fn id(&self) -> String {
        // Credential Manager target names compare case-insensitively. Hex
        // keeps differently cased SSH account names in separate entries.
        self.port
            .to_be_bytes()
            .into_iter()
            .chain(self.host.bytes())
            .chain([0])
            .chain(self.user.bytes())
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn from_id(id: &str) -> Option<Self> {
        if id.len() > MAX_ID_SIZE || id.len() % 2 != 0 || !id.is_ascii() {
            return None;
        }
        let bytes: Vec<_> = (0..id.len())
            .step_by(2)
            .map(|offset| u8::from_str_radix(&id[offset..offset + 2], 16).ok())
            .collect::<Option<_>>()?;
        let port = u16::from_be_bytes(bytes.get(..2)?.try_into().ok()?);
        let (host, user) = std::str::from_utf8(bytes.get(2..)?)
            .ok()?
            .split_once('\0')?;
        let endpoint = Self::new(host, user, port)?;
        (endpoint.id() == id).then_some(endpoint)
    }

    fn target(&self) -> Vec<u16> {
        wide(&format!("{PREFIX}{}", self.id()))
    }
}

pub(super) struct VerifiedEndpoint {
    endpoint: Endpoint,
    host_key: String,
}

impl VerifiedEndpoint {
    pub(super) fn from_broker(port: u32, report: &str) -> Option<Self> {
        let (host, rest) = report.split_once('\t')?;
        let (user, host_key) = rest.split_once('\t')?;
        let endpoint = Endpoint::new(host, user, u16::try_from(port).ok()?)?;
        let hash = host_key.strip_prefix("SHA256:")?;
        if hash.len() != 43
            || !hash
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
        {
            return None;
        }
        Some(Self {
            endpoint,
            host_key: host_key.into(),
        })
    }

    pub(super) fn stored_password(&self) -> Result<Option<StoredPassword>, String> {
        let _lock = VaultLock::acquire()?;
        Ok(read(&self.endpoint)?.and_then(|blob| {
            let (host_key, revision, password) = parse_blob(&blob)?;
            (host_key == self.host_key).then(|| StoredPassword {
                revision: revision.into(),
                password: Zeroizing::new(password.into()),
            })
        }))
    }

    pub(super) fn revision(&self) -> Result<Option<String>, String> {
        let _lock = VaultLock::acquire()?;
        current_revision(&self.endpoint)
    }

    pub(super) fn save(&self, expected: Option<&str>, password: &str) -> Result<(), String> {
        let _lock = VaultLock::acquire()?;
        if current_revision(&self.endpoint)?.as_deref() != expected {
            return Ok(());
        }
        let revision =
            crate::tool_jobs::process::capability().map_err(|error| error.to_string())?;
        let mut blob = Zeroizing::new(format!("{}\n{revision}\n{password}", self.host_key));
        let mut target = self.endpoint.target();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            // CredWriteW reads the bytes synchronously and does not take ownership.
            CredentialBlob: unsafe { blob.as_mut_vec().as_mut_ptr() },
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0) }.map_err(vault_error)
    }

    pub(super) fn discard_rejected(&self, expected: &str) -> Result<(), String> {
        let _lock = VaultLock::acquire()?;
        if current_revision(&self.endpoint)?.as_deref() == Some(expected) {
            delete(&self.endpoint)?;
        }
        Ok(())
    }
}

pub(super) struct StoredPassword {
    pub(super) revision: String,
    pub(super) password: Zeroizing<String>,
}

pub(super) fn list() -> Result<Vec<SavedSshPassword>, String> {
    let _lock = VaultLock::acquire()?;
    let filter = wide(&format!("{PREFIX}*"));
    let mut entries = ptr::null_mut();
    let mut count = 0;
    match unsafe { CredEnumerateW(PCWSTR(filter.as_ptr()), None, &mut count, &mut entries) } {
        Ok(()) => (),
        Err(error) if missing(&error) => return Ok(Vec::new()),
        Err(error) => return Err(vault_error(error)),
    }
    let _buffer = CredentialBuffer(entries.cast());
    let mut result = Vec::new();
    if !entries.is_null() && count != 0 {
        for &entry in unsafe { slice::from_raw_parts(entries, count as usize) } {
            let Some(credential) = (unsafe { entry.as_mut() }) else {
                continue;
            };
            let Ok(target) = (unsafe { credential.TargetName.to_string() }) else {
                continue;
            };
            let Some(id) = target.strip_prefix(PREFIX) else {
                continue;
            };
            if credential.Type != CRED_TYPE_GENERIC {
                continue;
            }
            if let Some(blob) = unsafe { blob_bytes(credential) } {
                blob.zeroize();
            }
            if let Some(endpoint) = Endpoint::from_id(id) {
                result.push(SavedSshPassword {
                    id: id.into(),
                    host: endpoint.host,
                    user: endpoint.user,
                    port: endpoint.port,
                });
            }
        }
    }
    result.sort_by(|left, right| {
        (&left.host, left.port, &left.user).cmp(&(&right.host, right.port, &right.user))
    });
    Ok(result)
}

pub(super) fn forget(id: &str) -> Result<(), String> {
    let endpoint = Endpoint::from_id(id).ok_or("SSH 密码记录标识无效")?;
    let _lock = VaultLock::acquire()?;
    delete(&endpoint)
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain([0]).collect()
}

fn parse_blob(blob: &str) -> Option<(&str, &str, &str)> {
    let (key, rest) = blob.split_once('\n')?;
    let (revision, password) = rest.split_once('\n')?;
    (revision.len() == 64
        && revision.bytes().all(|byte| byte.is_ascii_hexdigit())
        && password.len() <= 1023
        && !password.contains(['\0', '\r', '\n']))
    .then_some((key, revision, password))
}

fn current_revision(endpoint: &Endpoint) -> Result<Option<String>, String> {
    Ok(read(endpoint)?
        .and_then(|blob| parse_blob(&blob).map(|(_, revision, _)| revision.to_owned())))
}

fn read(endpoint: &Endpoint) -> Result<Option<Zeroizing<String>>, String> {
    let mut entry = ptr::null_mut();
    match unsafe {
        CredReadW(
            PCWSTR(endpoint.target().as_ptr()),
            CRED_TYPE_GENERIC,
            None,
            &mut entry,
        )
    } {
        Ok(()) => (),
        Err(error) if missing(&error) => return Ok(None),
        Err(error) => return Err(vault_error(error)),
    }
    let _buffer = CredentialBuffer(entry.cast());
    let value = unsafe { entry.as_mut().and_then(|credential| blob_bytes(credential)) };
    Ok(value.and_then(|bytes| {
        let value = std::str::from_utf8(bytes)
            .ok()
            .map(|text| Zeroizing::new(text.to_owned()));
        bytes.zeroize();
        value
    }))
}

// CredReadW and CredEnumerateW return owned, writable allocations. The caller
// keeps that allocation alive and borrows the blob only once before CredFree.
unsafe fn blob_bytes(credential: &mut CREDENTIALW) -> Option<&mut [u8]> {
    let length = credential.CredentialBlobSize;
    if credential.CredentialBlob.is_null() || length == 0 || length > CRED_MAX_CREDENTIAL_BLOB_SIZE
    {
        return None;
    }
    Some(slice::from_raw_parts_mut(
        credential.CredentialBlob,
        length as usize,
    ))
}

fn delete(endpoint: &Endpoint) -> Result<(), String> {
    match unsafe { CredDeleteW(PCWSTR(endpoint.target().as_ptr()), CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(error) if missing(&error) => Ok(()),
        Err(error) => Err(vault_error(error)),
    }
}

fn missing(error: &windows::core::Error) -> bool {
    error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0)
}

fn vault_error(error: windows::core::Error) -> String {
    format!("无法访问 Windows 凭据管理器：{}", error.code())
}

struct CredentialBuffer(*mut c_void);

impl Drop for CredentialBuffer {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CredFree(self.0) };
        }
    }
}

// Serialize conditional writes/deletes in the current Windows desktop session
// so a concurrent retry cannot replace or remove a newer credential.
struct VaultLock(HANDLE);

impl VaultLock {
    fn acquire() -> Result<Self, String> {
        let handle =
            unsafe { CreateMutexW(None, false, w!(r"Local\SuTerm.SshPasswordCredential.v1")) }
                .map_err(vault_error)?;
        let result = unsafe { WaitForSingleObject(handle, 1000) };
        if matches!(result, WAIT_OBJECT_0 | WAIT_ABANDONED) {
            return Ok(Self(handle));
        }
        unsafe {
            let _ = CloseHandle(handle);
        }
        Err("Windows 凭据管理器暂时忙碌".into())
    }
}

impl Drop for VaultLock {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_password_endpoint_and_vault_revisions_are_scoped() {
        let unique = crate::tool_jobs::process::capability().unwrap();
        let host = format!("{unique}.invalid");
        let report = format!("{host}\tSynthetic\tSHA256:{}", "x".repeat(43));
        let endpoint = VerifiedEndpoint::from_broker(2222, &report).unwrap();
        let id = endpoint.endpoint.id();
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = forget(&self.0);
            }
        }
        let _cleanup = Cleanup(id.clone());
        assert_ne!(id, Endpoint::new(&host, "synthetic", 2222).unwrap().id());
        assert_ne!(id, Endpoint::new(&host, "Synthetic", 22).unwrap().id());
        assert!(forget("unrelated.example").is_err());
        assert!(endpoint.stored_password().unwrap().is_none());
        endpoint.save(None, "synthetic-口令").unwrap();
        let first = endpoint.stored_password().unwrap().unwrap();
        assert_eq!(first.password.as_str(), "synthetic-口令");
        let entry = list()
            .unwrap()
            .into_iter()
            .find(|entry| entry.id == id)
            .unwrap();
        assert_eq!(
            (entry.host, entry.user.as_str(), entry.port),
            (host.clone(), "Synthetic", 2222)
        );
        let changed_key =
            VerifiedEndpoint::from_broker(2222, &report.replace(&"x".repeat(43), &"y".repeat(43)))
                .unwrap();
        assert!(changed_key.stored_password().unwrap().is_none());
        endpoint
            .save(Some(&first.revision), "new-synthetic")
            .unwrap();
        endpoint.discard_rejected(&first.revision).unwrap();
        let current = endpoint.stored_password().unwrap().unwrap();
        assert_eq!(current.password.as_str(), "new-synthetic");
        forget(&id).unwrap();
        endpoint
            .save(Some(&current.revision), "late-after-forget")
            .unwrap();
        assert!(endpoint.stored_password().unwrap().is_none());
        assert!(list().unwrap().iter().all(|entry| entry.id != id));
    }
}
