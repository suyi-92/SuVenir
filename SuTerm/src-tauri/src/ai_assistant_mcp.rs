use super::profile::{platform, read_json, valid_key, ProxyMode, Slot};
use super::wire::text_control;
use futures_util::future::{select, Either};
use reqwest::{header, Client, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsString,
    fs::{self, File},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    pin::pin,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::Duration,
};
use tauri::{AppHandle, Manager, State};
use tokio::sync::{mpsc, oneshot, Mutex as AsyncMutex};
use tokio::time::timeout;
use uuid::Uuid;
use zeroize::Zeroizing;

#[cfg(windows)]
use crate::tool_jobs::process::NativeProcess;

const MCP_CONFIG_VERSION: u32 = 1;
const MAX_MCP_CONFIG_BYTES: u64 = 1024 * 1024;
const MAX_MCP_SERVERS: usize = 16;
const MAX_SERVER_NAME_CHARS: usize = 64;
const MAX_COMMAND_CHARS: usize = 512;
const MAX_ARGS_COUNT: usize = 32;
const MAX_ARG_CHARS: usize = 2048;
const MAX_ENV_COUNT: usize = 32;
const MAX_ENV_KEY_BYTES: usize = 128;
const MAX_ENV_VAL_CHARS: usize = 2048;
const MAX_TOOLS_PER_SERVER: usize = 64;
const MAX_TOTAL_WIRE_TOOLS: usize = 56;
const MAX_SCHEMA_BYTES: usize = 16 * 1024;
const MAX_RPC_BYTES: usize = 512 * 1024;
const MAX_NOTIFICATIONS_PER_CALL: usize = 64;
const MAX_TOOL_OUTPUT_BYTES: usize = 24 * 1024;
const STDERR_TAIL_BYTES: usize = 1024;
const MIN_SECRET_SUBSTRING_BYTES: usize = 12;
const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
const LOCAL_SOCKS5_PROXY: &str = "socks5h://127.0.0.1:7890";
const VAULT_NAMESPACE: &str = "SuTerm/AI/mcp-v1";
const READ_ERROR: &str = "无法读取已保存的 MCP 服务配置。";
const WRITE_ERROR: &str = "无法保存 MCP 服务配置。";
const REVISION_ERROR: &str = "MCP 服务配置已变更，请重新读取后再试。";
const MISSING_TOKEN: &str = "保存的 MCP 访问令牌不可用，请在设置中重新确认。";
const CANCELLED_ERROR: &str = "已取消 MCP 工具调用。";
const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

const FORBIDDEN_ENV_KEYS: &[&str] = &[
    "COMSPEC",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "PATHEXT",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
];

