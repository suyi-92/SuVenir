//! Bounded JSON storage for non-sensitive AI assistant user preferences (memory)
//! and custom `/` slash prompt templates. Uses size-capped reads, strict schema
//! validation, static secret-pattern rejection, and same-directory atomic replacement.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;
use uuid::Uuid;

const MEMORY_FILE_VERSION: u32 = 1;
const MAX_MEMORY_FILE_BYTES: u64 = 256 * 1024;
const MAX_MEMORY_ITEMS: usize = 20;
const MAX_MEMORY_ITEM_CHARS: usize = 240;
const MAX_CUSTOM_TEMPLATES: usize = 20;
const MAX_TEMPLATE_TITLE_CHARS: usize = 40;
const MAX_TEMPLATE_DESC_CHARS: usize = 80;
const MAX_TEMPLATE_PROMPT_CHARS: usize = 1200;

const BUILTIN_SLASH_COMMANDS: [&str; 6] = [
    "diagnose", "explain", "port", "disk", "systemd", "harden",
];

const READ_ERROR: &str = "无法读取已保存的长期偏好与快捷模板。";
const WRITE_ERROR: &str = "无法保存长期偏好与快捷模板。";
const SECRET_REJECT_ERROR: &str =
    "长期记忆与快捷模板仅用于保存非敏感运维偏好或指令提示，请勿填入密钥、令牌或密码。";

#[derive(Default, Clone)]
pub struct AssistantMemory(Arc<Mutex<MemoryState>>);

