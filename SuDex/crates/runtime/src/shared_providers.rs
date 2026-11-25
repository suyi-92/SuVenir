use crate::credentials::{default_provider_templates, validate_endpoint};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sudex_protocol::{ModelCapabilities, ModelOption, ProviderProfile, WireProtocol};

pub const SHARED_PROVIDERS_VERSION: u32 = 1;
static TEMP_FILE_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
mod lock {
    use windows::{
        core::w,
        Win32::{
            Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0},
            System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
        },
    };

    pub(super) struct SharedConfigLock(HANDLE);

    impl SharedConfigLock {
        pub(super) fn acquire() -> Result<Self, String> {
            let handle =
                unsafe { CreateMutexW(None, false, w!(r"Local\SuDex.SharedProviders.v1")) }
                    .map_err(|e| format!("无法获取共享服务商配置互斥锁：{}", e.code()))?;
            let wait = unsafe { WaitForSingleObject(handle, 3000) };
            if matches!(wait, WAIT_OBJECT_0 | WAIT_ABANDONED) {
                return Ok(Self(handle));
            }
            unsafe {
                let _ = CloseHandle(handle);
            }
            Err("共享服务商配置文件正被其他进程占用，请稍后重试".into())
        }
    }

    impl Drop for SharedConfigLock {
        fn drop(&mut self) {
            unsafe {
                let _ = ReleaseMutex(self.0);
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(not(windows))]
mod lock {
    pub(super) struct SharedConfigLock;

    impl SharedConfigLock {
        pub(super) fn acquire() -> Result<Self, String> {
            Ok(Self)
        }
    }
}

use lock::SharedConfigLock;

/// Non-sensitive shared provider configuration written to `providers-v1.json`.
/// Intentionally omits any API key field so secrets never touch disk in JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedProviderRecord {
    pub id: String,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    #[serde(default)]
    pub external_consent_granted: bool,
    #[serde(default)]
    pub verified_at: Option<i64>,
    #[serde(default)]
    pub capabilities: ModelCapabilities,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedProvidersFile {
    pub version: u32,
    pub providers: Vec<SharedProviderRecord>,
}

impl From<&ProviderProfile> for SharedProviderRecord {
    fn from(profile: &ProviderProfile) -> Self {
        Self {
            id: profile.id.clone(),
            name: profile.name.clone(),
            protocol: profile.protocol,
            endpoint: profile.endpoint.clone(),
            models: profile.models.clone(),
            default_model: profile.default_model.clone(),
            external_consent_granted: profile.external_consent_granted,
            verified_at: profile.verified_at,
            capabilities: profile.capabilities.clone(),
        }
    }
}

impl SharedProviderRecord {
    pub fn to_provider_profile(&self, has_api_key: bool) -> Result<ProviderProfile, String> {
        let id = self.id.trim();
        let name = self.name.trim();
        if id.is_empty() || name.is_empty() {
            return Err("共享服务商记录缺少标识或名称".into());
        }
        let validated = validate_endpoint(&self.endpoint)?;
        let models: Vec<ModelOption> = self
            .models
            .iter()
            .filter_map(|m| {
                let mid = m.id.trim();
                if mid.is_empty() {
                    None
                } else {
                    let label = m.label.trim();
                    Some(ModelOption {
                        id: mid.to_string(),
                        label: if label.is_empty() {
                            mid.to_string()
                        } else {
                            label.to_string()
                        },
                    })
                }
            })
            .collect();
        if models.is_empty() {
            return Err(format!("共享服务商「{name}」缺少可用模型列表"));
        }
        let default_model = if models.iter().any(|m| m.id == self.default_model) {
            self.default_model.trim().to_string()
        } else {
            models[0].id.clone()
        };
        Ok(ProviderProfile {
            id: id.to_string(),
            name: name.to_string(),
            protocol: self.protocol,
            endpoint: validated.normalized,
            has_api_key,
            is_local_loopback: validated.is_local_loopback,
            models,
            default_model,
            external_consent_granted: if validated.is_local_loopback {
                true
            } else {
                self.external_consent_granted
            },
            verified_at: self.verified_at,
            capabilities: self.capabilities.clone(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SharedReadError {
    Corrupt(String),
    TransientIoOrLock(String),
}

impl std::fmt::Display for SharedReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Corrupt(msg) | Self::TransientIoOrLock(msg) => f.write_str(msg),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileStamp {
    pub modified_nanos: u128,
    pub len: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct SharedProvidersTracker {
    pub path: PathBuf,
    pub last_stamp: Option<FileStamp>,
}

impl SharedProvidersTracker {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            last_stamp: None,
        }
    }

    pub fn read_if_changed(&mut self) -> Result<Option<Vec<SharedProviderRecord>>, SharedReadError> {
        let _lock = SharedConfigLock::acquire().map_err(SharedReadError::TransientIoOrLock)?;
        let Some(mut file) =
            open_file_with_retry(&self.path).map_err(SharedReadError::TransientIoOrLock)?
        else {
            return Ok(None);
        };
        let meta = file.metadata().map_err(|e| {
            SharedReadError::TransientIoOrLock(format!(
                "无法读取共享服务商文件元数据 {}：{e}",
                self.path.display()
            ))
        })?;
        let meta_modified = modified_nanos(&meta);
        let meta_len = meta.len();
        if let Some(prev) = &self.last_stamp {
            if prev.modified_nanos == meta_modified && prev.len == meta_len {
                // Unchanged stamp: short-circuit without reading file body
                return Ok(None);
            }
        }
        let mut bytes = Vec::with_capacity(meta_len.min(1024 * 1024) as usize);
        file.read_to_end(&mut bytes).map_err(|e| {
            SharedReadError::TransientIoOrLock(format!(
                "无法读取共享服务商文件 {}：{e}",
                self.path.display()
            ))
        })?;
        let hash = sha256_hex(&bytes);
        let stamp = FileStamp {
            modified_nanos: meta_modified,
            len: meta_len,
            sha256: hash.clone(),
        };
        if self
            .last_stamp
            .as_ref()
            .is_some_and(|prev| prev.sha256 == hash)
        {
            self.last_stamp = Some(stamp);
            return Ok(None);
        }
        let parsed = parse_shared_providers_bytes(&bytes).map_err(SharedReadError::Corrupt)?;
        self.last_stamp = Some(stamp);
        Ok(Some(parsed.providers))
    }

    pub fn write_profiles(&mut self, profiles: &[ProviderProfile]) -> Result<(), String> {
        let _lock = SharedConfigLock::acquire()?;
        let records: Vec<SharedProviderRecord> =
            profiles.iter().map(SharedProviderRecord::from).collect();
        let bytes = write_shared_providers_atomic_unlocked(&self.path, &records)?;
        if let Ok(meta) = std::fs::metadata(&self.path) {
            self.last_stamp = Some(FileStamp {
                modified_nanos: modified_nanos(&meta),
                len: meta.len(),
                sha256: sha256_hex(&bytes),
            });
        }
        Ok(())
    }

    /// Safely renames a corrupt or incompatible `providers-v1.json` aside to
    /// `providers-v1.json.corrupt.<timestamp>` in the same directory so startup
    /// and subsequent saves never deadlock or lose user debugging evidence.
    pub fn quarantine_corrupt_file(&mut self) -> Option<PathBuf> {
        let _lock = SharedConfigLock::acquire().ok()?;
        if !self.path.exists() {
            self.last_stamp = None;
            return None;
        }
        // Re-verify under SharedConfigLock so a concurrent valid rewrite is NEVER quarantined.
        let mut file = match open_file_with_retry(&self.path) {
            Ok(Some(f)) => f,
            _ => return None,
        };
        let mut bytes = Vec::new();
        if file.read_to_end(&mut bytes).is_err() {
            return None;
        }
        drop(file);
        if let Ok(parsed) = parse_shared_providers_bytes(&bytes) {
            if parsed
                .providers
                .iter()
                .any(|r| r.to_provider_profile(false).is_ok())
            {
                return None;
            }
        }
        self.last_stamp = None;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
        let file_name = self
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("providers-v1.json");
        let parent = self.path.parent().unwrap_or_else(|| Path::new("."));
        let mut backup = parent.join(format!("{file_name}.corrupt.{ts}"));
        if backup.exists() {
            backup = parent.join(format!("{file_name}.corrupt.{ts}.{seq}"));
        }
        for attempt in 0..3 {
            match std::fs::rename(&self.path, &backup) {
                Ok(()) => return Some(backup),
                Err(_) if attempt < 2 => {
                    std::thread::sleep(Duration::from_millis(15 * (attempt as u64 + 1)));
                }
                Err(_) => return None,
            }
        }
        None
    }
}

pub fn providers_differ_from_defaults(profiles: &[ProviderProfile]) -> bool {
    let defaults = default_provider_templates();
    if profiles.len() != defaults.len() {
        return true;
    }
    for (a, b) in profiles.iter().zip(defaults.iter()) {
        if a.id != b.id
            || a.name != b.name
            || a.protocol != b.protocol
            || a.endpoint != b.endpoint
            || a.default_model != b.default_model
            || a.models != b.models
            || a.external_consent_granted != b.external_consent_granted
            || a.verified_at.is_some()
        {
            return true;
        }
    }
    false
}

pub fn read_shared_providers(path: &Path) -> Result<Option<SharedProvidersFile>, String> {
    let _lock = SharedConfigLock::acquire()?;
    let Some(mut file) = open_file_with_retry(path)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|e| format!("无法读取共享服务商文件 {}：{e}", path.display()))?;
    parse_shared_providers_bytes(&bytes).map(Some)
}

fn parse_shared_providers_bytes(bytes: &[u8]) -> Result<SharedProvidersFile, String> {
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let file: SharedProvidersFile = serde_json::from_slice(clean)
        .map_err(|e| format!("解析共享服务商配置文件失败：{e}"))?;
    if file.version != SHARED_PROVIDERS_VERSION {
        return Err(format!(
            "不支持的共享服务商配置版本：{}",
            file.version
        ));
    }
    if file.providers.is_empty() {
        return Err("共享服务商配置文件不包含任何服务商条目".into());
    }
    Ok(file)
}

pub fn write_shared_providers_atomic(
    path: &Path,
    records: &[SharedProviderRecord],
) -> Result<Vec<u8>, String> {
    let _lock = SharedConfigLock::acquire()?;
    write_shared_providers_atomic_unlocked(path, records)
}

fn write_shared_providers_atomic_unlocked(
    path: &Path,
    records: &[SharedProviderRecord],
) -> Result<Vec<u8>, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建共享配置目录 {}：{e}", parent.display()))?;
        }
    }

    let payload = SharedProvidersFile {
        version: SHARED_PROVIDERS_VERSION,
        providers: records.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&payload)
        .map_err(|e| format!("序列化共享服务商配置失败：{e}"))?;

    let seq = TEMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("providers-v1.json");
    let temp_name = format!("{file_name}.tmp.{}.{seq}.{stamp}", std::process::id());
    let temp_path = path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(temp_name);

    let write_res = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp_path)
            .map_err(|e| format!("创建临时共享配置文件失败：{e}"))?;
        file.write_all(&bytes)
            .map_err(|e| format!("写入临时共享配置文件失败：{e}"))?;
        file.sync_all()
            .map_err(|e| format!("刷盘临时共享配置文件失败：{e}"))?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&temp_path);
        return Err(err);
    }

    let mut last_err = None;
    for attempt in 0..4 {
        match std::fs::rename(&temp_path, path) {
            Ok(()) => return Ok(bytes),
            Err(err) => {
                last_err = Some(err);
                if attempt < 3 {
                    std::thread::sleep(Duration::from_millis(15 * (attempt as u64 + 1)));
                }
            }
        }
    }
    let _ = std::fs::remove_file(&temp_path);
    Err(format!(
        "原子替换共享服务商配置 {} 失败：{}",
        path.display(),
        last_err
            .map(|e| e.to_string())
            .unwrap_or_else(|| "未知 I/O 错误".into())
    ))
}