fn lock_sync<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum McpTransportType {
    Stdio,
    Http,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum TokenAction {
    #[default]
    Keep,
    Replace,
    Remove,
}

fn deserialize_secret<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Zeroizing<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(|val| val.map(Zeroizing::new))
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpEnvEntry {
    pub key: String,
    pub value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpServerInput {
    pub id: Option<Uuid>,
    pub name: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    pub transport: McpTransportType,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: Vec<McpEnvEntry>,
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub proxy_mode: ProxyMode,
    pub expected_revision: Option<Uuid>,
    #[serde(default)]
    pub token_action: TokenAction,
    #[serde(default, deserialize_with = "deserialize_secret")]
    pub bearer_token: Option<Zeroizing<String>>,
}

fn default_enabled() -> bool {
    true
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpToolInfo {
    pub name: String,
    pub wire_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    pub input_schema: Value,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerMetadata {
    pub id: Uuid,
    pub name: String,
    pub enabled: bool,
    pub transport: McpTransportType,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<McpEnvEntry>,
    pub endpoint: String,
    pub proxy_mode: ProxyMode,
    pub has_token: bool,
    pub revision: Uuid,
    pub connection_revision: Uuid,
    pub tools: Vec<McpToolInfo>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerCollection {
    pub servers: Vec<McpServerMetadata>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpProbeResult {
    pub server_info_name: Option<String>,
    pub protocol_version: String,
    pub tools: Vec<McpToolInfo>,
    pub persisted: bool,
    pub servers: Option<Vec<McpServerMetadata>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpToolCallRequest {
    pub call_id: Uuid,
    pub server_id: Uuid,
    pub tool_name: String,
    #[serde(default = "empty_object")]
    pub arguments: Value,
}

fn empty_object() -> Value {
    json!({})
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallOutcome {
    pub server_id: Uuid,
    pub server_name: String,
    pub tool_name: String,
    pub is_error: bool,
    pub output: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredMcpServer {
    id: Uuid,
    name: String,
    enabled: bool,
    transport: McpTransportType,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    command: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    args: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    env: Vec<McpEnvEntry>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    endpoint: String,
    #[serde(default)]
    proxy_mode: ProxyMode,
    revision: Uuid,
    connection_revision: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    credential_slot: Option<Slot>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    cached_tools: Vec<McpToolInfo>,
}

impl StoredMcpServer {
    fn metadata(&self) -> McpServerMetadata {
        McpServerMetadata {
            id: self.id,
            name: self.name.clone(),
            enabled: self.enabled,
            transport: self.transport,
            command: self.command.clone(),
            args: self.args.clone(),
            env: self.env.clone(),
            endpoint: self.endpoint.clone(),
            proxy_mode: self.proxy_mode,
            has_token: self.credential_slot.is_some(),
            revision: self.revision,
            connection_revision: self.connection_revision,
            tools: self.cached_tools.clone(),
        }
    }

    fn credential_binding(&self) -> String {
        let mut digest = Sha256::new();
        digest.update(self.id.as_bytes());
        digest.update(self.connection_revision.as_bytes());
        digest.update(self.endpoint.as_bytes());
        format!("{:x}", digest.finalize())
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct McpConfigFile {
    version: u32,
    servers: Vec<StoredMcpServer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pending_cleanup: Vec<Uuid>,
}

impl Default for McpConfigFile {
    fn default() -> Self {
        Self {
            version: MCP_CONFIG_VERSION,
            servers: Vec::new(),
            pending_cleanup: Vec::new(),
        }
    }
}

impl McpConfigFile {
    fn valid(&self, allow_loopback_http: bool) -> bool {
        if self.version != MCP_CONFIG_VERSION || self.servers.len() > MAX_MCP_SERVERS {
            return false;
        }
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for server in &self.servers {
            if !ids.insert(server.id)
                || !valid_server_name(&server.name)
                || !names.insert(server.name.to_lowercase())
                || server.cached_tools.len() > MAX_TOOLS_PER_SERVER
            {
                return false;
            }
            match server.transport {
                McpTransportType::Stdio => {
                    if validate_stdio_fields(&server.command, &server.args, &server.env).is_err()
                        || server.credential_slot.is_some()
                    {
                        return false;
                    }
                }
                McpTransportType::Http => {
                    if parse_mcp_endpoint(&server.endpoint, allow_loopback_http)
                        .map_or(true, |url| url.as_str() != server.endpoint)
                    {
                        return false;
                    }
                }
            }
        }
        self.pending_cleanup.iter().collect::<HashSet<_>>().len() == self.pending_cleanup.len()
    }

    fn expected(
        &self,
        id: Option<Uuid>,
        expected_revision: Option<Uuid>,
    ) -> Result<Option<&StoredMcpServer>, String> {
        match (id, expected_revision) {
            (None, None) => Ok(None),
            (Some(id), Some(revision)) => {
                let server = self
                    .servers
                    .iter()
                    .find(|item| item.id == id)
                    .ok_or(REVISION_ERROR)?;
                if server.revision != revision {
                    return Err(REVISION_ERROR.into());
                }
                Ok(Some(server))
            }
            _ => Err(REVISION_ERROR.into()),
        }
    }
}

fn valid_server_name(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && name.chars().count() <= MAX_SERVER_NAME_CHARS
        && !name.chars().any(char::is_control)
}

fn valid_env_key(key: &str) -> bool {
    let bytes = key.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_ENV_KEY_BYTES {
        return false;
    }
    if !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_') {
        return false;
    }
    if !bytes
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return false;
    }
    !FORBIDDEN_ENV_KEYS
        .iter()
        .any(|forbidden| key.eq_ignore_ascii_case(forbidden))
}

fn validate_stdio_fields(
    raw_command: &str,
    raw_args: &[String],
    raw_env: &[McpEnvEntry],
) -> Result<(String, Vec<String>, Vec<McpEnvEntry>), String> {
    let command = raw_command.trim();
    if command.is_empty()
        || command.chars().count() > MAX_COMMAND_CHARS
        || command.chars().any(char::is_control)
    {
        return Err("请输入有效的本地可执行命令名称或路径。".into());
    }
    if raw_args.len() > MAX_ARGS_COUNT {
        return Err(format!("命令行参数最多支持 {MAX_ARGS_COUNT} 项。"));
    }
    let mut args = Vec::with_capacity(raw_args.len());
    for arg in raw_args {
        if arg.chars().count() > MAX_ARG_CHARS || arg.chars().any(char::is_control) {
            return Err("命令行参数包含无效控制字符或超过长度上限。".into());
        }
        args.push(arg.clone());
    }
    if raw_env.len() > MAX_ENV_COUNT {
        return Err(format!("环境变量最多支持 {MAX_ENV_COUNT} 项。"));
    }
    let mut seen_keys = HashSet::new();
    let mut env = Vec::with_capacity(raw_env.len());
    for entry in raw_env {
        let key = entry.key.trim();
        if !valid_env_key(key) {
            return Err(format!(
                "环境变量名“{}”无效或属于系统保留变量。",
                entry.key
            ));
        }
        if !seen_keys.insert(key.to_ascii_uppercase()) {
            return Err(format!("环境变量“{key}”重复。"));
        }
        if entry.value.chars().count() > MAX_ENV_VAL_CHARS
            || entry.value.chars().any(char::is_control)
        {
            return Err(format!("环境变量“{key}”的值包含控制字符或超过长度上限。"));
        }
        env.push(McpEnvEntry {
            key: key.to_owned(),
            value: entry.value.clone(),
        });
    }
    Ok((command.to_owned(), args, env))
}

fn parse_mcp_endpoint(raw: &str, allow_loopback_http: bool) -> Result<Url, String> {
    let invalid = || "请输入有效的 MCP HTTPS 服务地址（不含查询串或内嵌凭据）。".to_string();
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
        || trimmed.contains('\\')
    {
        return Err(invalid());
    }
    let url = Url::parse(trimmed).map_err(|_| invalid())?;
    let scheme_ok = if url.scheme().eq_ignore_ascii_case("https") {
        true
    } else if allow_loopback_http && url.scheme().eq_ignore_ascii_case("http") {
        matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
    } else {
        false
    };
    if !scheme_ok
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

pub fn encode_mcp_wire_name(server_id: Uuid, tool_name: &str, used: &mut HashSet<String>) -> String {
    let simple = server_id.simple().to_string();
    let tag = &simple[..8];
    let mut sanitized = String::with_capacity(tool_name.len().min(48));
    let mut lossy = false;
    for ch in tool_name.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-') {
            sanitized.push(ch);
        } else {
            lossy = true;
            if !sanitized.ends_with('_') {
                sanitized.push('_');
            }
        }
    }
    let trimmed = sanitized.trim_matches('_');
    let base = if trimmed.is_empty() {
        lossy = true;
        "tool"
    } else {
        trimmed
    };

    if !lossy && base.len() <= 48 {
        let candidate = format!("mcp__{tag}__{base}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
    }

    let mut digest = Sha256::new();
    digest.update(tool_name.as_bytes());
    let hash_hex = format!("{:x}", digest.finalize());
    let short_hash = &hash_hex[..6];
    let stem = &base[..base.len().min(41)];
    let candidate = format!("mcp__{tag}__{stem}_{short_hash}");
    if used.insert(candidate.clone()) {
        return candidate;
    }
    for suffix in 2u32..1000 {
        let fallback = format!("mcp__{tag}__{}_{suffix}", &base[..base.len().min(36)]);
        if used.insert(fallback.clone()) {
            return fallback;
        }
    }
    format!("mcp__{tag}__tool")
}

fn normalize_input_schema(raw: Option<&Value>) -> Value {
    let Some(schema) = raw else {
        return json!({
            "type": "object",
            "properties": {}
        });
    };
    let Some(obj) = schema.as_object() else {
        return json!({
            "type": "object",
            "properties": {}
        });
    };
    if serde_json::to_vec(schema).map_or(true, |bytes| bytes.len() > MAX_SCHEMA_BYTES) {
        return json!({
            "type": "object",
            "properties": {}
        });
    }
    let mut normalized = obj.clone();
    if !normalized.contains_key("type") {
        normalized.insert("type".into(), Value::String("object".into()));
    }
    if normalized.get("type").and_then(Value::as_str) == Some("object")
        && !normalized.contains_key("properties")
    {
        normalized.insert("properties".into(), json!({}));
    }
    Value::Object(normalized)
}

fn sanitize_tool_description(raw: Option<&str>) -> String {
    let Some(text) = raw else {
        return String::new();
    };
    let cleaned: String = text
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>();
    let compact = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = compact.chars().collect();
    if chars.len() <= 512 {
        compact
    } else {
        chars[..512].iter().collect::<String>()
    }
}

fn sanitize_mcp_output(raw: &str, secret: Option<&str>) -> (String, bool) {
    let mut cleaned = String::with_capacity(raw.len().min(MAX_TOOL_OUTPUT_BYTES));
    let mut truncated = false;
    for ch in raw.replace("\r\n", "\n").replace('\r', "\n").chars() {
        if text_control(ch) {
            continue;
        }
        if cleaned.len() + ch.len_utf8() > MAX_TOOL_OUTPUT_BYTES {
            truncated = true;
            break;
        }
        cleaned.push(ch);
    }
    if let Some(token) = secret.filter(|s| s.len() >= MIN_SECRET_SUBSTRING_BYTES) {
        if cleaned.contains(token) {
            cleaned = cleaned.replace(token, "[REDACTED]");
        }
    }
    (cleaned, truncated)
}

fn extract_call_output(result: &Value, secret: Option<&str>) -> (bool, String, bool) {
    let is_error = result
        .get("isError")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut pieces = Vec::new();
    if let Some(content) = result.get("content").and_then(Value::as_array) {
        for block in content {
            let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
            if block_type == "text" {
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    pieces.push(text.to_owned());
                }
            } else if block_type == "resource" {
                if let Some(resource) = block.get("resource") {
                    if let Some(text) = resource.get("text").and_then(Value::as_str) {
                        pieces.push(text.to_owned());
                    } else if let Ok(serialized) = serde_json::to_string_pretty(resource) {
                        pieces.push(serialized);
                    }
                }
            } else if let Ok(serialized) = serde_json::to_string(block) {
                pieces.push(serialized);
            }
        }
    }
    if pieces.is_empty() {
        if let Some(structured) = result.get("structuredContent") {
            if let Ok(serialized) = serde_json::to_string_pretty(structured) {
                pieces.push(serialized);
            }
        } else if let Ok(serialized) = serde_json::to_string_pretty(result) {
            pieces.push(serialized);
        }
    }
    let joined = pieces.join("\n");
    let (sanitized, truncated) = sanitize_mcp_output(&joined, secret);
    let output = if sanitized.trim().is_empty() {
        "（MCP 工具未返回文本输出）".to_owned()
    } else {
        sanitized
    };
    (is_error, output, truncated)
}

fn parse_tools_array(server_id: Uuid, tools_val: &[Value], used: &mut HashSet<String>) -> Vec<McpToolInfo> {
    let mut out = Vec::new();
    for item in tools_val {
        if out.len() >= MAX_TOOLS_PER_SERVER {
            break;
        }
        let Some(raw_name) = item.get("name").and_then(Value::as_str) else {
            continue;
        };
        let name = raw_name.trim();
        if name.is_empty() || name.len() > 128 || name.chars().any(char::is_control) {
            continue;
        }
        let wire_name = encode_mcp_wire_name(server_id, name, used);
        let description = sanitize_tool_description(item.get("description").and_then(Value::as_str));
        let input_schema = normalize_input_schema(item.get("inputSchema"));
        out.push(McpToolInfo {
            name: name.to_owned(),
            wire_name,
            description,
            input_schema,
        });
    }
    out
}

struct McpStore {
    path: PathBuf,
    vault_namespace: String,
    allow_loopback_http: bool,
}

impl McpStore {
    fn for_app(app: &AppHandle) -> Result<Self, String> {
        let path = if let Some(override_path) = std::env::var_os("SUTERM_AI_MCP_PATH") {
            PathBuf::from(override_path)
        } else {
            app.path()
                .app_data_dir()
                .map_err(|_| "无法定位 MCP 配置目录。")?
                .join("assistant-mcp-v1.json")
        };
        Ok(Self {
            path,
            vault_namespace: VAULT_NAMESPACE.into(),
            allow_loopback_http: false,
        })
    }

    #[cfg(test)]
    fn new_test(root: &Path, vault_namespace: String, allow_loopback_http: bool) -> Self {
        Self {
            path: root.join("assistant-mcp-v1.json"),
            vault_namespace,
            allow_loopback_http,
        }
    }

    fn server_namespace(&self, id: Uuid) -> String {
        format!("{}/{id}", self.vault_namespace)
    }

    fn load(&self) -> Result<McpConfigFile, String> {
        if let Some(mut config) =
            read_json::<McpConfigFile>(&self.path, MAX_MCP_CONFIG_BYTES, READ_ERROR)?
        {
            if !config.valid(self.allow_loopback_http) {
                return Err(READ_ERROR.into());
            }
            self.finish_cleanup(&mut config);
            return Ok(config);
        }
        Ok(McpConfigFile::default())
    }

    fn commit(&self, config: &McpConfigFile) -> Result<(), String> {
        let parent = self.path.parent().ok_or(WRITE_ERROR)?;
        let body = serde_json::to_vec(config).map_err(|_| WRITE_ERROR)?;
        if body.len() as u64 > MAX_MCP_CONFIG_BYTES {
            return Err("已保存的 MCP 服务配置超过大小上限。".into());
        }
        fs::create_dir_all(parent).map_err(|_| WRITE_ERROR)?;
        let mut stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_ERROR)?;
        stage.write_all(&body).map_err(|_| WRITE_ERROR)?;
        stage.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
        platform::persist(stage, &self.path)
    }

    fn clean_inactive(&self, id: Uuid, active: Option<Slot>) -> bool {
        let namespace = self.server_namespace(id);
        let mut cleaned = true;
        for slot in [Slot::A, Slot::B] {
            if Some(slot) != active && platform::delete(&namespace, slot).is_err() {
                cleaned = false;
            }
        }
        cleaned
    }

    fn finish_cleanup(&self, config: &mut McpConfigFile) {
        let before = config.pending_cleanup.len();
        config.pending_cleanup.retain(|id| {
            let active = config
                .servers
                .iter()
                .find(|s| s.id == *id)
                .and_then(|s| s.credential_slot);
            !self.clean_inactive(*id, active)
        });
        if config.pending_cleanup.len() != before {
            let _ = self.commit(config);
        }
    }

    fn read_token(&self, server: &StoredMcpServer) -> Result<Option<Zeroizing<String>>, String> {
        match server.credential_slot {
            Some(slot) => platform::read(
                &self.server_namespace(server.id),
                slot,
                &server.credential_binding(),
            )?
            .map(Some)
            .ok_or_else(|| MISSING_TOKEN.into()),
            None => Ok(None),
        }
    }

    fn resolve_token(
        &self,
        existing: Option<&StoredMcpServer>,
        endpoint: &Url,
        action: TokenAction,
        token: Option<Zeroizing<String>>,
    ) -> Result<Option<Zeroizing<String>>, String> {
        match (action, token) {
            (TokenAction::Keep, None) => match existing {
                Some(server)
                    if server.credential_slot.is_some()
                        && server.endpoint != endpoint.as_str() =>
                {
                    Err("更换 MCP 服务地址时，请重新填写或移除已保存的访问令牌。".into())
                }
                Some(server) => self.read_token(server),
                None => Ok(None),
            },
            (TokenAction::Replace, Some(secret)) if valid_key(&secret) => Ok(Some(secret)),
            (TokenAction::Replace, _) => {
                Err("访问令牌须为 1–2560 字节的可见 ASCII 字符。".into())
            }
            (TokenAction::Remove, None) => Ok(None),
            _ => Err("MCP 访问令牌操作无效。".into()),
        }
    }

    fn save(
        &self,
        config: &mut McpConfigFile,
        input: McpServerInput,
    ) -> Result<(Uuid, bool), String> {
        let name = input.name.trim();
        if !valid_server_name(name) {
            return Err(format!("请输入 1–{MAX_SERVER_NAME_CHARS} 字符的 MCP 服务名称。"));
        }
        let existing = config.expected(input.id, input.expected_revision)?;
        if existing.is_none() && config.servers.len() >= MAX_MCP_SERVERS {
            return Err(format!("最多支持保存 {MAX_MCP_SERVERS} 个 MCP 服务。"));
        }
        let duplicate_name = config.servers.iter().any(|item| {
            Some(item.id) != existing.map(|e| e.id) && item.name.eq_ignore_ascii_case(name)
        });
        if duplicate_name {
            return Err("已存在同名的 MCP 服务，请使用其他名称。".into());
        }

        let id = existing.map_or_else(Uuid::new_v4, |s| s.id);
        let prior_slot = existing.and_then(|s| s.credential_slot);

        let (command, args, env, endpoint, proxy_mode, resolved_token, connection_changed) =
            match input.transport {
                McpTransportType::Stdio => {
                    let (cmd, parsed_args, parsed_env) =
                        validate_stdio_fields(&input.command, &input.args, &input.env)?;
                    let changed = existing.map_or(true, |prev| {
                        prev.transport != McpTransportType::Stdio
                            || prev.command != cmd
                            || prev.args != parsed_args
                            || prev.env != parsed_env
                    });
                    (
                        cmd,
                        parsed_args,
                        parsed_env,
                        String::new(),
                        ProxyMode::default(),
                        None,
                        changed,
                    )
                }
                McpTransportType::Http => {
                    let parsed_url = parse_mcp_endpoint(&input.endpoint, self.allow_loopback_http)?;
                    let token = self.resolve_token(
                        existing,
                        &parsed_url,
                        input.token_action,
                        input.bearer_token,
                    )?;
                    let canonical = parsed_url.as_str().to_owned();
                    let changed = existing.map_or(true, |prev| {
                        prev.transport != McpTransportType::Http
                            || prev.endpoint != canonical
                            || prev.proxy_mode != input.proxy_mode
                            || !matches!(input.token_action, TokenAction::Keep)
                    });
                    (
                        String::new(),
                        Vec::new(),
                        Vec::new(),
                        canonical,
                        input.proxy_mode,
                        token,
                        changed,
                    )
                }
            };

        let next_slot = match (&resolved_token, prior_slot) {
            (Some(_), Some(Slot::A)) => Some(Slot::B),
            (Some(_), _) => Some(Slot::A),
            (None, _) => None,
        };
        let connection_revision = match existing {
            Some(prev) if !connection_changed => prev.connection_revision,
            _ => Uuid::new_v4(),
        };
        let cached_tools = match existing {
            Some(prev) if !connection_changed => prev.cached_tools.clone(),
            _ => Vec::new(),
        };

        let candidate = StoredMcpServer {
            id,
            name: name.to_owned(),
            enabled: input.enabled,
            transport: input.transport,
            command,
            args,
            env,
            endpoint,
            proxy_mode,
            revision: Uuid::new_v4(),
            connection_revision,
            credential_slot: next_slot,
            cached_tools,
        };

        if let (Some(slot), Some(token)) = (next_slot, resolved_token) {
            platform::write(
                &self.server_namespace(id),
                slot,
                &candidate.credential_binding(),
                &token,
            )?;
        }
        if prior_slot.is_some() && !config.pending_cleanup.contains(&id) {
            config.pending_cleanup.push(id);
        }
        if let Some(slot_ref) = config.servers.iter_mut().find(|s| s.id == id) {
            *slot_ref = candidate;
        } else {
            config.servers.push(candidate);
        }
        if let Err(err) = self.commit(config) {
            self.clean_inactive(id, prior_slot);
            return Err(err);
        }
        self.finish_cleanup(config);
        Ok((id, connection_changed || !input.enabled))
    }

    fn delete(
        &self,
        config: &mut McpConfigFile,
        id: Uuid,
        expected_revision: Uuid,
    ) -> Result<(), String> {
        config.expected(Some(id), Some(expected_revision))?;
        config.servers.retain(|s| s.id != id);
        if !config.pending_cleanup.contains(&id) {
            config.pending_cleanup.push(id);
        }
        self.commit(config)?;
        self.finish_cleanup(config);
        Ok(())
    }

    fn update_cached_tools(
        &self,
        config: &mut McpConfigFile,
        id: Uuid,
        connection_revision: Uuid,
        tools: Vec<McpToolInfo>,
    ) -> Result<bool, String> {
        let Some(server) = config.servers.iter_mut().find(|s| s.id == id) else {
            return Ok(false);
        };
        if server.connection_revision != connection_revision {
            return Ok(false);
        }
        if server.cached_tools == tools {
            return Ok(true);
        }
        server.cached_tools = tools;
        self.commit(config)?;
        Ok(true)
    }
}

#[derive(Clone)]
enum RuntimeSpec {
    Stdio {
        server_id: Uuid,
        command: String,
        args: Vec<String>,
        env: Vec<McpEnvEntry>,
    },
    Http {
        server_id: Uuid,
        endpoint: Url,
        proxy_mode: ProxyMode,
        https_only: bool,
        bearer_token: Option<Zeroizing<String>>,
    },
}

fn prepare_probe_spec(
    store: &McpStore,
    config: &McpConfigFile,
    input: McpServerInput,
) -> Result<(RuntimeSpec, Option<(Uuid, Uuid)>), String> {
    let existing = config.expected(input.id, input.expected_revision)?;
    let probe_id = existing.map_or_else(Uuid::new_v4, |s| s.id);
    match input.transport {
        McpTransportType::Stdio => {
            let (command, args, env) =
                validate_stdio_fields(&input.command, &input.args, &input.env)?;
            let unchanged_saved = existing.and_then(|prev| {
                (prev.transport == McpTransportType::Stdio
                    && prev.command == command
                    && prev.args == args
                    && prev.env == env)
                    .then_some((prev.id, prev.connection_revision))
            });
            Ok((
                RuntimeSpec::Stdio {
                    server_id: probe_id,
                    command,
                    args,
                    env,
                },
                unchanged_saved,
            ))
        }
        McpTransportType::Http => {
            let endpoint = parse_mcp_endpoint(&input.endpoint, store.allow_loopback_http)?;
            let token = store.resolve_token(
                existing,
                &endpoint,
                input.token_action,
                input.bearer_token,
            )?;
            let unchanged_saved = existing.and_then(|prev| {
                (prev.transport == McpTransportType::Http
                    && prev.endpoint == endpoint.as_str()
                    && prev.proxy_mode == input.proxy_mode
                    && matches!(input.token_action, TokenAction::Keep))
                    .then_some((prev.id, prev.connection_revision))
            });
            Ok((
                RuntimeSpec::Http {
                    server_id: probe_id,
                    endpoint,
                    proxy_mode: input.proxy_mode,
                    https_only: !store.allow_loopback_http,
                    bearer_token: token,
                },
                unchanged_saved,
            ))
        }
    }
}

fn build_http_client(https_only: bool, proxy_mode: ProxyMode) -> Result<Client, String> {
    let mut builder = Client::builder()
        .https_only(https_only)
        .user_agent(concat!("SuTerm/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .connect_timeout(Duration::from_secs(10))
        .pool_max_idle_per_host(1);
    builder = match proxy_mode {
        ProxyMode::System => builder,
        ProxyMode::Direct => builder.no_proxy(),
        ProxyMode::Local => builder.no_proxy().proxy(
            reqwest::Proxy::all(LOCAL_SOCKS5_PROXY).map_err(|_| "MCP 本地代理初始化失败。")?,
        ),
    };
    builder.build().map_err(|_| "MCP HTTP 客户端初始化失败。".into())
}

fn valid_session_header(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 256
        && raw.bytes().all(|b| (0x21..=0x7e).contains(&b))
}

async fn read_bounded_response(mut response: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|len| len > max_bytes as u64)
    {
        return Err("MCP 服务返回的数据超过大小上限。".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取 MCP 服务响应失败。".to_string())?
    {
        if body.len() + chunk.len() > max_bytes {
            return Err("MCP 服务返回的数据超过大小上限。".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn parse_sse_rpc_response(body: &[u8], expected_id: u64) -> Result<Value, String> {
    let text = std::str::from_utf8(body).map_err(|_| "MCP 服务返回非 UTF-8 响应。".to_string())?;
    let mut current_data = Vec::new();
    for line in text.lines().chain(std::iter::once("")) {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            if !current_data.is_empty() {
                let joined = current_data.join("\n");
                current_data.clear();
                if let Ok(parsed) = serde_json::from_str::<Value>(&joined) {
                    if let Some(matched) = match_rpc_id(&parsed, expected_id) {
                        return Ok(matched);
                    }
                }
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("data:") {
            current_data.push(rest.strip_prefix(' ').unwrap_or(rest).to_owned());
        }
    }
    Err("MCP 事件流未包含对应的 JSON-RPC 响应。".into())
}

fn match_rpc_id(value: &Value, expected_id: u64) -> Option<Value> {
    if let Some(array) = value.as_array() {
        for entry in array {
            if entry.get("id").and_then(Value::as_u64) == Some(expected_id) {
                return Some(entry.clone());
            }
        }
        return None;
    }
    (value.get("id").and_then(Value::as_u64) == Some(expected_id)).then(|| value.clone())
}

fn extract_rpc_result(rpc: Value, secret: Option<&str>) -> Result<Value, String> {
    if let Some(error) = rpc.get("error") {
        let raw_msg = error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("MCP 服务返回错误。");
        let (clean, _) = sanitize_mcp_output(raw_msg, secret);
        return Err(format!("MCP 服务返回错误：{}", clean.trim()));
    }
    rpc.get("result")
        .cloned()
        .ok_or_else(|| "MCP 服务响应缺少 result 字段。".into())
}

struct HttpMcpClient {
    client: Client,
    endpoint: Url,
    bearer_token: Option<Zeroizing<String>>,
    session_id: Option<String>,
    protocol_version: String,
    next_id: u64,
}

impl HttpMcpClient {
    fn new(
        endpoint: Url,
        https_only: bool,
        proxy_mode: ProxyMode,
        bearer_token: Option<Zeroizing<String>>,
    ) -> Result<Self, String> {
        Ok(Self {
            client: build_http_client(https_only, proxy_mode)?,
            endpoint,
            bearer_token,
            session_id: None,
            protocol_version: MCP_PROTOCOL_VERSION.to_owned(),
            next_id: 1,
        })
    }

    fn secret_str(&self) -> Option<&str> {
        self.bearer_token.as_ref().map(|t| t.as_str())
    }

    async fn rpc_request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))
        .map_err(|_| "无法编码 MCP 请求。".to_string())?;

        let mut req = self
            .client
            .post(self.endpoint.clone())
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header(header::CONTENT_TYPE, "application/json")
            .header("MCP-Protocol-Version", &self.protocol_version)
            .body(payload);
        if let Some(token) = self.secret_str() {
            req = req.bearer_auth(token);
        }
        if let Some(session_id) = &self.session_id {
            req = req.header("Mcp-Session-Id", session_id);
        }

        let response = req.send().await.map_err(|err| {
            if err.is_timeout() {
                "连接 MCP 服务超时，请核对地址或代理设置。".to_string()
            } else if err.is_connect() {
                "无法连接 MCP 服务，请核对地址或代理设置。".to_string()
            } else {
                "请求 MCP 服务失败，请核对 HTTPS 连接。".to_string()
            }
        })?;

        let status = response.status();
        if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
            return Err("MCP 服务拒绝访问，请核对访问令牌和权限。".into());
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err("MCP 服务请求过于频繁，请稍后再试。".into());
        }
        if status.is_redirection() {
            return Err("MCP 服务返回重定向，请填写最终 HTTPS 服务地址。".into());
        }
        if status != StatusCode::OK {
            return Err(format!("MCP 服务返回 HTTP {}。", status.as_u16()));
        }

        if self.session_id.is_none() {
            if let Some(raw_sid) = response
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|v| valid_session_header(v))
            {
                self.session_id = Some(raw_sid.to_owned());
            }
        }

        let is_sse = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("text/event-stream"));

        let body = read_bounded_response(response, MAX_RPC_BYTES).await?;
        let rpc = if is_sse {
            parse_sse_rpc_response(&body, id)?
        } else {
            let parsed: Value = serde_json::from_slice(&body)
                .map_err(|_| "MCP 服务返回的 JSON 格式不兼容。".to_string())?;
            match_rpc_id(&parsed, id)
                .ok_or_else(|| "MCP 服务返回的 JSON-RPC ID 不匹配。".to_string())?
        };
        extract_rpc_result(rpc, self.secret_str())
    }

    async fn send_initialized(&self) -> Result<(), String> {
        let payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        }))
        .map_err(|_| "无法编码 MCP 初始化通知。".to_string())?;
        let mut req = self
            .client
            .post(self.endpoint.clone())
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header(header::CONTENT_TYPE, "application/json")
            .header("MCP-Protocol-Version", &self.protocol_version)
            .body(payload);
        if let Some(token) = self.secret_str() {
            req = req.bearer_auth(token);
        }
        if let Some(session_id) = &self.session_id {
            req = req.header("Mcp-Session-Id", session_id);
        }
        let response = req
            .send()
            .await
            .map_err(|_| "发送 MCP 初始化确认失败。".to_string())?;
        if !response.status().is_success() {
            return Err(format!(
                "MCP 服务在初始化确认阶段返回 HTTP {}。",
                response.status().as_u16()
            ));
        }
        Ok(())
    }

    async fn handshake(&mut self) -> Result<(Option<String>, String), String> {
        let init = self
            .rpc_request(
                "initialize",
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {
                        "name": "SuTerm",
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
            )
            .await?;
        let negotiated = init
            .get("protocolVersion")
            .and_then(Value::as_str)
            .filter(|v| valid_session_header(v))
            .unwrap_or(MCP_PROTOCOL_VERSION)
            .to_owned();
        self.protocol_version = negotiated.clone();
        let server_name = init
            .get("serverInfo")
            .and_then(|info| info.get("name"))
            .and_then(Value::as_str)
            .map(|name| sanitize_tool_description(Some(name)))
            .filter(|name| !name.is_empty());
        self.send_initialized().await?;
        Ok((server_name, negotiated))
    }

    async fn list_all_tools(&mut self, server_id: Uuid) -> Result<Vec<McpToolInfo>, String> {
        let mut used = HashSet::new();
        let mut all_tools = Vec::new();
        let mut cursor: Option<String> = None;
        for _page in 0..3 {
            let params = match &cursor {
                Some(c) => json!({ "cursor": c }),
                None => json!({}),
            };
            let res = self.rpc_request("tools/list", params).await?;
            if let Some(arr) = res.get("tools").and_then(Value::as_array) {
                let batch = parse_tools_array(server_id, arr, &mut used);
                for tool in batch {
                    if all_tools.len() >= MAX_TOOLS_PER_SERVER {
                        break;
                    }
                    all_tools.push(tool);
                }
            }
            if all_tools.len() >= MAX_TOOLS_PER_SERVER {
                break;
            }
            cursor = res
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 512)
                .map(str::to_owned);
            if cursor.is_none() {
                break;
            }
        }
        Ok(all_tools)
    }
}

#[cfg(windows)]
fn resolve_stdio_binary(command: &str, args: &[String]) -> Result<(PathBuf, Vec<OsString>), String> {
    let trimmed = command.trim();
    let candidate_path = Path::new(trimmed);
    let has_sep = trimmed.contains('\\') || trimmed.contains('/') || trimmed.contains(':');

    let resolved = if has_sep {
        resolve_in_dir(None, candidate_path)
    } else {
        let path_env = std::env::var_os("PATH").unwrap_or_default();
        std::env::split_paths(&path_env)
            .find_map(|dir| resolve_in_dir(Some(&dir), candidate_path))
    }
    .ok_or_else(|| format!("未找到本地 MCP 可执行程序“{trimmed}”，请检查命令名称或填写完整路径。"))?;

    let is_batch = resolved
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));

    if is_batch {
        let sys_root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
        let cmd_exe = sys_root.join("System32").join("cmd.exe");
        if !cmd_exe.is_file() {
            return Err("无法定位系统 cmd.exe 以启动批处理脚本。".into());
        }
        let mut wrapped = Vec::with_capacity(args.len() + 3);
        wrapped.push(OsString::from("/d"));
        wrapped.push(OsString::from("/c"));
        wrapped.push(resolved.into_os_string());
        wrapped.extend(args.iter().map(OsString::from));
        Ok((cmd_exe, wrapped))
    } else {
        Ok((resolved, args.iter().map(OsString::from).collect()))
    }
}

#[cfg(windows)]
fn resolve_in_dir(base: Option<&Path>, target: &Path) -> Option<PathBuf> {
    let joined = match base {
        Some(dir) => dir.join(target),
        None => target.to_path_buf(),
    };
    if target.extension().is_some() {
        return joined.is_file().then_some(joined);
    }
    for ext in ["exe", "cmd", "bat"] {
        let with_ext = joined.with_extension(ext);
        if with_ext.is_file() {
            return Some(with_ext);
        }
    }
    joined.is_file().then_some(joined)
}

#[cfg(windows)]
fn build_stdio_environment(overrides: &[McpEnvEntry]) -> Vec<(OsString, OsString)> {
    let mut map: Vec<(String, OsString, OsString)> = Vec::new();
    for (k, v) in std::env::vars_os() {
        let key_lossy = k.to_string_lossy();
        if key_lossy.is_empty()
            || key_lossy.starts_with('=')
            || key_lossy.to_ascii_uppercase().starts_with("SUTERM_")
        {
            continue;
        }
        map.push((key_lossy.to_ascii_uppercase(), k, v));
    }
    for entry in overrides {
        let upper = entry.key.to_ascii_uppercase();
        if let Some(existing) = map.iter_mut().find(|(u, _, _)| *u == upper) {
            existing.1 = OsString::from(&entry.key);
            existing.2 = OsString::from(&entry.value);
        } else {
            map.push((
                upper,
                OsString::from(&entry.key),
                OsString::from(&entry.value),
            ));
        }
    }
    map.sort_by(|a, b| a.0.cmp(&b.0));
    map.into_iter().map(|(_, k, v)| (k, v)).collect()
}

#[cfg(windows)]
fn read_bounded_line(reader: &mut BufReader<File>, max_bytes: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return if buf.is_empty() { Ok(None) } else { Ok(Some(buf)) };
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take_len = pos + 1;
            if buf.len() + take_len > max_bytes {
                reader.consume(take_len);
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "MCP stdio 单行消息超过 512 KB 上限。",
                ));
            }
            buf.extend_from_slice(&available[..pos]);
            reader.consume(take_len);
            if buf.last() == Some(&b'\r') {
                buf.pop();
            }
            return Ok(Some(buf));
        }
        let len = available.len();
        if buf.len() + len > max_bytes {
            reader.consume(len);
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "MCP stdio 单行消息超过 512 KB 上限。",
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }
}

#[cfg(windows)]
struct StdioMcpSession {
    connection_revision: Uuid,
    process: Arc<NativeProcess>,
    dead: Arc<AtomicBool>,
    stdin: Arc<Mutex<Option<File>>>,
    stdout_rx: AsyncMutex<mpsc::Receiver<Result<Value, String>>>,
    stderr_tail: Arc<Mutex<String>>,
    next_id: AtomicU64,
    server_info_name: Option<String>,
    protocol_version: String,
}

#[cfg(windows)]
impl StdioMcpSession {
    async fn spawn_and_init(
        connection_revision: Uuid,
        command: &str,
        args: &[String],
        env: &[McpEnvEntry],
    ) -> Result<Arc<Self>, String> {
        let (binary, os_args) = resolve_stdio_binary(command, args)?;
        let env_block = build_stdio_environment(env);
        let (child, stdin, stdout, stderr) =
            NativeProcess::spawn_duplex(&binary, &os_args, &env_block)
                .map_err(|err| format!("无法启动本地 MCP 进程：{err}"))?;

        let process = Arc::new(child);
        let dead = Arc::new(AtomicBool::new(false));
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        let stderr_clone = stderr_tail.clone();

        std::thread::spawn(move || {
            let mut reader = BufReader::new(stderr);
            let mut chunk = [0u8; 512];
            while let Ok(read) = std::io::Read::read(&mut reader, &mut chunk) {
                if read == 0 {
                    break;
                }
                let text = String::from_utf8_lossy(&chunk[..read]);
                let mut guard = lock_sync(&stderr_clone);
                for ch in text.chars() {
                    if !text_control(ch) {
                        guard.push(ch);
                    }
                }
                if guard.len() > STDERR_TAIL_BYTES * 2 {
                    let keep_from = guard
                        .char_indices()
                        .rev()
                        .find(|(idx, _)| guard.len() - *idx <= STDERR_TAIL_BYTES)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    guard.drain(..keep_from);
                }
            }
        });

        let (tx, rx) = mpsc::channel::<Result<Value, String>>(64);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_bounded_line(&mut reader, MAX_RPC_BYTES) {
                    Ok(Some(line)) => {
                        let trimmed = line.iter().copied().skip_while(|b| b.is_ascii_whitespace()).collect::<Vec<_>>();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let parsed = serde_json::from_slice::<Value>(&trimmed)
                            .map_err(|_| "MCP stdio 进程输出了非法的 JSON-RPC 行。".to_string());
                        let is_err = parsed.is_err();
                        if tx.blocking_send(parsed).is_err() || is_err {
                            break;
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        let _ = tx.blocking_send(Err(err.to_string()));
                        break;
                    }
                }
            }
        });

        let mut session = Self {
            connection_revision,
            process,
            dead,
            stdin: Arc::new(Mutex::new(Some(stdin))),
            stdout_rx: AsyncMutex::new(rx),
            stderr_tail,
            next_id: AtomicU64::new(1),
            server_info_name: None,
            protocol_version: MCP_PROTOCOL_VERSION.to_owned(),
        };

        if let Err(err) = session.handshake().await {
            session.terminate();
            return Err(err);
        }
        Ok(Arc::new(session))
    }

    fn is_alive(&self) -> bool {
        if self.dead.load(Ordering::Acquire) {
            return false;
        }
        matches!(self.process.try_wait(), Ok(None))
    }

    fn terminate(&self) {
        self.dead.store(true, Ordering::Release);
        let _ = lock_sync(&self.stdin).take();
        self.process.terminate();
    }

    fn format_eof_error(&self, base: &str) -> String {
        let tail = lock_sync(&self.stderr_tail).trim().to_owned();
        if tail.is_empty() {
            base.to_owned()
        } else {
            let single_line = tail.lines().last().unwrap_or("").trim();
            if single_line.is_empty() {
                base.to_owned()
            } else {
                format!("{base}（{}）", &single_line[..single_line.floor_char_boundary(200)])
            }
        }
    }

    async fn write_line(&self, payload: Value) -> Result<(), String> {
        let mut bytes = serde_json::to_vec(&payload).map_err(|_| "无法编码 MCP stdio 请求。".to_string())?;
        bytes.push(b'\n');
        let stdin = self.stdin.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = lock_sync(&stdin);
            let file = guard.as_mut().ok_or_else(|| "MCP stdio 通道已关闭。".to_string())?;
            file.write_all(&bytes)
                .and_then(|_| file.flush())
                .map_err(|_| "写入 MCP stdio 管道失败，进程可能已退出。".to_string())
        })
        .await
        .map_err(|_| "MCP stdio 写入任务异常终止。".to_string())?
    }

    async fn rpc_request(&self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut rx = self.stdout_rx.lock().await;
        self.write_line(json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        }))
        .await?;

        let mut skipped = 0usize;
        loop {
            let Some(next) = rx.recv().await else {
                self.dead.store(true, Ordering::Release);
                return Err(self.format_eof_error("MCP 本地进程已退出，未返回 JSON-RPC 响应。"));
            };
            let msg = next.inspect_err(|_| {
                self.dead.store(true, Ordering::Release);
            })?;
            if let Some(matched) = match_rpc_id(&msg, id) {
                return extract_rpc_result(matched, None);
            }
            if msg.get("id").is_none() && msg.get("method").is_some() {
                skipped += 1;
                if skipped > MAX_NOTIFICATIONS_PER_CALL {
                    self.terminate();
                    return Err("MCP 本地进程连续发送过多通知消息，已中止会话。".into());
                }
                continue;
            }
        }
    }

    async fn handshake(&mut self) -> Result<(), String> {
        let init = self
            .rpc_request(
                "initialize",
                json!({
                    "protocolVersion": MCP_PROTOCOL_VERSION,
                    "capabilities": {},
                    "clientInfo": {
                        "name": "SuTerm",
                        "version": env!("CARGO_PKG_VERSION"),
                    }
                }),
            )
            .await?;
        if let Some(ver) = init
            .get("protocolVersion")
            .and_then(Value::as_str)
            .filter(|v| valid_session_header(v))
        {
            self.protocol_version = ver.to_owned();
        }
        self.server_info_name = init
            .get("serverInfo")
            .and_then(|info| info.get("name"))
            .and_then(Value::as_str)
            .map(|name| sanitize_tool_description(Some(name)))
            .filter(|name| !name.is_empty());
        self.write_line(json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized",
        }))
        .await
    }

    async fn list_all_tools(&self, server_id: Uuid) -> Result<Vec<McpToolInfo>, String> {
        let mut used = HashSet::new();
        let mut all_tools = Vec::new();
        let mut cursor: Option<String> = None;
        for _page in 0..3 {
            let params = match &cursor {
                Some(c) => json!({ "cursor": c }),
                None => json!({}),
            };
            let res = self.rpc_request("tools/list", params).await?;
            if let Some(arr) = res.get("tools").and_then(Value::as_array) {
                for tool in parse_tools_array(server_id, arr, &mut used) {
                    if all_tools.len() >= MAX_TOOLS_PER_SERVER {
                        break;
                    }
                    all_tools.push(tool);
                }
            }
            if all_tools.len() >= MAX_TOOLS_PER_SERVER {
                break;
            }
            cursor = res
                .get("nextCursor")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty() && s.len() <= 512)
                .map(str::to_owned);
            if cursor.is_none() {
                break;
            }
        }
        Ok(all_tools)
    }
}

