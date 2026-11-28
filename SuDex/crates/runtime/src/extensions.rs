use crate::credentials::{validate_endpoint, SecretStore};
use crate::shared_providers::{FileStamp, SharedReadError};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sudex_protocol::{
    McpApprovalPolicy, McpServerProfile, McpToolInfo, McpTransportKind, PromptPreset,
};

pub const EXTENSIONS_VERSION: u32 = 1;
pub const MAX_PROMPT_PRESET_CHARS: usize = 24_000;
static TEMP_EXT_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
mod lock {
    use windows::{
        core::w,
        Win32::{
            Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0},
            System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
        },
    };

    pub(super) struct ExtensionsLock(HANDLE);

    impl ExtensionsLock {
        pub(super) fn acquire() -> Result<Self, String> {
            let handle =
                unsafe { CreateMutexW(None, false, w!(r"Local\SuDex.Extensions.v1")) }
                    .map_err(|e| format!("无法获取扩展配置互斥锁：{}", e.code()))?;
            let wait = unsafe { WaitForSingleObject(handle, 3000) };
            if matches!(wait, WAIT_OBJECT_0 | WAIT_ABANDONED) {
                return Ok(Self(handle));
            }
            unsafe {
                let _ = CloseHandle(handle);
            }
            Err("扩展配置文件正被其他进程占用，请稍后重试".into())
        }
    }

    impl Drop for ExtensionsLock {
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
    pub(super) struct ExtensionsLock;

    impl ExtensionsLock {
        pub(super) fn acquire() -> Result<Self, String> {
            Ok(Self)
        }
    }
}

use lock::ExtensionsLock;

/// Non-sensitive MCP server record persisted in `extensions-v1.json`.
/// Intentionally omits any `authToken` / secret field so HTTP Bearer tokens
/// only ever live inside the OS credential vault (`SecretStore`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerRecord {
    pub id: String,
    pub name: String,
    pub transport: McpTransportKind,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    /// Non-sensitive process environment parameters (e.g. `NODE_ENV=production`).
    /// Secrets must NOT be placed here; HTTP auth tokens belong in `SecretStore`.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub approval_policy: McpApprovalPolicy,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
    #[serde(default)]
    pub cached_tools: Vec<McpToolInfo>,
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