#[derive(Default)]
struct MemoryState {
    path: Option<PathBuf>,
    error: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserMemoryItem {
    pub id: String,
    pub content: String,
    pub enabled: bool,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomSlashTemplate {
    pub id: String,
    pub command: String,
    pub title: String,
    pub description: String,
    pub prompt: String,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySnapshot {
    pub memory_enabled: bool,
    pub memories: Vec<UserMemoryItem>,
    pub templates: Vec<CustomSlashTemplate>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredMemoryFile {
    version: u32,
    memory_enabled: bool,
    #[serde(default)]
    memories: Vec<UserMemoryItem>,
    #[serde(default)]
    templates: Vec<CustomSlashTemplate>,
}

impl Default for StoredMemoryFile {
    fn default() -> Self {
        Self {
            version: MEMORY_FILE_VERSION,
            memory_enabled: true,
            memories: Vec::new(),
            templates: Vec::new(),
        }
    }
}

impl StoredMemoryFile {
    fn snapshot(&self) -> MemorySnapshot {
        MemorySnapshot {
            memory_enabled: self.memory_enabled,
            memories: self.memories.clone(),
            templates: self.templates.clone(),
        }
    }

    fn valid(&self) -> bool {
        if self.version != MEMORY_FILE_VERSION
            || self.memories.len() > MAX_MEMORY_ITEMS
            || self.templates.len() > MAX_CUSTOM_TEMPLATES
        {
            return false;
        }
        let mut mem_ids = HashSet::new();
        let mut mem_contents = HashSet::new();
        for item in &self.memories {
            let trimmed = item.content.trim();
            let count = item.content.chars().count();
            if Uuid::parse_str(&item.id).is_err()
                || !mem_ids.insert(item.id.as_str())
                || trimmed.is_empty()
                || count == 0
                || count > MAX_MEMORY_ITEM_CHARS
                || item.content.chars().any(char::is_control)
                || contains_secret_like_pattern(&item.content)
                || !mem_contents.insert(trimmed.to_ascii_lowercase())
            {
                return false;
            }
        }
        let mut tpl_ids = HashSet::new();
        let mut tpl_cmds = HashSet::new();
        for tpl in &self.templates {
            let title_len = tpl.title.chars().count();
            let desc_len = tpl.description.chars().count();
            let prompt_len = tpl.prompt.chars().count();
            if Uuid::parse_str(&tpl.id).is_err()
                || !tpl_ids.insert(tpl.id.as_str())
                || !is_valid_slash_command(&tpl.command)
                || BUILTIN_SLASH_COMMANDS.contains(&tpl.command.as_str())
                || !tpl_cmds.insert(tpl.command.as_str())
                || tpl.title.trim().is_empty()
                || title_len == 0
                || title_len > MAX_TEMPLATE_TITLE_CHARS
                || tpl.title.chars().any(char::is_control)
                || desc_len > MAX_TEMPLATE_DESC_CHARS
                || tpl.description.chars().any(char::is_control)
                || tpl.prompt.trim().is_empty()
                || prompt_len == 0
                || prompt_len > MAX_TEMPLATE_PROMPT_CHARS
                || tpl
                    .prompt
                    .chars()
                    .any(|ch| ch != '\n' && ch != '\t' && ch.is_control())
                || contains_secret_like_pattern(&tpl.title)
                || contains_secret_like_pattern(&tpl.description)
                || contains_secret_like_pattern(&tpl.prompt)
            {
                return false;
            }
        }
        true
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveMemoryItemInput {
    #[serde(default)]
    pub id: Option<String>,
    pub content: String,
    pub enabled: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveSlashTemplateInput {
    #[serde(default)]
    pub id: Option<String>,
    pub command: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub prompt: String,
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn sanitize_single_line(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_space = false;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            if !out.is_empty() && !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    if prev_space {
        out.pop();
    }
    out
}

fn sanitize_multiline_prompt(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let cleaned: String = normalized
        .chars()
        .filter(|&ch| ch == '\n' || ch == '\t' || !ch.is_control())
        .collect();
    cleaned.trim().to_owned()
}

fn normalize_slash_command(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix('/').unwrap_or(trimmed);
    let lowered = stripped.to_ascii_lowercase();
    if !is_valid_slash_command(&lowered) {
        return Err(
            "快捷指令标识需以英文字母开头，仅含小写字母、数字、连字符或下划线（2–24 位）。"
                .into(),
        );
    }
    if BUILTIN_SLASH_COMMANDS.contains(&lowered.as_str()) {
        return Err("该指令标识已被内置快捷模板占用，请更换名称。".into());
    }
    Ok(lowered)
}

fn is_valid_slash_command(cmd: &str) -> bool {
    let bytes = cmd.as_bytes();
    if !(2..=24).contains(&bytes.len()) {
        return false;
    }
    if !bytes[0].is_ascii_lowercase() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

fn is_token_body_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn is_placeholder_secret_value(token: &str) -> bool {
    let trimmed = token.trim_matches(|c| matches!(c, '"' | '\'' | ',' | ';' | ')' | ']' | '}'));
    if trimmed.len() < 4 {
        return true;
    }
    if !trimmed.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return true;
    }
    if trimmed.starts_with('<')
        || trimmed.starts_with('$')
        || trimmed.starts_with('{')
        || trimmed.starts_with('%')
    {
        return true;
    }
    if trimmed
        .bytes()
        .all(|b| matches!(b, b'*' | b'x' | b'X' | b'.' | b'-' | b'_' | b'?'))
    {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "true"
            | "false"
            | "null"
            | "none"
            | "empty"
            | "unset"
            | "redacted"
            | "placeholder"
            | "your_api_key"
            | "your_password"
            | "your_token"
            | "your_secret"
            | "changeme"
            | "example"
    )
}

fn has_prefixed_token(
    bytes: &[u8],
    lower: &[u8],
    prefix_lower: &[u8],
    min_tail_len: usize,
    require_uppercase_prefix_and_alnum: bool,
) -> bool {
    let plen = prefix_lower.len();
    if bytes.len() < plen + min_tail_len {
        return false;
    }
    for idx in 0..=(bytes.len() - plen - min_tail_len) {
        if idx > 0 && bytes[idx - 1].is_ascii_alphanumeric() {
            continue;
        }
        if require_uppercase_prefix_and_alnum {
            if &bytes[idx..idx + plen] != b"AKIA" {
                continue;
            }
            let tail = &bytes[idx + plen..];
            let count = tail
                .iter()
                .take_while(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                .count();
            if count >= min_tail_len {
                return true;
            }
        } else {
            if &lower[idx..idx + plen] != prefix_lower {
                continue;
            }
            let tail = &bytes[idx + plen..];
            let count = tail.iter().take_while(|&&b| is_token_body_byte(b)).count();
            if count >= min_tail_len {
                return true;
            }
        }
    }
    false
}

pub fn contains_secret_like_pattern(text: &str) -> bool {
    if text.is_empty() {
        return false;
    }
    let lower_str = text.to_ascii_lowercase();
    if lower_str.contains("-----begin ") || lower_str.contains("private key") {
        return true;
    }

    let bytes = text.as_bytes();
    let lower = lower_str.as_bytes();

    // Common API key / token prefixes at non-alphanumeric word boundaries
    if has_prefixed_token(bytes, lower, b"sk-", 12, false)
        || has_prefixed_token(bytes, lower, b"ghp_", 8, false)
        || has_prefixed_token(bytes, lower, b"github_pat_", 8, false)
        || has_prefixed_token(bytes, lower, b"glpat-", 8, false)
        || has_prefixed_token(bytes, lower, b"xoxb-", 8, false)
        || has_prefixed_token(bytes, lower, b"akia", 12, true)
    {
        return true;
    }

    // `Bearer <token>` (>= 12 non-whitespace printable ASCII chars, non-placeholder)
    let bearer_kw = b"bearer";
    if bytes.len() > bearer_kw.len() + 12 {
        for idx in 0..=(bytes.len() - bearer_kw.len() - 1) {
            if idx > 0 && bytes[idx - 1].is_ascii_alphanumeric() {
                continue;
            }
            if &lower[idx..idx + bearer_kw.len()] != bearer_kw {
                continue;
            }
            let mut pos = idx + bearer_kw.len();
            let ws_start = pos;
            while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t') {
                pos += 1;
            }
            if pos == ws_start || pos >= bytes.len() {
                continue;
            }
            let rest = &text[pos..];
            let token_end = rest
                .find(|c: char| {
                    !c.is_ascii()
                        || c.is_whitespace()
                        || matches!(c, '"' | '\'' | ',' | ';' | ')' | ']' | '}')
                })
                .unwrap_or(rest.len());
            let candidate = &rest[..token_end];
            if candidate.len() >= 12 && !is_placeholder_secret_value(candidate) {
                return true;
            }
        }
    }

    // Explicit credential assignments or headers: `<key>=<val>` or `<key>: <val>`
    const CREDENTIAL_KEYS: [&[u8]; 6] = [
        b"api_key",
        b"apikey",
        b"password",
        b"passwd",
        b"secret",
        b"access_token",
    ];
    for key in CREDENTIAL_KEYS {
        let klen = key.len();
        if bytes.len() <= klen + 1 {
            continue;
        }
        for idx in 0..=(bytes.len() - klen - 1) {
            if idx > 0 && bytes[idx - 1].is_ascii_alphanumeric() {
                continue;
            }
            if &lower[idx..idx + klen] != key {
                continue;
            }
            let mut pos = idx + klen;
            if pos < bytes.len() && matches!(bytes[pos], b'"' | b'\'') {
                pos += 1;
            }
            let mut sep_spaces = 0usize;
            while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t') && sep_spaces < 2 {
                pos += 1;
                sep_spaces += 1;
            }
            if pos >= bytes.len() || !matches!(bytes[pos], b'=' | b':') {
                continue;
            }
            pos += 1;
            let mut val_spaces = 0usize;
            while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t') && val_spaces < 4 {
                pos += 1;
                val_spaces += 1;
            }
            if pos >= bytes.len() {
                continue;
            }
            let rest = &text[pos..];
            let unquoted =
                if let Some(quote) = rest.chars().next().filter(|&c| c == '"' || c == '\'') {
                    let inner = &rest[quote.len_utf8()..];
                    let end = inner
                        .find(|c: char| c == quote || c == '\n' || c == '\r')
                        .unwrap_or(inner.len());
                    inner[..end].trim_start_matches([' ', '\t'])
                } else {
                    rest
                };
            if unquoted.starts_with(['<', '$', '{', '%']) {
                continue;
            }
            let ascii_prefix_len = unquoted
                .bytes()
                .take_while(|&b| {
                    (0x21..=0x7e).contains(&b)
                        && !matches!(b, b'"' | b'\'' | b',' | b';' | b')' | b']' | b'}')
                })
                .count();
            let ascii_prefix = &unquoted[..ascii_prefix_len];
            if ascii_prefix.len() >= 4 && !is_placeholder_secret_value(ascii_prefix) {
                return true;
            }
        }
    }

    false
}

fn read_memory_file(path: &Path) -> Result<StoredMemoryFile, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(StoredMemoryFile::default());
        }
        Err(_) => return Err(READ_ERROR.into()),
    };
    let mut body = Vec::new();
    file.take(MAX_MEMORY_FILE_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|_| READ_ERROR.to_string())?;
    if body.len() as u64 > MAX_MEMORY_FILE_BYTES {
        return Err(READ_ERROR.into());
    }
    let parsed: StoredMemoryFile =
        serde_json::from_slice(&body).map_err(|_| READ_ERROR.to_string())?;
    if !parsed.valid() {
        return Err(READ_ERROR.into());
    }
    Ok(parsed)
}

fn write_memory_file(path: &Path, data: &StoredMemoryFile) -> Result<(), String> {
    let parent = path.parent().ok_or(WRITE_ERROR)?;
    let body = serde_json::to_vec_pretty(data).map_err(|_| WRITE_ERROR.to_string())?;
    if body.len() as u64 > MAX_MEMORY_FILE_BYTES {
        return Err("长期偏好与快捷模板数据超过 256 KiB 上限。".into());
    }
    fs::create_dir_all(parent).map_err(|_| WRITE_ERROR.to_string())?;
    let mut stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_ERROR.to_string())?;
    stage
        .write_all(&body)
        .map_err(|_| WRITE_ERROR.to_string())?;
    stage
        .as_file()
        .sync_all()
        .map_err(|_| WRITE_ERROR.to_string())?;
    persist_temp_file(stage, path)
}

#[cfg(windows)]
fn persist_temp_file(stage: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        },
    };
    let stage = stage.into_temp_path();
    let source: Vec<u16> = stage.as_os_str().encode_wide().chain([0]).collect();
    let destination: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    unsafe {
        MoveFileExW(
            PCWSTR(source.as_ptr()),
            PCWSTR(destination.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|_| WRITE_ERROR.into())
}

#[cfg(not(windows))]
fn persist_temp_file(stage: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    stage
        .persist(path)
        .map(|_| ())
        .map_err(|_| WRITE_ERROR.into())
}

impl AssistantMemory {
    pub fn configure(&self, path: Result<PathBuf, String>) {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match path {
            Ok(resolved) => {
                guard.path = Some(resolved);
                guard.error.clear();
            }
            Err(err) => {
                guard.path = None;
                guard.error = if err.is_empty() {
                    "无法定位长期偏好配置目录。".into()
                } else {
                    err
                };
            }
        }
    }

    fn with_path<T>(&self, f: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(path) = guard.path.as_deref() else {
            return Err(if guard.error.is_empty() {
                "长期偏好存储尚未初始化。".into()
            } else {
                guard.error.clone()
            });
        };
        f(path)
    }

    pub fn get(&self) -> Result<MemorySnapshot, String> {
        self.with_path(|path| read_memory_file(path).map(|file| file.snapshot()))
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<MemorySnapshot, String> {
        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            if file.memory_enabled != enabled {
                file.memory_enabled = enabled;
                write_memory_file(path, &file)?;
            }
            Ok(file.snapshot())
        })
    }

    pub fn save_item(&self, input: SaveMemoryItemInput) -> Result<MemorySnapshot, String> {
        let content = sanitize_single_line(&input.content);
        let char_count = content.chars().count();
        if char_count == 0 {
            return Err("请输入运维偏好内容。".into());
        }
        if char_count > MAX_MEMORY_ITEM_CHARS {
            return Err("单条运维偏好不能超过 240 个字符。".into());
        }
        if contains_secret_like_pattern(&content) {
            return Err(SECRET_REJECT_ERROR.into());
        }

        let target_id = match input.id.as_deref().map(str::trim) {
            Some("") | None => None,
            Some(raw) => {
                let parsed = Uuid::parse_str(raw).map_err(|_| "运维偏好条目 ID 无效。")?;
                Some(parsed.to_string())
            }
        };

        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            if target_id.is_none() && file.memories.len() >= MAX_MEMORY_ITEMS {
                return Err("长期运维偏好最多保存 20 条，请先删除不再需要的条目。".into());
            }
            if file.memories.iter().any(|existing| {
                target_id.as_deref() != Some(existing.id.as_str())
                    && existing.content.trim().eq_ignore_ascii_case(content.trim())
            }) {
                return Err("该运维偏好已存在。".into());
            }

            let now = now_millis();
            if let Some(id) = target_id {
                let Some(slot) = file.memories.iter_mut().find(|item| item.id == id) else {
                    return Err("未找到要修改的运维偏好条目。".into());
                };
                slot.content = content;
                slot.enabled = input.enabled;
                slot.updated_at = now;
            } else {
                file.memories.push(UserMemoryItem {
                    id: Uuid::new_v4().to_string(),
                    content,
                    enabled: input.enabled,
                    updated_at: now,
                });
            }
            write_memory_file(path, &file)?;
            Ok(file.snapshot())
        })
    }

    pub fn delete_item(&self, id: &str) -> Result<MemorySnapshot, String> {
        let trimmed = id.trim();
        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            let before = file.memories.len();
            file.memories.retain(|item| item.id != trimmed);
            if file.memories.len() != before {
                write_memory_file(path, &file)?;
            }
            Ok(file.snapshot())
        })
    }

    pub fn clear_items(&self) -> Result<MemorySnapshot, String> {
        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            if !file.memories.is_empty() {
                file.memories.clear();
                write_memory_file(path, &file)?;
            }
            Ok(file.snapshot())
        })
    }

    pub fn save_slash_template(
        &self,
        input: SaveSlashTemplateInput,
    ) -> Result<MemorySnapshot, String> {
        let command = normalize_slash_command(&input.command)?;
        let title = sanitize_single_line(&input.title);
        let title_len = title.chars().count();
        if title_len == 0 {
            return Err("请输入快捷模板标题。".into());
        }
        if title_len > MAX_TEMPLATE_TITLE_CHARS {
            return Err("快捷模板标题不能超过 40 个字符。".into());
        }

        let description = sanitize_single_line(input.description.as_deref().unwrap_or_default());
        if description.chars().count() > MAX_TEMPLATE_DESC_CHARS {
            return Err("快捷模板说明不能超过 80 个字符。".into());
        }

        let prompt = sanitize_multiline_prompt(&input.prompt);
        let prompt_len = prompt.chars().count();
        if prompt_len == 0 {
            return Err("请输入快捷模板提示词内容。".into());
        }
        if prompt_len > MAX_TEMPLATE_PROMPT_CHARS {
            return Err("快捷模板提示词内容不能超过 1200 个字符。".into());
        }

        if contains_secret_like_pattern(&title)
            || contains_secret_like_pattern(&description)
            || contains_secret_like_pattern(&prompt)
        {
            return Err(SECRET_REJECT_ERROR.into());
        }

        let target_id = match input.id.as_deref().map(str::trim) {
            Some("") | None => None,
            Some(raw) => {
                let parsed = Uuid::parse_str(raw).map_err(|_| "快捷模板 ID 无效。")?;
                Some(parsed.to_string())
            }
        };

        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            if target_id.is_none() && file.templates.len() >= MAX_CUSTOM_TEMPLATES {
                return Err("自定义快捷模板最多保存 20 条，请先删除不再需要的模板。".into());
            }
            if file.templates.iter().any(|existing| {
                target_id.as_deref() != Some(existing.id.as_str()) && existing.command == command
            }) {
                return Err("已存在同名的自定义快捷指令。".into());
            }

            let now = now_millis();
            if let Some(id) = target_id {
                let Some(slot) = file.templates.iter_mut().find(|tpl| tpl.id == id) else {
                    return Err("未找到要修改的快捷模板。".into());
                };
                slot.command = command;
                slot.title = title;
                slot.description = description;
                slot.prompt = prompt;
                slot.updated_at = now;
            } else {
                file.templates.push(CustomSlashTemplate {
                    id: Uuid::new_v4().to_string(),
                    command,
                    title,
                    description,
                    prompt,
                    updated_at: now,
                });
            }
            write_memory_file(path, &file)?;
            Ok(file.snapshot())
        })
    }

    pub fn delete_slash_template(&self, id: &str) -> Result<MemorySnapshot, String> {
        let trimmed = id.trim();
        self.with_path(|path| {
            let mut file = read_memory_file(path)?;
            let before = file.templates.len();
            file.templates.retain(|tpl| tpl.id != trimmed);
            if file.templates.len() != before {
                write_memory_file(path, &file)?;
            }
            Ok(file.snapshot())
        })
    }
}