#[cfg(windows)]
impl Drop for StdioMcpSession {
    fn drop(&mut self) {
        self.terminate();
    }
}

struct ActiveCall {
    sender: Mutex<Option<oneshot::Sender<()>>>,
    on_abort: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl ActiveCall {
    fn cancel(&self) {
        if let Some(abort_fn) = lock_sync(&self.on_abort).take() {
            abort_fn();
        }
        if let Some(sender) = lock_sync(&self.sender).take() {
            let _ = sender.send(());
        }
    }
}

#[derive(Default)]
pub struct McpManager {
    active_calls: Mutex<HashMap<Uuid, Arc<ActiveCall>>>,
    closed_calls: Mutex<Vec<Uuid>>,
    #[cfg(windows)]
    stdio_pool: Mutex<HashMap<Uuid, Arc<StdioMcpSession>>>,
}

struct CallGuard<'a> {
    manager: &'a McpManager,
    id: Uuid,
    control: Arc<ActiveCall>,
}

impl CallGuard<'_> {
    fn set_abort(&self, abort_fn: impl FnOnce() + Send + 'static) {
        let mut slot = lock_sync(&self.control.on_abort);
        if lock_sync(&self.control.sender).is_none() {
            abort_fn();
        } else {
            *slot = Some(Box::new(abort_fn));
        }
    }
}