impl McpServerRecord {
    pub fn to_profile(&self, secrets: &dyn SecretStore) -> McpServerProfile {
        let has_auth_token = secrets.has_mcp_secret(&self.id).unwrap_or(false);
        let is_local_loopback = self
            .endpoint
            .as_deref()
            .and_then(|ep| validate_endpoint(ep).ok())
            .map(|v| v.is_local_loopback)
            .unwrap_or(false);
        let disabled_set: std::collections::HashSet<&str> =
            self.disabled_tools.iter().map(String::as_str).collect();
        let cached_tools: Vec<McpToolInfo> = self
            .cached_tools
            .iter()
            .map(|tool| {
                let mut cloned = tool.clone();
                cloned.qualified_name = crate::mcp::qualify_mcp_tool_name(&self.id, &tool.name);
                cloned.disabled = disabled_set.contains(tool.name.as_str());
                cloned
            })
            .collect();
        McpServerProfile {
            id: self.id.clone(),
            name: self.name.clone(),
            transport: self.transport,
            enabled: self.enabled,
            command: self.command.clone(),
            args: self.args.clone(),
            env_keys: self.env.keys().cloned().collect(),
            env: self.env.clone(),
            endpoint: self.endpoint.clone(),
            has_auth_token,
            is_local_loopback,
            approval_policy: self.approval_policy,
            disabled_tools: self.disabled_tools.clone(),
            cached_tools,
            last_checked_at: self.last_checked_at,
            last_error: self.last_error.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionsFile {
    pub version: u32,
    #[serde(default)]
    pub disabled_skill_ids: Vec<String>,
    #[serde(default)]
    pub active_prompt_preset_id: Option<String>,
    #[serde(default)]
    pub prompt_presets: Vec<PromptPreset>,
    #[serde(default)]
    pub mcp_servers: Vec<McpServerRecord>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub allowed_command_prefixes: BTreeMap<String, Vec<String>>,
}

impl Default for ExtensionsFile {
    fn default() -> Self {
        Self {
            version: EXTENSIONS_VERSION,
            disabled_skill_ids: Vec::new(),
            active_prompt_preset_id: None,
            prompt_presets: Vec::new(),
            mcp_servers: Vec::new(),
            allowed_command_prefixes: BTreeMap::new(),
        }
    }
}

pub fn builtin_prompt_presets() -> Vec<PromptPreset> {
    vec![
        PromptPreset {
            id: "builtin-default".into(),
            name: "默认务实助手".into(),
            description: "克制、准确、先取证再修改，直接给出清晰结论与可验证方案。".into(),
            content: "请保持务实、克制、准确的工程协作风格：先核对现有代码与事实证据，再给出最小可行修改方案；回答直奔结论，不编造未验证的文件路径、接口签名或运行结果。".into(),
            is_builtin: true,
        },
        PromptPreset {
            id: "builtin-reviewer".into(),
            name: "严格代码审阅".into(),
            description: "优先排查安全、并发、边界条件与向后兼容回归风险，按 P0-P3 分级并给出精确行号。".into(),
            content: "你正在执行严格代码审阅。请优先检查安全边界、权限/凭据隔离、并发锁序与 TOCTOU、资源泄漏、向后兼容及边界输入处理；按 P0/P1/P2/P3 严重级别列出每条问题，标明精确文件路径与行号，并给出可落地的修复建议。".into(),
            is_builtin: true,
        },
        PromptPreset {
            id: "builtin-concise".into(),
            name: "极简中文直答".into(),
            description: "直奔主题、少铺垫，优先输出可执行代码、命令与最小结论要点。".into(),
            content: "请使用精炼中文直接回答：跳过寒暄与冗长背景复述，优先输出结论要点、精确代码片段或可直接运行的命令；仅在存在关键风险或前提假设时做简短标注。".into(),
            is_builtin: true,
        },
    ]
}

pub fn is_builtin_preset_id(id: &str) -> bool {
    builtin_prompt_presets().iter().any(|p| p.id == id)
}

pub fn merged_prompt_presets(custom: &[PromptPreset]) -> Vec<PromptPreset> {
    let mut out = builtin_prompt_presets();
    for item in custom {
        if !is_builtin_preset_id(&item.id) {
            let mut copy = item.clone();
            copy.is_builtin = false;
            out.push(copy);
        }
    }
    out
}

pub fn resolve_active_prompt_preset(file: &ExtensionsFile) -> Option<PromptPreset> {
    let active_id = file.active_prompt_preset_id.as_deref()?.trim();
    if active_id.is_empty() {
        return None;
    }
    merged_prompt_presets(&file.prompt_presets)
        .into_iter()
        .find(|p| p.id == active_id)
}

pub struct ExtensionsTracker {
    pub path: Option<PathBuf>,
    pub data: ExtensionsFile,
    last_stamp: Option<FileStamp>,
}

impl ExtensionsTracker {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            data: ExtensionsFile::default(),
            last_stamp: None,
        }
    }

    pub fn on_disk(path: PathBuf) -> Self {
        let mut tracker = Self {
            path: Some(path),
            data: ExtensionsFile::default(),
            last_stamp: None,
        };
        tracker.sync_from_disk_graceful();
        tracker
    }

    pub fn sync_from_disk_graceful(&mut self) {
        match self.read_if_changed() {
            Ok(Some(loaded)) => {
                self.data = sanitize_loaded_extensions(loaded);
            }
            Ok(None) => {}
            Err(SharedReadError::Corrupt(_)) => {
                let _ = self.quarantine_corrupt_file();
            }
            Err(SharedReadError::TransientIoOrLock(_)) => {
                // Keep existing in-memory view without quarantining valid file on transient lock.
            }
        }
    }

    pub fn read_if_changed(&mut self) -> Result<Option<ExtensionsFile>, SharedReadError> {
        let Some(ref path) = self.path else {
            return Ok(None);
        };
        let _lock = ExtensionsLock::acquire().map_err(SharedReadError::TransientIoOrLock)?;
        let Some(mut file) =
            open_file_with_retry(path).map_err(SharedReadError::TransientIoOrLock)?
        else {
            return Ok(None);
        };
        let meta = file.metadata().map_err(|e| {
            SharedReadError::TransientIoOrLock(format!(
                "无法读取扩展配置文件元数据 {}：{e}",
                path.display()
            ))
        })?;
        let meta_modified = modified_nanos(&meta);
        let meta_len = meta.len();
        if let Some(prev) = &self.last_stamp {
            if prev.modified_nanos == meta_modified && prev.len == meta_len {
                return Ok(None);
            }
        }
        let mut bytes = Vec::with_capacity(meta_len.min(2 * 1024 * 1024) as usize);
        file.read_to_end(&mut bytes).map_err(|e| {
            SharedReadError::TransientIoOrLock(format!(
                "无法读取扩展配置文件 {}：{e}",
                path.display()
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
        let parsed = parse_extensions_bytes(&bytes).map_err(SharedReadError::Corrupt)?;
        self.last_stamp = Some(stamp);
        Ok(Some(parsed))
    }

    pub fn persist(&mut self) -> Result<(), String> {
        let snapshot = self.data.clone();
        self.persist_data(&snapshot)
    }

    /// Transactionally mutates a cloned copy of `ExtensionsFile`, persists it to disk first,
    /// and only commits the in-memory `self.data` after persistence succeeds.
    pub fn update_and_persist<T, F>(&mut self, mutate: F) -> Result<T, String>
    where
        F: FnOnce(&mut ExtensionsFile) -> Result<T, String>,
    {
        self.sync_from_disk_graceful();
        let mut next_data = self.data.clone();
        let result = mutate(&mut next_data)?;
        self.persist_data(&next_data)?;
        self.data = next_data;
        Ok(result)
    }

    fn persist_data(&mut self, data: &ExtensionsFile) -> Result<(), String> {
        let Some(ref path) = self.path else {
            return Ok(());
        };
        let _lock = ExtensionsLock::acquire()?;
        let bytes = write_extensions_atomic_unlocked(path, data)?;
        if let Ok(meta) = std::fs::metadata(path) {
            self.last_stamp = Some(FileStamp {
                modified_nanos: modified_nanos(&meta),
                len: meta.len(),
                sha256: sha256_hex(&bytes),
            });
        }
        Ok(())
    }

    pub fn quarantine_corrupt_file(&mut self) -> Option<PathBuf> {
        let path = self.path.as_ref()?;
        let _lock = ExtensionsLock::acquire().ok()?;
        if !path.exists() {
            self.last_stamp = None;
            return None;
        }
        // Re-verify under lock before moving aside so a concurrent valid rewrite is never quarantined.
        let mut file = match open_file_with_retry(path) {
            Ok(Some(f)) => f,
            _ => return None,
        };
        let mut bytes = Vec::new();
        if file.read_to_end(&mut bytes).is_err() {
            return None;
        }
        drop(file);
        if parse_extensions_bytes(&bytes).is_ok() {
            return None;
        }
        self.last_stamp = None;
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let seq = TEMP_EXT_SEQ.fetch_add(1, Ordering::Relaxed);
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("extensions-v1.json");
        let parent = path.parent().unwrap_or_else(|| Path::new("."));
        let mut backup = parent.join(format!("{file_name}.corrupt.{ts}"));
        if backup.exists() {
            backup = parent.join(format!("{file_name}.corrupt.{ts}.{seq}"));
        }
        for attempt in 0..3 {
            match std::fs::rename(path, &backup) {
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

fn sanitize_loaded_extensions(mut file: ExtensionsFile) -> ExtensionsFile {
    file.version = EXTENSIONS_VERSION;
    file.prompt_presets
        .retain(|p| !p.id.trim().is_empty() && !is_builtin_preset_id(&p.id));
    for p in &mut file.prompt_presets {
        p.is_builtin = false;
    }
    file.mcp_servers
        .retain(|s| !s.id.trim().is_empty() && !s.name.trim().is_empty());
    file.allowed_command_prefixes.retain(|ws_key, list| {
        if ws_key.trim().is_empty() {
            return false;
        }
        list.retain(|p| !p.trim().is_empty());
        !list.is_empty()
    });
    file
}

fn parse_extensions_bytes(bytes: &[u8]) -> Result<ExtensionsFile, String> {
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let file: ExtensionsFile =
        serde_json::from_slice(clean).map_err(|e| format!("解析扩展配置文件失败：{e}"))?;
    if file.version != EXTENSIONS_VERSION {
        return Err(format!("不支持的扩展配置版本：{}", file.version));
    }
    Ok(file)
}

fn write_extensions_atomic_unlocked(path: &Path, data: &ExtensionsFile) -> Result<Vec<u8>, String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建扩展配置目录 {}：{e}", parent.display()))?;
        }
    }
    let bytes =
        serde_json::to_vec_pretty(data).map_err(|e| format!("序列化扩展配置失败：{e}"))?;

    let seq = TEMP_EXT_SEQ.fetch_add(1, Ordering::Relaxed);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("extensions-v1.json");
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
            .map_err(|e| format!("创建临时扩展配置文件失败：{e}"))?;
        file.write_all(&bytes)
            .map_err(|e| format!("写入临时扩展配置文件失败：{e}"))?;
        file.sync_all()
            .map_err(|e| format!("刷盘临时扩展配置文件失败：{e}"))?;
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
        "原子替换扩展配置 {} 失败：{}",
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
                return Err(format!("无法打开扩展配置文件 {}：{err}", path.display()));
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
    use crate::credentials::MemorySecretStore;
    use tempfile::TempDir;

    #[test]
    fn extensions_persist_atomically_without_secrets_and_quarantine_corrupt_json() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("SuDex").join("extensions-v1.json");
        let secrets = MemorySecretStore::new();
        secrets.set_mcp_secret("demo-http", "sk-mcp-super-secret").unwrap();

        let mut tracker = ExtensionsTracker::on_disk(path.clone());
        tracker.data.disabled_skill_ids.push("global:unused".into());
        tracker.data.active_prompt_preset_id = Some("builtin-reviewer".into());
        tracker.data.mcp_servers.push(McpServerRecord {
            id: "demo-http".into(),
            name: "Demo HTTP".into(),
            transport: McpTransportKind::StreamableHttp,
            enabled: true,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            endpoint: Some("https://mcp.example.com/rpc".into()),
            approval_policy: McpApprovalPolicy::AlwaysAsk,
            disabled_tools: Vec::new(),
            cached_tools: Vec::new(),
            last_checked_at: None,
            last_error: None,
        });
        tracker.persist().unwrap();

        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(!raw.contains("sk-mcp-super-secret"));
        assert!(!raw.contains("authToken"));
        assert!(raw.contains("builtin-reviewer"));

        let reloaded = ExtensionsTracker::on_disk(path.clone());
        assert_eq!(reloaded.data.disabled_skill_ids, vec!["global:unused"]);
        assert_eq!(
            reloaded.data.active_prompt_preset_id.as_deref(),
            Some("builtin-reviewer")
        );
        let profile = reloaded.data.mcp_servers[0].to_profile(&secrets);
        assert!(profile.has_auth_token);

        // Corrupt JSON is safely quarantined aside
        std::fs::write(&path, "{ invalid json").unwrap();
        let mut corrupt_tracker = ExtensionsTracker {
            path: Some(path.clone()),
            data: ExtensionsFile::default(),
            last_stamp: None,
        };
        assert!(matches!(
            corrupt_tracker.read_if_changed(),
            Err(SharedReadError::Corrupt(_))
        ));
        let backup = corrupt_tracker.quarantine_corrupt_file().unwrap();
        assert!(!path.exists());
        assert!(backup.exists());
        assert!(backup
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("extensions-v1.json.corrupt."));
    }

    #[test]
    fn transactional_update_does_not_pollute_memory_when_persist_fails() {
        let dir = TempDir::new().unwrap();
        // Create a regular file at `blocker`, then point extensions path inside it so create_dir_all fails.
        let blocker = dir.path().join("blocker_file");
        std::fs::write(&blocker, "not-a-directory").unwrap();
        let unwritable_path = blocker.join("extensions-v1.json");

        let mut tracker = ExtensionsTracker::on_disk(unwritable_path);
        assert!(tracker.data.disabled_skill_ids.is_empty());

        let err = tracker
            .update_and_persist(|data| {
                data.disabled_skill_ids.push("project:should-rollback".into());
                Ok(())
            })
            .unwrap_err();
        assert!(!err.is_empty());
        assert!(
            tracker.data.disabled_skill_ids.is_empty(),
            "in-memory state must remain untouched after persist failure"
        );
    }
}