#[tauri::command]
pub fn assistant_memory_get(state: State<'_, AssistantMemory>) -> Result<MemorySnapshot, String> {
    state.get()
}

#[tauri::command]
pub fn assistant_memory_set_enabled(
    state: State<'_, AssistantMemory>,
    enabled: bool,
) -> Result<MemorySnapshot, String> {
    state.set_enabled(enabled)
}

#[tauri::command]
pub fn assistant_memory_save_item(
    state: State<'_, AssistantMemory>,
    input: SaveMemoryItemInput,
) -> Result<MemorySnapshot, String> {
    state.save_item(input)
}

#[tauri::command]
pub fn assistant_memory_delete_item(
    state: State<'_, AssistantMemory>,
    id: String,
) -> Result<MemorySnapshot, String> {
    state.delete_item(&id)
}

#[tauri::command]
pub fn assistant_memory_clear_items(
    state: State<'_, AssistantMemory>,
) -> Result<MemorySnapshot, String> {
    state.clear_items()
}

#[tauri::command]
pub fn assistant_slash_template_save(
    state: State<'_, AssistantMemory>,
    input: SaveSlashTemplateInput,
) -> Result<MemorySnapshot, String> {
    state.save_slash_template(input)
}

#[tauri::command]
pub fn assistant_slash_template_delete(
    state: State<'_, AssistantMemory>,
    id: String,
) -> Result<MemorySnapshot, String> {
    state.delete_slash_template(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_test_store() -> (AssistantMemory, tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("ai-assistant-memory-v1.json");
        let store = AssistantMemory::default();
        store.configure(Ok(path.clone()));
        (store, dir, path)
    }

    #[test]
    fn memory_crud_dedup_limits_and_disk_persistence() {
        let (store, _dir, path) = new_test_store();

        // Missing file returns default empty snapshot
        let initial = store.get().expect("initial snapshot");
        assert!(initial.memory_enabled);
        assert!(initial.memories.is_empty());
        assert!(initial.templates.is_empty());
        assert!(!path.exists());

        // Empty and > 240 char items are rejected
        assert_eq!(
            store
                .save_item(SaveMemoryItemInput {
                    id: None,
                    content: "  \r\n\t\x07 ".into(),
                    enabled: true,
                })
                .unwrap_err(),
            "请输入运维偏好内容。"
        );
        assert_eq!(
            store
                .save_item(SaveMemoryItemInput {
                    id: None,
                    content: "运".repeat(241),
                    enabled: true,
                })
                .unwrap_err(),
            "单条运维偏好不能超过 240 个字符。"
        );

        // Save sanitized single-line item
        let snap1 = store
            .save_item(SaveMemoryItemInput {
                id: None,
                content: "  目标生产服务器均为 Rocky Linux 9，\r\n给出命令时附带回滚步骤  ".into(),
                enabled: true,
            })
            .expect("save first item");
        assert_eq!(snap1.memories.len(), 1);
        assert_eq!(
            snap1.memories[0].content,
            "目标生产服务器均为 Rocky Linux 9， 给出命令时附带回滚步骤"
        );
        let first_id = snap1.memories[0].id.clone();

        // Case-insensitive ASCII duplicate check rejects duplicate
        assert_eq!(
            store
                .save_item(SaveMemoryItemInput {
                    id: None,
                    content: "目标生产服务器均为 rocky linux 9，\n给出命令时附带回滚步骤".into(),
                    enabled: false,
                })
                .unwrap_err(),
            "该运维偏好已存在。"
        );

        // Editing self with toggled enabled & updated text succeeds
        let snap2 = store
            .save_item(SaveMemoryItemInput {
                id: Some(first_id.clone()),
                content: "目标生产服务器均为 Rocky Linux 9，优先使用 systemctl 与 journalctl".into(),
                enabled: false,
            })
            .expect("update item");
        assert!(!snap2.memories[0].enabled);

        // Global toggle & reopen from disk preserves state
        store.set_enabled(false).expect("disable memory");
        let reopened = AssistantMemory::default();
        reopened.configure(Ok(path.clone()));
        let reloaded = reopened.get().expect("reloaded snapshot");
        assert!(!reloaded.memory_enabled);
        assert_eq!(reloaded.memories.len(), 1);
        assert_eq!(reloaded.memories[0].id, first_id);
        assert!(!reloaded.memories[0].enabled);

        // Enforce 20-item bound
        for idx in 1..MAX_MEMORY_ITEMS {
            store
                .save_item(SaveMemoryItemInput {
                    id: None,
                    content: format!("运维规范第 {idx} 条：变更前先备份原配置文件"),
                    enabled: true,
                })
                .expect("fill up to max");
        }
        assert_eq!(store.get().unwrap().memories.len(), MAX_MEMORY_ITEMS);
        assert!(store
            .save_item(SaveMemoryItemInput {
                id: None,
                content: "超出上限的第 21 条偏好".into(),
                enabled: true,
            })
            .unwrap_err()
            .contains("20"));

        // Delete single item & clear all items
        let after_del = store.delete_item(&first_id).expect("delete item");
        assert_eq!(after_del.memories.len(), MAX_MEMORY_ITEMS - 1);
        let cleared = store.clear_items().expect("clear items");
        assert!(cleared.memories.is_empty());
    }

    #[test]
    fn slash_template_normalization_reserved_conflict_and_duplicates() {
        let (store, _dir, path) = new_test_store();

        // Strips at most one leading `/` and lowercases
        let saved = store
            .save_slash_template(SaveSlashTemplateInput {
                id: None,
                command: "  /K8s-Pod_Check  ".into(),
                title: "  K8s Pod 排查\r\n ".into(),
                description: Some(" 核查 Pod 事件与重启日志 ".into()),
                prompt: "请排查当前命名空间异常 Pod：\r\n1. kubectl get pods\r\n2. kubectl describe pod".into(),
            })
            .expect("save slash template");
        assert_eq!(saved.templates.len(), 1);
        assert_eq!(saved.templates[0].command, "k8s-pod_check");
        assert_eq!(saved.templates[0].title, "K8s Pod 排查");
        assert_eq!(saved.templates[0].description, "核查 Pod 事件与重启日志");
        assert_eq!(
            saved.templates[0].prompt,
            "请排查当前命名空间异常 Pod：\n1. kubectl get pods\n2. kubectl describe pod"
        );

        // Built-in reserved names are strictly rejected (with or without `/`, any case)
        for builtin in ["/diagnose", "DIAGNOSE", "/port", "systemd", "harden", "explain", "disk"] {
            assert_eq!(
                store
                    .save_slash_template(SaveSlashTemplateInput {
                        id: None,
                        command: builtin.into(),
                        title: "冲突测试".into(),
                        description: None,
                        prompt: "测试提示词".into(),
                    })
                    .unwrap_err(),
                "该指令标识已被内置快捷模板占用，请更换名称。"
            );
        }

        // Duplicate custom command is rejected
        assert_eq!(
            store
                .save_slash_template(SaveSlashTemplateInput {
                    id: None,
                    command: "k8s-pod_check".into(),
                    title: "另一个标题".into(),
                    description: None,
                    prompt: "另一个提示词".into(),
                })
                .unwrap_err(),
            "已存在同名的自定义快捷指令。"
        );

        // Invalid command identifiers are rejected (double slash, leading digit, spaces, paths, 1 char, > 24 chars)
        for bad_cmd in [
            "//k8s",
            "1pod",
            "a",
            "etc/nginx",
            "k8s pod",
            "-flag",
            "abcdefghijklmnopqrstuvwxyz",
        ] {
            assert_eq!(
                store
                    .save_slash_template(SaveSlashTemplateInput {
                        id: None,
                        command: bad_cmd.into(),
                        title: "标题".into(),
                        description: None,
                        prompt: "内容".into(),
                    })
                    .unwrap_err(),
                "快捷指令标识需以英文字母开头，仅含小写字母、数字、连字符或下划线（2–24 位）。",
                "expected invalid command rejection for {bad_cmd}"
            );
        }

        // Reopen and delete template
        let reopened = AssistantMemory::default();
        reopened.configure(Ok(path));
        let tpl_id = reopened.get().unwrap().templates[0].id.clone();
        let after_del = reopened
            .delete_slash_template(&tpl_id)
            .expect("delete template");
        assert!(after_del.templates.is_empty());
    }

    #[test]
    fn secret_pattern_filter_blocks_credentials_without_false_positives_on_ops_prose() {
        let (store, _dir, path) = new_test_store();

        let blocked_samples = [
            "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmU=",
            "请使用以下 RSA PRIVATE KEY 登录测试环境",
            "默认调用令牌 sk-1234567890abcdef1234",
            "GitHub 仓库令牌 ghp_1234567890abcdef",
            "GitLab CI token glpat-abcdef123456",
            "AWS 访问凭证 AKIAIOSFODNN7EXAMPLE",
            "请求头附带 Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
            "请求头 Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9。",
            "数据库连接参数 password=Secret123!@#",
            "数据库连接参数 password=Secret123!@#，切勿修改",
            "测试环境 api_key=MyLiveKey987654（只读）",
            "监控接口配置 api_key: sk_live_9876543210abcdef",
            "备用口令 passwd=\"Admin#2026\"",
            "备用口令 passwd=\"Admin#2026备注\"",
        ];
        for sample in blocked_samples {
            assert!(
                contains_secret_like_pattern(sample),
                "expected secret pattern match for: {sample}"
            );
            assert_eq!(
                store
                    .save_item(SaveMemoryItemInput {
                        id: None,
                        content: sample.lines().next().unwrap_or(sample).into(),
                        enabled: true,
                    })
                    .unwrap_err(),
                SECRET_REJECT_ERROR
            );
        }

        let benign_ops_preferences = [
            "优先检查 sshd_config 的 PasswordAuthentication 选项",
            "排查 SSH 登录时优先核查 PasswordAuthentication 配置",
            "禁止在命令行明文传递 password 参数，改用交互输入或凭据文件",
            "核查 /etc/passwd 与 /etc/group 文件权限是否为 644",
            "检查 systemd 的 disk-cleanup-timer 定时服务状态",
            "Kubernetes Secret 与 ConfigMap 变更前先执行 kubectl diff",
            "文档示例统一使用 password=<运行时输入> 占位符",
            "password: 见密码库",
        ];
        for pref in benign_ops_preferences {
            assert!(
                !contains_secret_like_pattern(pref),
                "unexpected false positive on benign ops text: {pref}"
            );
            store
                .save_item(SaveMemoryItemInput {
                    id: None,
                    content: pref.into(),
                    enabled: true,
                })
                .unwrap_or_else(|err| panic!("expected benign ops text to save ({pref}): {err}"));
        }

        // Tampered on-disk JSON (secret in memory or control char in template) fails closed with READ_ERROR
        let tampered_secret_json = serde_json::json!({
            "version": 1,
            "memoryEnabled": true,
            "memories": [{
                "id": Uuid::new_v4().to_string(),
                "content": "外部篡改注入 sk-1234567890abcdef",
                "enabled": true,
                "updatedAt": 1
            }],
            "templates": []
        });
        fs::write(&path, serde_json::to_vec(&tampered_secret_json).unwrap()).unwrap();
        assert_eq!(store.get().unwrap_err(), READ_ERROR);

        let tampered_control_tpl_json = serde_json::json!({
            "version": 1,
            "memoryEnabled": true,
            "memories": [],
            "templates": [{
                "id": Uuid::new_v4().to_string(),
                "command": "k8s-pod",
                "title": "标题含控制字符\u{0007}",
                "description": "",
                "prompt": "kubectl get pods",
                "updatedAt": 1
            }]
        });
        fs::write(&path, serde_json::to_vec(&tampered_control_tpl_json).unwrap()).unwrap();
        assert_eq!(store.get().unwrap_err(), READ_ERROR);
    }
}