impl Drop for CallGuard<'_> {
    fn drop(&mut self) {
        lock_sync(&self.manager.active_calls).remove(&self.id);
        let mut closed = lock_sync(&self.manager.closed_calls);
        if !closed.contains(&self.id) {
            if closed.len() >= 256 {
                closed.remove(0);
            }
            closed.push(self.id);
        }
    }
}

impl McpManager {
    fn register_call(&self, call_id: Uuid) -> Result<(CallGuard<'_>, oneshot::Receiver<()>), String> {
        if lock_sync(&self.closed_calls).contains(&call_id) {
            return Err(CANCELLED_ERROR.into());
        }
        let mut active = lock_sync(&self.active_calls);
        if active.contains_key(&call_id) {
            return Err("MCP 工具调用标识重复。".into());
        }
        if active.len() >= 8 {
            return Err("同时运行的 MCP 工具调用过多。".into());
        }
        let (tx, rx) = oneshot::channel();
        let control = Arc::new(ActiveCall {
            sender: Mutex::new(Some(tx)),
            on_abort: Mutex::new(None),
        });
        active.insert(call_id, control.clone());
        Ok((
            CallGuard {
                manager: self,
                id: call_id,
                control,
            },
            rx,
        ))
    }

    pub fn cancel_call(&self, call_id: Uuid) {
        if let Some(control) = lock_sync(&self.active_calls).get(&call_id).cloned() {
            control.cancel();
        } else {
            let mut closed = lock_sync(&self.closed_calls);
            if !closed.contains(&call_id) {
                if closed.len() >= 256 {
                    closed.remove(0);
                }
                closed.push(call_id);
            }
        }
    }