fn is_transient_open_error(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::WouldBlock
    ) || matches!(err.raw_os_error(), Some(32 | 33))
}

fn open_file_with_retry(path: &Path) -> Result<Option<File>, String> {
    for attempt in 0..3 {
        match File::open(path) {
            Ok(f) => return Ok(Some(f)),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) if attempt < 2 && is_transient_open_error(&err) => {
                std::thread::sleep(Duration::from_millis(10 * (attempt as u64 + 1)));
            }
            Err(err) => {
                return Err(format!(
                    "无法打开共享服务商文件 {}：{err}",
                    path.display()
                ));
            }
        }
    }
    Ok(None)
}

fn modified_nanos(meta: &std::fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn atomic_write_and_read_never_persists_api_key_fields() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("SuDex").join("providers-v1.json");
        let mut profiles = default_provider_templates();
        profiles[0].has_api_key = true;
        profiles[0].endpoint = "https://zzz.suyi92.com/v1".into();

        let mut tracker = SharedProvidersTracker::new(path.clone());
        tracker.write_profiles(&profiles).unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("apiKey"));
        assert!(!raw.contains("api_key"));
        assert!(!raw.contains("hasApiKey"));
        assert!(raw.contains("https://zzz.suyi92.com/v1"));

        // Unchanged file returns Ok(None) via metadata short-circuit
        assert!(tracker.read_if_changed().unwrap().is_none());

        // External edit triggers reload
        let mut loaded = read_shared_providers(&path).unwrap().unwrap();
        loaded.providers[0].name = "自定义中转".into();
        write_shared_providers_atomic(&path, &loaded.providers).unwrap();

        let reloaded = tracker.read_if_changed().unwrap().unwrap();
        assert_eq!(reloaded[0].name, "自定义中转");
    }

    #[test]
    fn quarantine_corrupt_file_moves_bad_json_aside() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("providers-v1.json");
        std::fs::write(&path, "{ broken json ").unwrap();

        let mut tracker = SharedProvidersTracker::new(path.clone());
        assert!(matches!(
            tracker.read_if_changed(),
            Err(SharedReadError::Corrupt(_))
        ));

        let backup = tracker.quarantine_corrupt_file().unwrap();
        assert!(!path.exists());
        assert!(backup.exists());
        assert!(backup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("providers-v1.json.corrupt."));
    }

    #[test]
    fn transient_io_error_is_classified_without_corrupt_classification() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("providers-v1.json");
        let profiles = default_provider_templates();
        let mut writer = SharedProvidersTracker::new(path.clone());
        writer.write_profiles(&profiles).unwrap();

        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let _exclusive = OpenOptions::new()
                .read(true)
                .write(true)
                .share_mode(0)
                .open(&path)
                .unwrap();

            let mut reader = SharedProvidersTracker::new(path.clone());
            let err = reader.read_if_changed().unwrap_err();
            assert!(matches!(err, SharedReadError::TransientIoOrLock(_)));
        }

        // File stays intact in place
        assert!(path.exists());
    }
}