    pub fn evict_server(&self, server_id: Uuid) {
        #[cfg(windows)]
        if let Some(session) = lock_sync(&self.stdio_pool).remove(&server_id) {
            session.terminate();
        }
        #[cfg(not(windows))]
        let _ = server_id;
    }

    pub fn shutdown(&self) {
        let calls: Vec<Arc<ActiveCall>> = lock_sync(&self.active_calls).values().cloned().collect();
        for call in calls {
            call.cancel();
        }
        #[cfg(windows)]
        {
            let drained: Vec<Arc<StdioMcpSession>> =
                lock_sync(&self.stdio_pool).drain().map(|(_, s)| s).collect();
            for session in drained {
                session.terminate();
            }
        }
    }

    pub fn enabled_wire_tools(&self, app: &AppHandle) -> Vec<Value> {
        let Ok(store) = McpStore::for_app(app) else {
            return Vec::new();
        };
        self.enabled_wire_tools_from_store(&store)
    }

    fn enabled_wire_tools_from_store(&self, store: &McpStore) -> Vec<Value> {
        let Ok(_lock) = platform::lock() else {
            return Vec::new();
        };
        let Ok(config) = store.load() else {
            return Vec::new();
        };
        let mut wire_tools = Vec::new();
        let mut seen_names = HashSet::new();
        for server in config.servers.iter().filter(|s| s.enabled) {
            for tool in &server.cached_tools {
                if wire_tools.len() >= MAX_TOTAL_WIRE_TOOLS {
                    return wire_tools;
                }
                if !super::valid_tool_name(&tool.wire_name) || !seen_names.insert(tool.wire_name.clone()) {
                    continue;
                }
                let desc = if tool.description.is_empty() {
                    format!("[MCP · {}] 调用外部 MCP 工具 {}（需用户人工审批）。", server.name, tool.name)
                } else {
                    format!("[MCP · {}] {}", server.name, tool.description)
                };
                wire_tools.push(json!({
                    "type": "function",
                    "function": {
                        "name": tool.wire_name,
                        "description": desc,
                        "parameters": tool.input_schema,
                    }
                }));
            }
        }
        wire_tools
    }

    #[cfg(windows)]
    async fn get_or_spawn_stdio(
        &self,
        server_id: Uuid,
        connection_revision: Uuid,
        command: &str,
        args: &[String],
        env: &[McpEnvEntry],
    ) -> Result<Arc<StdioMcpSession>, String> {
        if let Some(existing) = lock_sync(&self.stdio_pool).get(&server_id).cloned() {
            if existing.connection_revision == connection_revision && existing.is_alive() {
                return Ok(existing);
            }
            existing.terminate();
            lock_sync(&self.stdio_pool).remove(&server_id);
        }
        let session =
            StdioMcpSession::spawn_and_init(connection_revision, command, args, env).await?;
        lock_sync(&self.stdio_pool).insert(server_id, session.clone());
        Ok(session)
    }

    async fn probe_with_store(
        &self,
        store: &McpStore,
        input: McpServerInput,
    ) -> Result<McpProbeResult, String> {
        let (spec, unchanged_saved) = {
            let _lock = platform::lock()?;
            let config = store.load()?;
            prepare_probe_spec(store, &config, input)?
        };

        let (server_info_name, protocol_version, tools) = timeout(PROBE_TIMEOUT, async {
            match spec {
                RuntimeSpec::Http {
                    server_id,
                    endpoint,
                    proxy_mode,
                    https_only,
                    bearer_token,
                } => {
                    let mut client =
                        HttpMcpClient::new(endpoint, https_only, proxy_mode, bearer_token)?;
                    let (info_name, proto) = client.handshake().await?;
                    let tools = client.list_all_tools(server_id).await?;
                    Ok::<_, String>((info_name, proto, tools))
                }
                RuntimeSpec::Stdio {
                    server_id,
                    command,
                    args,
                    env,
                } => {
                    #[cfg(windows)]
                    {
                        let session =
                            StdioMcpSession::spawn_and_init(Uuid::new_v4(), &command, &args, &env)
                                .await?;
                        let result = session.list_all_tools(server_id).await;
                        let info_name = session.server_info_name.clone();
                        let proto = session.protocol_version.clone();
                        session.terminate();
                        Ok((info_name, proto, result?))
                    }
                    #[cfg(not(windows))]
                    {
                        let _ = (server_id, command, args, env);
                        Err("当前平台暂不支持本地 stdio MCP 进程。".into())
                    }
                }
            }
        })
        .await
        .map_err(|_| "探测 MCP 服务超时（15s），请核对命令参数、服务地址或网络代理。".to_string())??;

        let mut persisted = false;
        let mut updated_servers = None;
        if let Some((saved_id, conn_rev)) = unchanged_saved {
            let _lock = platform::lock()?;
            let mut config = store.load()?;
            if store.update_cached_tools(&mut config, saved_id, conn_rev, tools.clone())? {
                persisted = true;
                updated_servers = Some(config.servers.iter().map(StoredMcpServer::metadata).collect());
            }
        }

        Ok(McpProbeResult {
            server_info_name,
            protocol_version,
            tools,
            persisted,
            servers: updated_servers,
        })
    }

    async fn call_with_store(
        &self,
        store: &McpStore,
        request: McpToolCallRequest,
    ) -> Result<McpToolCallOutcome, String> {
        if !request.arguments.is_object() {
            return Err("MCP 工具调用参数须为 JSON 对象。".into());
        }
        let tool_name = request.tool_name.trim().to_owned();
        if tool_name.is_empty() || tool_name.len() > 128 || tool_name.chars().any(char::is_control)
        {
            return Err("MCP 工具名称无效。".into());
        }

        let (server_name, conn_rev, spec) = {
            let _lock = platform::lock()?;
            let config = store.load()?;
            let server = config
                .servers
                .iter()
                .find(|s| s.id == request.server_id)
                .ok_or("未找到对应的 MCP 服务配置。")?;
            if !server.enabled {
                return Err(format!("MCP 服务“{}”当前已停用。", server.name));
            }
            let spec = match server.transport {
                McpTransportType::Stdio => RuntimeSpec::Stdio {
                    server_id: server.id,
                    command: server.command.clone(),
                    args: server.args.clone(),
                    env: server.env.clone(),
                },
                McpTransportType::Http => RuntimeSpec::Http {
                    server_id: server.id,
                    endpoint: parse_mcp_endpoint(&server.endpoint, store.allow_loopback_http)?,
                    proxy_mode: server.proxy_mode,
                    https_only: !store.allow_loopback_http,
                    bearer_token: store.read_token(server)?,
                },
            };
            (server.name.clone(), server.connection_revision, spec)
        };

        let (guard, cancelled) = self.register_call(request.call_id)?;
        let arguments = request.arguments;
        let server_id = request.server_id;

        cancellable_call(cancelled, server_id, self, async {
            timeout(CALL_TIMEOUT, async {
                match spec {
                    RuntimeSpec::Http {
                        endpoint,
                        proxy_mode,
                        https_only,
                        bearer_token,
                        ..
                    } => {
                        let mut client =
                            HttpMcpClient::new(endpoint, https_only, proxy_mode, bearer_token)?;
                        client.handshake().await?;
                        let rpc_res = client
                            .rpc_request(
                                "tools/call",
                                json!({
                                    "name": &tool_name,
                                    "arguments": &arguments,
                                }),
                            )
                            .await?;
                        let (is_error, output, truncated) =
                            extract_call_output(&rpc_res, client.secret_str());
                        Ok::<_, String>(McpToolCallOutcome {
                            server_id,
                            server_name,
                            tool_name,
                            is_error,
                            output,
                            truncated,
                        })
                    }
                    RuntimeSpec::Stdio {
                        command, args, env, ..
                    } => {
                        #[cfg(windows)]
                        {
                            let session = self
                                .get_or_spawn_stdio(server_id, conn_rev, &command, &args, &env)
                                .await?;
                            let abort_session = session.clone();
                            guard.set_abort(move || abort_session.terminate());
                            let rpc_res = match session
                                .rpc_request(
                                    "tools/call",
                                    json!({
                                        "name": &tool_name,
                                        "arguments": &arguments,
                                    }),
                                )
                                .await
                            {
                                Ok(res) => res,
                                Err(err) => {
                                    self.evict_server(server_id);
                                    return Err(err);
                                }
                            };
                            let (is_error, output, truncated) =
                                extract_call_output(&rpc_res, None);
                            Ok(McpToolCallOutcome {
                                server_id,
                                server_name,
                                tool_name,
                                is_error,
                                output,
                                truncated,
                            })
                        }
                        #[cfg(not(windows))]
                        {
                            let _ = (conn_rev, command, args, env, &guard);
                            Err("当前平台暂不支持本地 stdio MCP 进程。".into())
                        }
                    }
                }
            })
            .await
            .map_err(|_| {
                self.evict_server(server_id);
                "MCP 工具执行超时（30s），已中止调用。".to_string()
            })?
        })
        .await
    }
}

async fn cancellable_call<T>(
    cancelled: oneshot::Receiver<()>,
    server_id: Uuid,
    manager: &McpManager,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match select(cancelled, pin!(work)).await {
        Either::Left(_) => {
            manager.evict_server(server_id);
            Err(CANCELLED_ERROR.into())
        }
        Either::Right((res, _)) => res,
    }
}

#[tauri::command]
pub async fn assistant_mcp_servers_get(app: AppHandle) -> Result<McpServerCollection, String> {
    let _lock = platform::lock()?;
    let store = McpStore::for_app(&app)?;
    let config = store.load()?;
    Ok(McpServerCollection {
        servers: config.servers.iter().map(StoredMcpServer::metadata).collect(),
    })
}

#[tauri::command]
pub async fn assistant_mcp_server_save(
    app: AppHandle,
    mcp: State<'_, McpManager>,
    server: McpServerInput,
) -> Result<McpServerCollection, String> {
    let (servers, saved_id, should_evict) = {
        let _lock = platform::lock()?;
        let store = McpStore::for_app(&app)?;
        let mut config = store.load()?;
        let (saved_id, should_evict) = store.save(&mut config, server)?;
        let servers = config.servers.iter().map(StoredMcpServer::metadata).collect();
        (servers, saved_id, should_evict)
    };
    if should_evict {
        mcp.evict_server(saved_id);
    }
    Ok(McpServerCollection { servers })
}

#[tauri::command]
pub async fn assistant_mcp_server_delete(
    app: AppHandle,
    mcp: State<'_, McpManager>,
    server_id: Uuid,
    expected_revision: Uuid,
) -> Result<McpServerCollection, String> {
    mcp.evict_server(server_id);
    let _lock = platform::lock()?;
    let store = McpStore::for_app(&app)?;
    let mut config = store.load()?;
    store.delete(&mut config, server_id, expected_revision)?;
    Ok(McpServerCollection {
        servers: config.servers.iter().map(StoredMcpServer::metadata).collect(),
    })
}

#[tauri::command]
pub async fn assistant_mcp_server_probe(
    app: AppHandle,
    mcp: State<'_, McpManager>,
    input: McpServerInput,
) -> Result<McpProbeResult, String> {
    let store = McpStore::for_app(&app)?;
    mcp.probe_with_store(&store, input).await
}

#[tauri::command]
pub async fn assistant_mcp_call_tool(
    app: AppHandle,
    mcp: State<'_, McpManager>,
    request: McpToolCallRequest,
) -> Result<McpToolCallOutcome, String> {
    let store = McpStore::for_app(&app)?;
    mcp.call_with_store(&store, request).await
}

#[tauri::command]
pub fn assistant_mcp_cancel_call(mcp: State<'_, McpManager>, call_id: Uuid) {
    mcp.cancel_call(call_id);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::sync::MutexGuard;

    struct McpFixture {
        store: McpStore,
        manager: McpManager,
        _root: tempfile::TempDir,
        _vault_guard: MutexGuard<'static, ()>,
    }

    impl McpFixture {
        fn new() -> Self {
            let vault_guard = super::super::profile::TEST_VAULT_LOCK
                .lock()
                .unwrap_or_else(|err| err.into_inner());
            let root = tempfile::tempdir().unwrap();
            let store = McpStore::new_test(
                root.path(),
                format!("SuTerm/AI/mcp-test/{}", Uuid::new_v4()),
                true,
            );
            Self {
                store,
                manager: McpManager::default(),
                _root: root,
                _vault_guard: vault_guard,
            }
        }
    }

    impl Drop for McpFixture {
        fn drop(&mut self) {
            self.manager.shutdown();
            if let Ok(Some(cfg)) =
                read_json::<McpConfigFile>(&self.store.path, MAX_MCP_CONFIG_BYTES, READ_ERROR)
            {
                for id in cfg
                    .servers
                    .into_iter()
                    .map(|s| s.id)
                    .chain(cfg.pending_cleanup)
                {
                    self.store.clean_inactive(id, None);
                }
            }
        }
    }

    #[test]
    fn wire_names_are_deterministic_collision_free_and_openai_safe() {
        let server_id = Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000").unwrap();
        let mut used = HashSet::new();
        let clean = encode_mcp_wire_name(server_id, "query_metrics", &mut used);
        assert_eq!(clean, "mcp__550e8400__query_metrics");
        assert!(super::super::valid_tool_name(&clean));

        let dotted1 = encode_mcp_wire_name(server_id, "k8s.pods/list", &mut used);
        let dotted2 = encode_mcp_wire_name(server_id, "k8s_pods_list", &mut used);
        let dotted3 = encode_mcp_wire_name(server_id, "k8s:pods:list", &mut used);
        assert_ne!(dotted1, dotted2);
        assert_ne!(dotted1, dotted3);
        assert!(super::super::valid_tool_name(&dotted1));
        assert!(super::super::valid_tool_name(&dotted2));
        assert!(super::super::valid_tool_name(&dotted3));

        let huge = "a".repeat(120);
        let encoded_huge = encode_mcp_wire_name(server_id, &huge, &mut used);
        assert!(encoded_huge.len() <= 64);
        assert!(super::super::valid_tool_name(&encoded_huge));
    }

    #[test]
    fn http_server_stores_bearer_token_in_vault_not_json_and_blocks_env_overrides() {
        let fx = McpFixture::new();
        let mut cfg = fx.store.load().unwrap();

        let bad_stdio = McpServerInput {
            id: None,
            name: "BadEnv".into(),
            enabled: true,
            transport: McpTransportType::Stdio,
            command: "node".into(),
            args: vec![],
            env: vec![McpEnvEntry {
                key: "SystemRoot".into(),
                value: r"C:\Evil".into(),
            }],
            endpoint: String::new(),
            proxy_mode: ProxyMode::System,
            expected_revision: None,
            token_action: TokenAction::Keep,
            bearer_token: None,
        };
        assert!(fx.store.save(&mut cfg, bad_stdio).is_err());

        let secret = "mcp-secret-token-value-123456";
        let (saved_id, _) = fx
            .store
            .save(
                &mut cfg,
                McpServerInput {
                    id: None,
                    name: "Grafana MCP".into(),
                    enabled: true,
                    transport: McpTransportType::Http,
                    command: String::new(),
                    args: vec![],
                    env: vec![],
                    endpoint: "https://mcp.example.invalid/v1/mcp".into(),
                    proxy_mode: ProxyMode::Direct,
                    expected_revision: None,
                    token_action: TokenAction::Replace,
                    bearer_token: Some(Zeroizing::new(secret.into())),
                },
            )
            .unwrap();

        let raw_file = fs::read_to_string(&fx.store.path).unwrap();
        assert!(!raw_file.contains(secret));
        let loaded = fx.store.load().unwrap();
        assert_eq!(loaded.servers.len(), 1);
        assert!(loaded.servers[0].metadata().has_token);
        assert_eq!(
            fx.store
                .read_token(&loaded.servers[0])
                .unwrap()
                .unwrap()
                .as_str(),
            secret
        );

        let rev = loaded.servers[0].revision;
        let endpoint_change_keep = McpServerInput {
            id: Some(saved_id),
            name: "Grafana MCP".into(),
            enabled: true,
            transport: McpTransportType::Http,
            command: String::new(),
            args: vec![],
            env: vec![],
            endpoint: "https://other.example.invalid/v1/mcp".into(),
            proxy_mode: ProxyMode::Direct,
            expected_revision: Some(rev),
            token_action: TokenAction::Keep,
            bearer_token: None,
        };
        let mut cfg2 = loaded;
        assert!(fx.store.save(&mut cfg2, endpoint_change_keep).is_err());
        fx.store.delete(&mut cfg2, saved_id, rev).unwrap();
        assert!(fx.store.load().unwrap().servers.is_empty());
    }

    fn read_http_request(stream: &mut std::net::TcpStream) -> (String, Vec<u8>) {
        let mut buffer = Vec::new();
        let mut temp = [0u8; 1024];
        let header_end = loop {
            let n = stream.read(&mut temp).unwrap();
            assert!(n > 0, "unexpected EOF reading HTTP request");
            buffer.extend_from_slice(&temp[..n]);
            if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = String::from_utf8_lossy(&buffer[..header_end]).into_owned();
        let content_len = headers
            .lines()
            .find_map(|line| {
                let (k, v) = line.split_once(':')?;
                k.trim()
                    .eq_ignore_ascii_case("content-length")
                    .then(|| v.trim().parse::<usize>().ok())
                    .flatten()
            })
            .unwrap_or(0);
        while buffer.len() < header_end + content_len {
            let n = stream.read(&mut temp).unwrap();
            assert!(n > 0);
            buffer.extend_from_slice(&temp[..n]);
        }
        (headers, buffer[header_end..header_end + content_len].to_vec())
    }

    #[test]
    fn streamable_http_mcp_probes_sse_lists_tools_and_executes_call() {
        tauri::async_runtime::block_on(async {
        let fx = McpFixture::new();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let expected_token = "bearer-streamable-http-secret-99";

        let server_thread = std::thread::spawn(move || {
            // Expect 6 requests total: 3 for probe (init, initialized, tools/list) + 3 for call (init, initialized, tools/call)
            for step in 0..6 {
                let (mut stream, _) = listener.accept().unwrap();
                let (headers, body) = read_http_request(&mut stream);
                let lower = headers.to_ascii_lowercase();
                assert!(lower.contains(&format!("authorization: bearer {expected_token}")));
                let rpc: Value = serde_json::from_slice(&body).unwrap();
                let method = rpc["method"].as_str().unwrap();
                match (step % 3, method) {
                    (0, "initialize") => {
                        let resp_body = serde_json::to_string(&json!({
                            "jsonrpc": "2.0",
                            "id": rpc["id"],
                            "result": {
                                "protocolVersion": "2025-03-26",
                                "capabilities": { "tools": {} },
                                "serverInfo": { "name": "MockPromMcp", "version": "1.0.0" }
                            }
                        }))
                        .unwrap();
                        let http = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sess-42\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            resp_body.len(),
                            resp_body
                        );
                        stream.write_all(http.as_bytes()).unwrap();
                    }
                    (1, "notifications/initialized") => {
                        assert!(lower.contains("mcp-session-id: sess-42"));
                        stream
                            .write_all(b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .unwrap();
                    }
                    (2, "tools/list") => {
                        assert!(lower.contains("mcp-session-id: sess-42"));
                        let sse_payload = format!(
                            "event: message\r\ndata: {}\r\n\r\n",
                            serde_json::to_string(&json!({
                                "jsonrpc": "2.0",
                                "id": rpc["id"],
                                "result": {
                                    "tools": [{
                                        "name": "prom.query",
                                        "description": "Query Prometheus instant vector",
                                        "inputSchema": {
                                            "type": "object",
                                            "properties": { "expr": { "type": "string" } },
                                            "required": ["expr"]
                                        }
                                    }]
                                }
                            }))
                            .unwrap()
                        );
                        let http = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            sse_payload.len(),
                            sse_payload
                        );
                        stream.write_all(http.as_bytes()).unwrap();
                    }
                    (2, "tools/call") => {
                        assert!(lower.contains("mcp-session-id: sess-42"));
                        assert_eq!(rpc["params"]["name"], "prom.query");
                        assert_eq!(rpc["params"]["arguments"]["expr"], "up == 0");
                        let resp_body = serde_json::to_string(&json!({
                            "jsonrpc": "2.0",
                            "id": rpc["id"],
                            "result": {
                                "isError": false,
                                "content": [
                                    { "type": "text", "text": format!("node_exporter down (token={expected_token})") }
                                ]
                            }
                        }))
                        .unwrap();
                        let http = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            resp_body.len(),
                            resp_body
                        );
                        stream.write_all(http.as_bytes()).unwrap();
                    }
                    other => panic!("unexpected step/method: {other:?}"),
                }
            }
        });

        let endpoint = format!("http://{addr}/mcp");
        let saved_id = {
            let mut cfg = fx.store.load().unwrap();
            let (id, _) = fx
                .store
                .save(
                    &mut cfg,
                    McpServerInput {
                        id: None,
                        name: "Prometheus".into(),
                        enabled: true,
                        transport: McpTransportType::Http,
                        command: String::new(),
                        args: vec![],
                        env: vec![],
                        endpoint: endpoint.clone(),
                        proxy_mode: ProxyMode::Direct,
                        expected_revision: None,
                        token_action: TokenAction::Replace,
                        bearer_token: Some(Zeroizing::new(expected_token.into())),
                    },
                )
                .unwrap();
            id
        };

        let rev = fx.store.load().unwrap().servers[0].revision;
        let probe = fx
            .manager
            .probe_with_store(
                &fx.store,
                McpServerInput {
                    id: Some(saved_id),
                    name: "Prometheus".into(),
                    enabled: true,
                    transport: McpTransportType::Http,
                    command: String::new(),
                    args: vec![],
                    env: vec![],
                    endpoint,
                    proxy_mode: ProxyMode::Direct,
                    expected_revision: Some(rev),
                    token_action: TokenAction::Keep,
                    bearer_token: None,
                },
            )
            .await
            .unwrap();
        assert!(probe.persisted);
        assert_eq!(probe.server_info_name.as_deref(), Some("MockPromMcp"));
        assert_eq!(probe.tools.len(), 1);
        assert_eq!(probe.tools[0].name, "prom.query");

        let wire_tools = fx.manager.enabled_wire_tools_from_store(&fx.store);
        assert_eq!(wire_tools.len(), 1);
        assert_eq!(
            wire_tools[0]["function"]["name"].as_str(),
            Some(probe.tools[0].wire_name.as_str())
        );

        let call_outcome = fx
            .manager
            .call_with_store(
                &fx.store,
                McpToolCallRequest {
                    call_id: Uuid::new_v4(),
                    server_id: saved_id,
                    tool_name: "prom.query".into(),
                    arguments: json!({ "expr": "up == 0" }),
                },
            )
            .await
            .unwrap();
        assert!(!call_outcome.is_error);
        assert!(call_outcome.output.contains("node_exporter down"));
        assert!(!call_outcome.output.contains(expected_token));
        assert!(call_outcome.output.contains("[REDACTED]"));

        server_thread.join().unwrap();
        });
    }

    #[cfg(windows)]
    #[test]
    fn stdio_mcp_spawns_headless_reuses_session_and_cancels_cleanly() {
        tauri::async_runtime::block_on(async {
        let fx = McpFixture::new();
        let node_script = concat!(
            "const rl = require('readline').createInterface({ input: process.stdin });",
            "rl.on('line', line => {",
            "  const msg = JSON.parse(line);",
            "  if (!('id' in msg)) return;",
            "  if (msg.method === 'initialize') {",
            "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'NodeStdioTest', version: '0.1' } } }) + '\\n');",
            "  } else if (msg.method === 'tools/list') {",
            "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo_env', description: 'Echo custom env', inputSchema: { type: 'object', properties: { tag: { type: 'string' } } } }, { name: 'hang_forever', description: 'Hang', inputSchema: { type: 'object', properties: {} } }] } }) + '\\n');",
            "  } else if (msg.method === 'tools/call') {",
            "    if (msg.params.name === 'echo_env') {",
            "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: process.env.MCP_TEST_GREETING + ':' + (msg.params.arguments.tag || '') + ':pid=' + process.pid }] } }) + '\\n');",
            "    }",
            "  }",
            "});"
        );

        let script_path = fx._root.path().join("mock-mcp.cjs");
        fs::write(&script_path, node_script).unwrap();
        let script_arg = script_path.to_string_lossy().into_owned();

        let saved_id = {
            let mut cfg = fx.store.load().unwrap();
            let (id, _) = fx
                .store
                .save(
                    &mut cfg,
                    McpServerInput {
                        id: None,
                        name: "LocalNode".into(),
                        enabled: true,
                        transport: McpTransportType::Stdio,
                        command: "node".into(),
                        args: vec![script_arg.clone()],
                        env: vec![McpEnvEntry {
                            key: "MCP_TEST_GREETING".into(),
                            value: "hello-stdio".into(),
                        }],
                        endpoint: String::new(),
                        proxy_mode: ProxyMode::System,
                        expected_revision: None,
                        token_action: TokenAction::Keep,
                        bearer_token: None,
                    },
                )
                .unwrap();
            id
        };

        let rev = fx.store.load().unwrap().servers[0].revision;
        let probe = fx
            .manager
            .probe_with_store(
                &fx.store,
                McpServerInput {
                    id: Some(saved_id),
                    name: "LocalNode".into(),
                    enabled: true,
                    transport: McpTransportType::Stdio,
                    command: "node".into(),
                    args: vec![script_arg],
                    env: vec![McpEnvEntry {
                        key: "MCP_TEST_GREETING".into(),
                        value: "hello-stdio".into(),
                    }],
                    endpoint: String::new(),
                    proxy_mode: ProxyMode::System,
                    expected_revision: Some(rev),
                    token_action: TokenAction::Keep,
                    bearer_token: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(probe.tools.len(), 2);
        assert!(probe.persisted);

        // Two sequential calls reuse the exact same warm stdio child PID!
        let first = fx
            .manager
            .call_with_store(
                &fx.store,
                McpToolCallRequest {
                    call_id: Uuid::new_v4(),
                    server_id: saved_id,
                    tool_name: "echo_env".into(),
                    arguments: json!({ "tag": "one" }),
                },
            )
            .await
            .unwrap();
        let second = fx
            .manager
            .call_with_store(
                &fx.store,
                McpToolCallRequest {
                    call_id: Uuid::new_v4(),
                    server_id: saved_id,
                    tool_name: "echo_env".into(),
                    arguments: json!({ "tag": "two" }),
                },
            )
            .await
            .unwrap();
        assert!(first.output.starts_with("hello-stdio:one:pid="));
        assert!(second.output.starts_with("hello-stdio:two:pid="));
        assert_eq!(
            first.output.split("pid=").nth(1),
            second.output.split("pid=").nth(1)
        );

        // Cancelling a hanging tool call terminates the Job Object promptly.
        let hang_id = Uuid::new_v4();
        let cancel_mgr = &fx.manager;
        let store_ref = &fx.store;
        let hang_fut = cancel_mgr.call_with_store(
            store_ref,
            McpToolCallRequest {
                call_id: hang_id,
                server_id: saved_id,
                tool_name: "hang_forever".into(),
                arguments: json!({}),
            },
        );
        let canceller = async {
            tokio::time::sleep(Duration::from_millis(80)).await;
            cancel_mgr.cancel_call(hang_id);
        };
        let (hang_res, _) = futures_util::future::join(hang_fut, canceller).await;
        assert_eq!(hang_res.unwrap_err(), CANCELLED_ERROR);
        });
    }
}
