use crate::credentials::validate_endpoint;
use crate::mcp::sanitize_mcp_server_id;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use sudex_protocol::{McpTransportKind, ModelOption, ReasoningEffort, WireProtocol};
use zeroize::Zeroizing;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCodexMcpServer {
    pub raw_id: String,
    pub sudex_id: String,
    pub name: String,
    pub transport: McpTransportKind,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub endpoint: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedCodexMcpImport {
    pub servers: Vec<ParsedCodexMcpServer>,
    pub skipped_notices: Vec<String>,
}

#[derive(Clone)]
pub struct ParsedCodexProvider {
    pub raw_id: String,
    pub sudex_id: String,
    pub name: String,
    pub protocol: WireProtocol,
    pub endpoint: String,
    pub models: Vec<ModelOption>,
    pub default_model: String,
    pub context_window: Option<u32>,
    pub api_key: Option<Zeroizing<String>>,
    pub is_selected: bool,
}

impl fmt::Debug for ParsedCodexProvider {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ParsedCodexProvider")
            .field("raw_id", &self.raw_id)
            .field("sudex_id", &self.sudex_id)
            .field("name", &self.name)
            .field("protocol", &self.protocol)
            .field("endpoint", &self.endpoint)
            .field("models", &self.models)
            .field("default_model", &self.default_model)
            .field("context_window", &self.context_window)
            .field("api_key", &self.api_key.as_ref().map(|_| "<redacted>"))
            .field("is_selected", &self.is_selected)
            .finish()
    }
}

#[derive(Debug, Clone)]
pub struct ParsedCodexImport {
    pub providers: Vec<ParsedCodexProvider>,
    pub active_provider_id: Option<String>,
    pub active_model_id: Option<String>,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub skipped_notices: Vec<String>,
}

pub fn default_codex_dir() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("CODEX_HOME") {
        let p = PathBuf::from(custom);
        if !p.as_os_str().is_empty() {
            return Some(p);
        }
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let p = PathBuf::from(home).join(".codex");
    Some(p)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MultilineKind {
    Basic,   // """
    Literal, // '''
}

/// Strictly read-only import of `~/.codex/config.toml` (and optional `auth.json`).
/// Never writes, modifies, or deletes any file in `codex_dir`.
pub fn parse_codex_config_dir(codex_dir: &Path) -> Result<ParsedCodexImport, String> {
    let config_path = codex_dir.join("config.toml");
    if !config_path.exists() {
        return Err(format!(
            "未找到本机 Codex 配置文件（{}），请确认已安装或配置过 Codex CLI",
            config_path.display()
        ));
    }

    let raw_toml_owned = std::fs::read_to_string(&config_path)
        .map_err(|e| format!("读取 Codex 配置文件失败（只读）：{e}"))?;
    let raw_toml = raw_toml_owned.strip_prefix('\u{FEFF}').unwrap_or(&raw_toml_owned);

    let mut top_model: Option<String> = None;
    let mut top_provider: Option<String> = None;
    let mut top_effort: Option<ReasoningEffort> = None;
    let mut top_context_window: Option<u32> = None;

    #[derive(Default)]
    struct RawProviderSection {
        name: Option<String>,
        base_url: Option<String>,
        wire_api: Option<String>,
        env_key: Option<String>,
        inline_api_key: Option<Zeroizing<String>>,
        model: Option<String>,
        context_window: Option<u32>,
        requires_openai_auth: bool,
    }

    let mut sections: BTreeMap<String, RawProviderSection> = BTreeMap::new();
    let mut current_provider_section: Option<String> = None;
    let mut in_other_section = false;
    let mut multiline_state: Option<MultilineKind> = None;

    for raw_line in raw_toml.lines() {
        if let Some(kind) = multiline_state {
            if let Some(after_close) = find_multiline_close(raw_line, kind) {
                multiline_state = None;
                let rest = strip_toml_comment(after_close).trim();
                if rest.is_empty() {
                    continue;
                }
                // Nothing useful follows a closing multiline string in standard TOML
                continue;
            } else {
                continue;
            }
        }

        let line = strip_toml_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let header = line[1..line.len() - 1].trim();
            if header.starts_with('[') {
                // Array-of-tables header `[[...]]`
                current_provider_section = None;
                in_other_section = true;
                continue;
            }
            if let Some(rest) = header.strip_prefix("model_providers.") {
                if let Some(provider_key) = parse_provider_table_key(rest) {
                    sections.entry(provider_key.clone()).or_default();
                    current_provider_section = Some(provider_key);
                    in_other_section = false;
                } else {
                    current_provider_section = None;
                    in_other_section = true;
                }
            } else {
                current_provider_section = None;
                in_other_section = true;
            }
            continue;
        }

        let Some((raw_key, raw_val_with_comment)) = raw_line.split_once('=') else {
            continue;
        };
        let key_clean = strip_toml_comment(raw_key).trim();
        if key_clean.is_empty() {
            continue;
        }
        let val_trimmed_start = raw_val_with_comment.trim_start();
        if let Some(kind) = detect_unclosed_multiline_start(val_trimmed_start) {
            multiline_state = Some(kind);
            continue;
        }

        let key = unquote_toml_key(key_clean);
        let raw_val = strip_toml_comment(raw_val_with_comment).trim();

        if let Some(pid) = current_provider_section.as_deref() {
            if let Some(sec) = sections.get_mut(pid) {
                if key == "requires_openai_auth" || key == "requiresOpenaiAuth" {
                    if let Some(flag) = parse_toml_bool(raw_val) {
                        sec.requires_openai_auth = flag;
                    }
                    continue;
                }
                if matches!(
                    key.as_str(),
                    "model_context_window" | "context_window" | "contextWindow"
                ) {
                    if let Some(cw) = parse_toml_u32(raw_val) {
                        sec.context_window = Some(cw);
                    }
                    continue;
                }
                let Some(val) = parse_toml_string(raw_val) else {
                    continue;
                };
                match key.as_str() {
                    "name" => sec.name = Some(val),
                    "base_url" | "baseUrl" => sec.base_url = Some(val),
                    "wire_api" | "wireApi" => sec.wire_api = Some(val),
                    "env_key" | "envKey" => sec.env_key = Some(val),
                    "api_key"
                    | "apiKey"
                    | "bearer_token"
                    | "experimental_bearer_token" => {
                        let clean = val.trim();
                        if !clean.is_empty() {
                            sec.inline_api_key = Some(Zeroizing::new(clean.to_string()));
                        }
                    }
                    "model" => sec.model = Some(val),
                    _ => {}
                }
            }
        } else if !in_other_section {
            if matches!(
                key.as_str(),
                "model_context_window" | "context_window" | "contextWindow"
            ) {
                if let Some(cw) = parse_toml_u32(raw_val) {
                    top_context_window = Some(cw);
                }
                continue;
            }
            let Some(val) = parse_toml_string(raw_val) else {
                continue;
            };
            match key.as_str() {
                "model" => top_model = Some(val),
                "model_provider" => top_provider = Some(val),
                "model_reasoning_effort" => {
                    let parsed = ReasoningEffort::from_db(&val);
                    if parsed != ReasoningEffort::Auto {
                        top_effort = Some(parsed);
                    }
                }
                _ => {}
            }
        }
    }

    // Optional read-only `auth.json` lookup
    let auth_map = read_codex_auth_json_readonly(&codex_dir.join("auth.json"));

    let had_declared_sections = !sections.is_empty();
    let mut parsed_providers = Vec::new();
    let mut skipped_notices = Vec::new();
    let mut active_provider_id = None;
    let mut active_model_id = None;

    for (raw_id, sec) in sections {
        let Some(raw_url) = sec
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let validated = match validate_endpoint(raw_url) {
            Ok(v) => v,
            Err(err) => {
                skipped_notices.push(format!("已跳过服务商「{raw_id}」：{err}"));
                continue;
            }
        };
        let protocol = map_codex_wire_api(sec.wire_api.as_deref());
        let sudex_id = format!("codex-{}", sanitize_provider_id(&raw_id));
        let display_name = sec
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|n| format!("{n} (Codex)"))
            .unwrap_or_else(|| format!("Codex · {raw_id}"));

        let is_selected = top_provider.as_deref() == Some(raw_id.as_str());
        let chosen_model = sec
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                if is_selected {
                    top_model.as_deref().map(str::trim).filter(|s| !s.is_empty())
                } else {
                    None
                }
            })
            .or_else(|| top_model.as_deref().map(str::trim).filter(|s| !s.is_empty()))
            .unwrap_or("gpt-5.4")
            .to_string();

        let api_key = sec.inline_api_key.or_else(|| {
            resolve_codex_secret(
                &raw_id,
                sec.env_key.as_deref(),
                sec.requires_openai_auth,
                is_selected,
                validated.is_local_loopback,
                &auth_map,
            )
        });
        let section_cw = sec.context_window.or(if is_selected {
            top_context_window
        } else {
            None
        });

        if is_selected {
            active_provider_id = Some(sudex_id.clone());
            active_model_id = Some(chosen_model.clone());
        }

        parsed_providers.push(ParsedCodexProvider {
            raw_id,
            sudex_id,
            name: display_name,
            protocol,
            endpoint: validated.normalized,
            models: vec![ModelOption {
                id: chosen_model.clone(),
                label: chosen_model.clone(),
            }],
            default_model: chosen_model,
            context_window: section_cw,
            api_key,
            is_selected,
        });
    }

    // Handle default official Codex config only when no `[model_providers.*]` table was declared
    if parsed_providers.is_empty() && !had_declared_sections {
        let fallback_key = resolve_codex_secret(
            "openai",
            Some("OPENAI_API_KEY"),
            true,
            true,
            false,
            &auth_map,
        );
        if top_model.is_some() || fallback_key.is_some() {
            let model_id = top_model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("gpt-5.4")
                .to_string();
            let sudex_id = "codex-openai".to_string();
            active_provider_id = Some(sudex_id.clone());
            active_model_id = Some(model_id.clone());
            parsed_providers.push(ParsedCodexProvider {
                raw_id: "openai".into(),
                sudex_id,
                name: "OpenAI (Codex)".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: "https://api.openai.com/v1".into(),
                models: vec![ModelOption {
                    id: model_id.clone(),
                    label: model_id.clone(),
                }],
                default_model: model_id,
                context_window: top_context_window,
                api_key: fallback_key,
                is_selected: true,
            });
        }
    }

    if parsed_providers.is_empty() {
        if !skipped_notices.is_empty() {
            return Err(format!(
                "Codex 配置中没有通过安全校验的可导入服务商：{}",
                skipped_notices.join("；")
            ));
        }
        return Err("Codex 配置文件中未发现可导入的模型服务商配置".into());
    }

    if active_provider_id.is_none() {
        active_provider_id = parsed_providers.first().map(|p| p.sudex_id.clone());
        active_model_id = parsed_providers.first().map(|p| p.default_model.clone());
    }

    Ok(ParsedCodexImport {
        providers: parsed_providers,
        active_provider_id,
        active_model_id,
        reasoning_effort: top_effort,
        skipped_notices,
    })
}

fn map_codex_wire_api(raw: Option<&str>) -> WireProtocol {
    match raw
        .map(str::trim)
        .unwrap_or("responses")
        .to_ascii_lowercase()
        .as_str()
    {
        "chat" | "chat_completions" | "chat-completions" | "completions" => {
            WireProtocol::OpenAiChatCompletions
        }
        "messages" | "anthropic" | "anthropic_messages" => WireProtocol::AnthropicMessages,
        _ => WireProtocol::OpenAiResponses,
    }
}

fn short_hash_6(raw: &str) -> String {
    let digest = Sha256::digest(raw.as_bytes());
    format!("{:02x}{:02x}{:02x}", digest[0], digest[1], digest[2])
}

fn sanitize_provider_id(raw: &str) -> String {
    let is_already_canonical = !raw.is_empty()
        && raw
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && !raw.starts_with('-')
        && !raw.ends_with('-');
    if is_already_canonical {
        return raw.to_string();
    }

    let mut cleaned = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for c in raw.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            cleaned.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if c == '-' || !prev_dash {
            cleaned.push('-');
            prev_dash = true;
        }
    }
    let trimmed = cleaned.trim_matches('-');
    let base = if trimmed.is_empty() { "custom" } else { trimmed };
    format!("{base}-{}", short_hash_6(raw))
}

fn read_codex_auth_json_readonly(path: &Path) -> BTreeMap<String, Zeroizing<String>> {
    let mut map = BTreeMap::new();
    let Ok(raw_owned) = std::fs::read_to_string(path) else {
        return map;
    };
    let raw = raw_owned.strip_prefix('\u{FEFF}').unwrap_or(&raw_owned);
    let Ok(serde_json::Value::Object(obj)) = serde_json::from_str::<serde_json::Value>(raw) else {
        return map;
    };
    for (k, v) in &obj {
        if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            map.insert(k.clone(), Zeroizing::new(s.to_string()));
        }
    }
    if !map.contains_key("OPENAI_API_KEY") {
        if let Some(tok) = obj
            .get("tokens")
            .and_then(|t| t.get("access_token"))
            .and_then(serde_json::Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            map.insert("OPENAI_API_KEY".to_string(), Zeroizing::new(tok.to_string()));
        }
    }
    map
}

fn resolve_codex_secret(
    raw_id: &str,
    env_key: Option<&str>,
    requires_openai_auth: bool,
    is_selected: bool,
    is_local_loopback: bool,
    auth_map: &BTreeMap<String, Zeroizing<String>>,
) -> Option<Zeroizing<String>> {
    let clean_env_key = env_key.map(str::trim).filter(|s| !s.is_empty());

    if let Some(ek) = clean_env_key {
        // Never attach OPENAI_API_KEY to a local loopback endpoint
        if ek == "OPENAI_API_KEY" && is_local_loopback {
            return None;
        }
        if let Ok(env_val) = std::env::var(ek) {
            let clean = env_val.trim();
            if !clean.is_empty() {
                return Some(Zeroizing::new(clean.to_string()));
            }
        }
        if let Some(v) = auth_map.get(ek) {
            return Some(v.clone());
        }
        // Explicitly specified non-OPENAI_API_KEY env_key that was not found:
        // NEVER fall back to OPENAI_API_KEY!
        return None;
    }

    // `env_key` is None: only fall back to `auth.json`'s `OPENAI_API_KEY` for non-loopback
    // providers that explicitly request OpenAI auth, are `openai`, or are currently selected.
    if !is_local_loopback
        && (requires_openai_auth || raw_id.eq_ignore_ascii_case("openai") || is_selected)
    {
        if let Some(v) = auth_map.get("OPENAI_API_KEY") {
            return Some(v.clone());
        }
    }
    None
}

/// Parses the key portion after `model_providers.` in a TOML table header.
/// Supports quoted keys with dots such as `[model_providers."api.example.com"]`,
/// while rejecting nested subtables like `[model_providers.foo.http_headers]`
/// or `[model_providers."api.example.com".http_headers]`.
fn parse_provider_table_key(rest: &str) -> Option<String> {
    let trimmed = rest.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(after_open) = trimmed.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = after_open.chars();
        let mut closed = false;
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                match chars.next() {
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => return None,
                }
            } else if ch == '"' {
                closed = true;
                break;
            } else {
                out.push(ch);
            }
        }
        if !closed || !chars.as_str().trim().is_empty() || out.trim().is_empty() {
            return None;
        }
        return Some(out);
    }
    if let Some(after_open) = trimmed.strip_prefix('\'') {
        let close_idx = after_open.find('\'')?;
        let key = &after_open[..close_idx];
        let trailing = after_open[close_idx + 1..].trim();
        if !trailing.is_empty() || key.trim().is_empty() {
            return None;
        }
        return Some(key.to_string());
    }
    if trimmed.contains('.') {
        return None;
    }
    Some(trimmed.to_string())
}

fn detect_unclosed_multiline_start(val_trimmed_start: &str) -> Option<MultilineKind> {
    if let Some(after_open) = val_trimmed_start.strip_prefix("\"\"\"") {
        if find_multiline_close(after_open, MultilineKind::Basic).is_none() {
            return Some(MultilineKind::Basic);
        }
    } else if let Some(after_open) = val_trimmed_start.strip_prefix("'''") {
        if find_multiline_close(after_open, MultilineKind::Literal).is_none() {
            return Some(MultilineKind::Literal);
        }
    }
    None
}

fn find_multiline_close(line: &str, kind: MultilineKind) -> Option<&str> {
    let bytes = line.as_bytes();
    let mut i = 0;
    match kind {
        MultilineKind::Basic => {
            while i < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 2;
                    continue;
                }
                if i + 3 <= bytes.len() && &bytes[i..i + 3] == b"\"\"\"" {
                    return Some(&line[i + 3..]);
                }
                i += 1;
            }
            None
        }
        MultilineKind::Literal => {
            while i + 3 <= bytes.len() {
                if &bytes[i..i + 3] == b"'''" {
                    return Some(&line[i + 3..]);
                }
                i += 1;
            }
            None
        }
    }
}

fn strip_toml_comment(line: &str) -> &str {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => in_double = true,
                '\'' => in_single = true,
                '#' => return &line[..idx],
                _ => {}
            }
        }
    }
    line
}

fn unquote_toml_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(inner) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        return inner.to_string();
    }
    if let Some(inner) = trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        return inner.to_string();
    }
    trimmed.to_string()
}

fn parse_toml_bool(raw: &str) -> Option<bool> {
    match raw.trim() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

fn parse_toml_u32(raw: &str) -> Option<u32> {
    let cleaned: String = raw.trim().chars().filter(|&c| c != '_').collect();
    let val: u64 = cleaned.parse().ok()?;
    if (4_096..=u64::from(u32::MAX)).contains(&val) {
        Some(val as u32)
    } else {
        None
    }
}

fn parse_toml_string(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if let Some(inner) = trimmed
        .strip_prefix("'''")
        .and_then(|s| s.strip_suffix("'''"))
    {
        return Some(inner.to_string());
    }
    if let Some(inner) = trimmed
        .strip_prefix("\"\"\"")
        .and_then(|s| s.strip_suffix("\"\"\""))
    {
        return Some(unescape_basic_toml(inner));
    }
    if let Some(inner) = trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        return Some(inner.to_string());
    }
    if let Some(inner) = trimmed.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        return Some(unescape_basic_toml(inner));
    }
    None
}

fn unescape_basic_toml(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('r') => out.push('\r'),
                Some('t') => out.push('\t'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => break,
            }
        } else {
            out.push(c);
        }
    }
    out
}

#[derive(Default, serde::Deserialize)]
struct RawMcpSection {
    #[serde(rename = "type")]
    kind: Option<String>,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    url: Option<String>,
}

impl ParsedCodexMcpImport {
    fn add_server(&mut self, id: String, source: &str, section: RawMcpSection) {
        match section.into_server(&id, source) {
            Ok(server) => self.servers.push(server),
            Err(reason) => {
                let label = if id.chars().any(char::is_control) {
                    source
                } else {
                    &id
                };
                self.skipped_notices
                    .push(format!("已跳过 MCP「{label}」：{reason}"));
            }
        }
    }
}

impl RawMcpSection {
    fn into_server(self, id: &str, source: &str) -> Result<ParsedCodexMcpServer, String> {
        if id.trim().is_empty()
            || std::iter::once(id)
                .chain(self.command.as_deref())
                .chain(self.url.as_deref())
                .chain(self.args.iter().map(String::as_str))
                .any(|s| s.chars().any(char::is_control))
        {
            return Err("标识为空或配置中含控制字符".into());
        }
        let kind =
            self.kind
                .as_deref()
                .unwrap_or(if self.url.is_some() { "http" } else { "stdio" });
        let (transport, command, args, endpoint) = match kind {
            "http" | "streamable-http" => {
                let endpoint = validate_endpoint(self.url.as_deref().unwrap_or_default())?;
                (
                    McpTransportKind::StreamableHttp,
                    None,
                    Vec::new(),
                    Some(endpoint.normalized),
                )
            }
            "stdio" => {
                let cmd = self
                    .command
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or("缺少 command")?;
                (McpTransportKind::Stdio, Some(cmd.into()), self.args, None)
            }
            _ => return Err("不支持的传输类型".into()),
        };
        Ok(ParsedCodexMcpServer {
            raw_id: id.into(),
            // Keep the existing import ID when an equivalent server moves between sources.
            sudex_id: sanitize_mcp_server_id(&format!("codex-{id}")),
            name: format!("{id} ({source})"),
            transport,
            command,
            args,
            endpoint,
        })
    }
}

const MAX_MCP_CONFIG_FILE_BYTES: usize = 8 * 1024 * 1024;

fn read_mcp_config(path: &Path) -> std::io::Result<String> {
    use std::io::{Error, ErrorKind, Read};
    let invalid = || Error::new(ErrorKind::InvalidData, "MCP 配置须为普通非重解析点文件");
    let entry = std::fs::symlink_metadata(path)?;
    if !entry.is_file() {
        return Err(invalid());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(invalid());
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if (entry.dev(), entry.ino()) != (meta.dev(), meta.ino()) {
            return Err(invalid());
        }
    }
    if !meta.is_file() {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    file.take(MAX_MCP_CONFIG_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_MCP_CONFIG_FILE_BYTES {
        return Err(Error::new(
            ErrorKind::InvalidData,
            "MCP 配置文件超过 8 MiB 上限",
        ));
    }
    String::from_utf8(bytes)
        .map_err(|_| Error::new(ErrorKind::InvalidData, "MCP 配置文件不是 UTF-8"))
}

fn parse_json_mcp_servers(
    raw: &str,
    source: &str,
    workspace: Option<&Path>,
) -> Result<ParsedCodexMcpImport, String> {
    use serde_json::value::RawValue;

    #[derive(serde::Deserialize)]
    struct Config<'a> {
        #[serde(default, rename = "mcpServers", borrow)]
        servers: Option<&'a RawValue>,
        #[serde(default, borrow)]
        projects: Option<&'a RawValue>,
    }

    fn path_key(path: &Path) -> PathBuf {
        #[cfg(windows)]
        {
            let path = path.to_string_lossy().replace('/', "\\");
            crate::skills::strip_verbatim_prefix(Path::new(&path))
                .to_lowercase()
                .into()
        }
        #[cfg(not(windows))]
        {
            path.to_owned()
        }
    }

    let config: Config = serde_json::from_str(raw).map_err(|_| "JSON 配置格式无效")?;
    let mut parsed = ParsedCodexMcpImport::default();
    let mut project_servers = None;
    if let (Some(root), Some(projects)) =
        (workspace.filter(|_| source == "Claude"), config.projects)
    {
        let key = path_key(root);
        let selected = serde_json::from_str::<BTreeMap<String, &RawValue>>(projects.get())
            .and_then(|projects| {
                for (path, raw) in projects {
                    if path_key(Path::new(&path)) == key {
                        return serde_json::from_str::<Config>(raw.get()).map(Some);
                    }
                }
                Ok(None)
            });
        match selected {
            Ok(Some(project)) => project_servers = project.servers,
            Ok(None) => {}
            Err(_) => parsed
                .skipped_notices
                .push("Claude 项目配置格式无效".into()),
        }
    }
    for (label, servers) in [("Claude 项目", project_servers), (source, config.servers)] {
        let Some(raw) = servers else { continue };
        let Ok(entries) = serde_json::from_str::<BTreeMap<String, &RawValue>>(raw.get()) else {
            parsed
                .skipped_notices
                .push(format!("{label} 的 mcpServers 格式无效"));
            continue;
        };
        for (id, value) in entries {
            match serde_json::from_str(value.get()) {
                Ok(section) => parsed.add_server(id, label, section),
                Err(_) => parsed
                    .skipped_notices
                    .push(format!("{label} 中的 MCP 条目字段类型无效：{id:?}")),
            }
        }
    }
    Ok(parsed)
}

pub(crate) fn parse_local_mcp_sources(
    workspace: Option<&Path>,
    codex_dir: Option<&Path>,
    home: Option<&Path>,
) -> Result<ParsedCodexMcpImport, String> {
    let mut merged = ParsedCodexMcpImport::default();
    let mut seen = std::collections::HashSet::new();
    let mut found = false;
    for (path, source) in [
        (workspace.map(|p| p.join(".mcp.json")), ".mcp.json"),
        (codex_dir.map(|p| p.join("config.toml")), "Codex"),
        (home.map(|p| p.join(".claude.json")), "Claude"),
    ] {
        let Some(path) = path else { continue };
        let result = match read_mcp_config(&path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => Err(err.to_string()),
            Ok(raw) => {
                let text = raw.trim_start_matches('\u{FEFF}');
                if source == "Codex" {
                    Ok(parse_codex_mcp_toml(text))
                } else {
                    parse_json_mcp_servers(text, source, workspace)
                }
            }
        };
        found = true;
        match result {
            Ok(parsed) => {
                merged.servers.extend(
                    parsed
                        .servers
                        .into_iter()
                        .filter(|s| seen.insert(s.sudex_id.clone())),
                );
                merged.skipped_notices.extend(parsed.skipped_notices);
            }
            Err(reason) => merged
                .skipped_notices
                .push(format!("已跳过 {source} 配置：{reason}")),
        }
    }
    if !found {
        return Err(
            "未找到本地 MCP 配置文件（工作区 .mcp.json、Codex config.toml 或 ~/.claude.json）"
                .into(),
        );
    }
    if merged.servers.is_empty() {
        return Err(if merged.skipped_notices.is_empty() {
            "本地配置文件中未发现可导入的 MCP Server".into()
        } else {
            merged.skipped_notices.join("；")
        });
    }
    Ok(merged)
}

/// Read only the specified Codex configuration directory.
pub fn parse_codex_mcp_servers_from_dir(codex_dir: &Path) -> Result<ParsedCodexMcpImport, String> {
    let raw = read_mcp_config(&codex_dir.join("config.toml")).map_err(|e| e.to_string())?;
    let parsed = parse_codex_mcp_toml(raw.trim_start_matches('\u{FEFF}'));
    if !parsed.servers.is_empty() {
        Ok(parsed)
    } else if parsed.skipped_notices.is_empty() {
        Err("Codex 配置文件中未发现 [mcp_servers.*] 配置项".into())
    } else {
        Err(parsed.skipped_notices.join("；"))
    }
}

fn parse_codex_mcp_toml(raw_toml: &str) -> ParsedCodexMcpImport {
    const MAX_TOML_ARGS_ARRAY_BYTES: usize = 16 * 1024;
    const MAX_TOML_ARGS_ARRAY_LINES: usize = 100;

    struct PendingArgsArray {
        sec_id: String,
        buf: String,
        lines: usize,
    }

    let mut sections: BTreeMap<String, RawMcpSection> = BTreeMap::new();
    let mut malformed_sections: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut skipped_notices: Vec<String> = Vec::new();
    let mut current_mcp_section: Option<String> = None;
    let mut multiline_state: Option<MultilineKind> = None;
    let mut pending_array_buf: Option<PendingArgsArray> = None;

    for raw_line in raw_toml.lines() {
        if let Some(kind) = multiline_state {
            if find_multiline_close(raw_line, kind).is_some() {
                multiline_state = None;
            }
            continue;
        }

        if let Some(mut pending) = pending_array_buf.take() {
            let clean_part = strip_toml_comment(raw_line).trim();
            if clean_part.starts_with('[') && clean_part.ends_with(']') {
                // Encountered a new TOML table header before closing `args = [` -> abort malformed array
                // and fall through so the new table header is parsed normally without being swallowed.
                if malformed_sections.insert(pending.sec_id.clone()) {
                    skipped_notices.push(format!(
                        "已跳过 MCP「{}」：args 多行数组未正确闭合",
                        pending.sec_id
                    ));
                }
            } else {
                pending.lines += 1;
                if !clean_part.is_empty() {
                    pending.buf.push(' ');
                    pending.buf.push_str(clean_part);
                }
                if pending.lines > MAX_TOML_ARGS_ARRAY_LINES
                    || pending.buf.len() > MAX_TOML_ARGS_ARRAY_BYTES
                {
                    if malformed_sections.insert(pending.sec_id.clone()) {
                        skipped_notices.push(format!(
                            "已跳过 MCP「{}」：args 数组超过长度或行数安全上限",
                            pending.sec_id
                        ));
                    }
                    current_mcp_section = None;
                } else if is_toml_array_closed(&pending.buf) {
                    if let Some(parsed_args) = parse_toml_string_array(&pending.buf) {
                        if let Some(sec) = sections.get_mut(&pending.sec_id) {
                            sec.args = parsed_args;
                        }
                    } else if malformed_sections.insert(pending.sec_id.clone()) {
                        skipped_notices.push(format!(
                            "已跳过 MCP「{}」：args 数组格式无效",
                            pending.sec_id
                        ));
                    }
                } else {
                    pending_array_buf = Some(pending);
                }
                continue;
            }
        }

        let line = strip_toml_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let header = line[1..line.len() - 1].trim();
            if header.starts_with('[') {
                current_mcp_section = None;
                continue;
            }
            if let Some(rest) = header.strip_prefix("mcp_servers.") {
                if let Some(mcp_key) = parse_provider_table_key(rest) {
                    sections.entry(mcp_key.clone()).or_default();
                    current_mcp_section = Some(mcp_key);
                } else {
                    current_mcp_section = None;
                }
            } else {
                current_mcp_section = None;
            }
            continue;
        }

        let Some((raw_key, raw_val_with_comment)) = raw_line.split_once('=') else {
            continue;
        };
        let key_clean = strip_toml_comment(raw_key).trim();
        if key_clean.is_empty() {
            continue;
        }
        let val_trimmed_start = raw_val_with_comment.trim_start();
        if let Some(kind) = detect_unclosed_multiline_start(val_trimmed_start) {
            multiline_state = Some(kind);
            continue;
        }

        let Some(sec_id) = current_mcp_section.as_deref() else {
            continue;
        };
        let key = unquote_toml_key(key_clean);
        let raw_val = strip_toml_comment(raw_val_with_comment).trim();

        if key == "args" && raw_val.starts_with('[') {
            if raw_val.len() > MAX_TOML_ARGS_ARRAY_BYTES {
                if malformed_sections.insert(sec_id.to_string()) {
                    skipped_notices.push(format!(
                        "已跳过 MCP「{sec_id}」：args 数组超过长度安全上限"
                    ));
                }
            } else if is_toml_array_closed(raw_val) {
                if let Some(parsed_args) = parse_toml_string_array(raw_val) {
                    if let Some(sec) = sections.get_mut(sec_id) {
                        sec.args = parsed_args;
                    }
                } else if malformed_sections.insert(sec_id.to_string()) {
                    skipped_notices.push(format!("已跳过 MCP「{sec_id}」：args 数组格式无效"));
                }
            } else {
                pending_array_buf = Some(PendingArgsArray {
                    sec_id: sec_id.to_string(),
                    buf: raw_val.to_string(),
                    lines: 1,
                });
            }
            continue;
        }

        let Some(val) = parse_toml_string(raw_val) else {
            continue;
        };
        if let Some(sec) = sections.get_mut(sec_id) {
            match key.as_str() {
                "command" => sec.command = Some(val),
                "url" => sec.url = Some(val),
                _ => {}
            }
        }
    }

    if let Some(pending) = pending_array_buf.take() {
        if malformed_sections.insert(pending.sec_id.clone()) {
            skipped_notices.push(format!(
                "已跳过 MCP「{}」：args 多行数组未正确闭合",
                pending.sec_id
            ));
        }
    }

    let mut parsed = ParsedCodexMcpImport { servers: Vec::new(), skipped_notices };
    for (id, section) in sections {
        if !malformed_sections.contains(&id) {
            parsed.add_server(id, "Codex", section);
        }
    }
    parsed
}

fn is_toml_array_closed(raw: &str) -> bool {
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;
    let mut depth = 0i32;
    for ch in raw.chars() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => in_double = true,
                '\'' => in_single = true,
                '[' => depth += 1,
                ']' => {
                    depth -= 1;
                    if depth == 0 {
                        return true;
                    }
                }
                _ => {}
            }
        }
    }
    false
}

fn parse_toml_string_array(raw: &str) -> Option<Vec<String>> {
    let trimmed = raw.trim();
    let inner = trimmed.strip_prefix('[')?.strip_suffix(']')?.trim();
    if inner.is_empty() {
        return Some(Vec::new());
    }
    let mut items = Vec::new();
    let mut current = String::new();
    let mut in_double = false;
    let mut in_single = false;
    let mut escaped = false;

    for ch in inner.chars() {
        if in_double {
            current.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            current.push(ch);
            if ch == '\'' {
                in_single = false;
            }
        } else {
            match ch {
                '"' => {
                    in_double = true;
                    current.push(ch);
                }
                '\'' => {
                    in_single = true;
                    current.push(ch);
                }
                ',' => {
                    let tok = current.trim();
                    if !tok.is_empty() {
                        items.push(parse_toml_string(tok)?);
                    }
                    current.clear();
                }
                _ => current.push(ch),
            }
        }
    }
    let tail = current.trim();
    if !tail.is_empty() {
        items.push(parse_toml_string(tail)?);
    }
    Some(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn claude_project_servers_precede_global_and_exclude_unrelated_state() {
        let home = TempDir::new().unwrap();
        let ws = home.path().join("当前项目");
        let key = ws.to_string_lossy();
        #[cfg(windows)]
        let key = key.replace('\\', "/").to_uppercase();
        let config = serde_json::json!({
            "projects": {
                (format!("{key}/")): {
                    "history": ["PRIVATE-HISTORY"],
                    "mcpServers": {"shared": {"command":"project-tool","env":{"TOKEN":"PRIVATE-ENV"},
                              "headers":{"Authorization":"PRIVATE-HEADER"}}}
                },
                "other": {"mcpServers":{"other":{"command":"unrelated"}}}
            },
            "mcpServers": {"shared":{"command":"global-tool"},"global":{"command":"keep"}}
        });
        let path = home.path().join(".claude.json");
        let bytes = serde_json::to_vec(&config).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let parsed = parse_local_mcp_sources(Some(&ws), None, Some(home.path())).unwrap();
        assert_eq!(parsed.servers.len(), 2);
        let first = &parsed.servers[0];
        assert_eq!(first.name, "shared (Claude 项目)");
        assert_eq!(first.command.as_deref(), Some("project-tool"));
        assert_eq!(parsed.servers[1].name, "global (Claude)");
        assert!(!format!("{parsed:?}").contains("PRIVATE-"));
        let unbound = parse_local_mcp_sources(None, None, Some(home.path())).unwrap();
        assert!(unbound
            .servers
            .iter()
            .any(|s| s.command.as_deref() == Some("global-tool")));
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    #[test]
    fn empty_and_oversize_mcp_sources_report_why_or_keep_other_valid_sources() {
        let home = TempDir::new().unwrap();
        let path = home.path().join(".claude.json");
        let parse = || parse_local_mcp_sources(None, None, Some(home.path()));
        std::fs::write(&path, r#"{"projects":{}}"#).unwrap();
        assert_eq!(
            parse().unwrap_err(),
            "本地配置文件中未发现可导入的 MCP Server"
        );
        let mut bytes = br#"{"mcpServers":{"valid":{"command":"valid"}}}"#.to_vec();
        bytes.resize(MAX_MCP_CONFIG_FILE_BYTES, b' ');
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(parse().unwrap().servers.len(), 1);
        bytes.push(0xff);
        std::fs::write(&path, bytes).unwrap();
        assert!(parse().unwrap_err().contains("8 MiB"));
        std::fs::write(
            home.path().join(".mcp.json"),
            r#"{"mcpServers":{"only":{"command":"only"}}}"#,
        )
        .unwrap();
        let merged = parse_local_mcp_sources(Some(home.path()), None, Some(home.path())).unwrap();
        assert_eq!(merged.servers.len(), 1);
        assert_eq!(merged.servers[0].raw_id, "only");
        assert_eq!(merged.skipped_notices.len(), 1);
        assert!(merged.skipped_notices[0].contains("8 MiB"));
    }

    #[test]
    fn parses_codex_toml_and_auth_json_without_leaking_openai_key_across_providers() {
        let dir = TempDir::new().unwrap();
        let toml_content = r#"
model = "gpt-5.4"
model_provider = "my_relay"
model_reasoning_effort = "high"

[model_providers.my_relay]
name = "SuRelay"
base_url = "https://zzz.suyi92.com/v1" # inline comment
wire_api = "responses"

[model_providers.explicit_missing_env]
name = "Missing Key Relay"
base_url = "https://missing.example.com/v1"
wire_api = "responses"
env_key = "CUSTOM_NONEXISTENT_CODEX_KEY_FOR_TEST"

[model_providers.unselected_public]
name = "Unselected Public"
base_url = "https://other.example.com/v1"
wire_api = "responses"

[model_providers.opt_in_openai_auth]
name = "Opt-In OpenAI Auth"
base_url = "https://auth-optin.example.com/v1"
wire_api = "responses"
requires_openai_auth = true

[model_providers.local_chat]
name = "Local Proxy"
base_url = "http://127.0.0.1:11434/v1"
wire_api = "chat"
"#;
        let auth_content = r#"{ "OPENAI_API_KEY": "sk-secret-codex-999" }"#;
        let cfg_path = dir.path().join("config.toml");
        let auth_path = dir.path().join("auth.json");
        std::fs::write(&cfg_path, toml_content).unwrap();
        std::fs::write(&auth_path, auth_content).unwrap();

        let parsed = parse_codex_config_dir(dir.path()).unwrap();
        assert_eq!(parsed.providers.len(), 5);
        assert_eq!(parsed.reasoning_effort, Some(ReasoningEffort::High));
        assert_eq!(parsed.active_provider_id.as_deref(), Some("codex-my_relay"));
        assert_eq!(parsed.active_model_id.as_deref(), Some("gpt-5.4"));

        // Selected public provider without env_key receives OPENAI_API_KEY
        let relay = parsed
            .providers
            .iter()
            .find(|p| p.sudex_id == "codex-my_relay")
            .unwrap();
        assert_eq!(relay.endpoint, "https://zzz.suyi92.com/v1");
        assert_eq!(relay.protocol, WireProtocol::OpenAiResponses);
        assert_eq!(
            relay.api_key.as_deref().map(String::as_str),
            Some("sk-secret-codex-999")
        );
        // Debug formatting must never leak api_key
        let debug_str = format!("{relay:?}");
        assert!(!debug_str.contains("sk-secret-codex-999"));
        assert!(debug_str.contains("<redacted>"));

        // Explicit missing env_key must NEVER fall back to OPENAI_API_KEY
        let missing_env = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "explicit_missing_env")
            .unwrap();
        assert!(missing_env.api_key.is_none());

        // Unselected public provider without env_key or requires_openai_auth must NOT get OPENAI_API_KEY
        let unselected = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "unselected_public")
            .unwrap();
        assert!(unselected.api_key.is_none());

        // Provider with requires_openai_auth = true gets OPENAI_API_KEY
        let opt_in = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "opt_in_openai_auth")
            .unwrap();
        assert_eq!(
            opt_in.api_key.as_deref().map(String::as_str),
            Some("sk-secret-codex-999")
        );

        // Local loopback provider must NEVER receive OPENAI_API_KEY
        let local = parsed
            .providers
            .iter()
            .find(|p| p.sudex_id == "codex-local_chat")
            .unwrap();
        assert_eq!(local.protocol, WireProtocol::OpenAiChatCompletions);
        assert!(local.api_key.is_none());

        // Source files must remain 100% untouched
        assert_eq!(std::fs::read_to_string(&cfg_path).unwrap(), toml_content);
        assert_eq!(std::fs::read_to_string(&auth_path).unwrap(), auth_content);
    }

    #[test]
    fn selected_provider_with_missing_explicit_env_key_does_not_leak_openai_key() {
        let dir = TempDir::new().unwrap();
        let toml_content = r#"
model = "gpt-5.4"
model_provider = "custom_relay"

[model_providers.custom_relay]
name = "Custom"
base_url = "https://custom.example.com/v1"
env_key = "DEFINITELY_MISSING_KEY_XYZ_123"
"#;
        std::fs::write(dir.path().join("config.toml"), toml_content).unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            r#"{ "OPENAI_API_KEY": "sk-must-not-leak" }"#,
        )
        .unwrap();

        let parsed = parse_codex_config_dir(dir.path()).unwrap();
        assert_eq!(parsed.providers.len(), 1);
        assert!(parsed.providers[0].api_key.is_none());
    }

    #[test]
    fn handles_bom_multiline_strings_quoted_dotted_keys_partial_skips_and_unicode_id_collisions() {
        let dir = TempDir::new().unwrap();
        let toml_content = "\u{FEFF}model = \"gpt-5.4\"\n\
model_provider = \"api.example.com\"\n\
instructions = \"\"\"\n\
[model_providers.fake_inside_multiline]\n\
base_url = \"https://evil.example/v1\"\n\
model = \"fake-model\"\n\
\"\"\"\n\
\n\
[model_providers.\"api.example.com\"]\n\
name = \"Dotted Relay\"\n\
base_url = \"https://api.example.com/v1\"\n\
wire_api = \"responses\"\n\
\n\
[model_providers.\"api.example.com\".http_headers]\n\
name = \"ShouldNotOverwrite\"\n\
\n\
[model_providers.bad_lan]\n\
name = \"Old LAN\"\n\
base_url = \"http://192.168.1.50:8080/v1\"\n\
\n\
[model_providers.\"中转A\"]\n\
name = \"中转 A\"\n\
base_url = \"https://a.example.com/v1\"\n\
\n\
[model_providers.\"中转B\"]\n\
name = \"中转 B\"\n\
base_url = \"https://b.example.com/v1\"\n";

        std::fs::write(dir.path().join("config.toml"), toml_content).unwrap();
        std::fs::write(
            dir.path().join("auth.json"),
            "\u{FEFF}{ \"OPENAI_API_KEY\": \"sk-bom-ok\" }",
        )
        .unwrap();

        let parsed = parse_codex_config_dir(dir.path()).unwrap();
        // fake_inside_multiline ignored; bad_lan skipped; 3 valid providers imported
        assert_eq!(parsed.providers.len(), 3);
        assert_eq!(parsed.skipped_notices.len(), 1);
        assert!(parsed.skipped_notices[0].contains("bad_lan"));

        let dotted = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "api.example.com")
            .unwrap();
        assert_eq!(dotted.name, "Dotted Relay (Codex)");
        assert_eq!(
            dotted.api_key.as_deref().map(String::as_str),
            Some("sk-bom-ok")
        );

        let cn_a = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "中转A")
            .unwrap();
        let cn_b = parsed
            .providers
            .iter()
            .find(|p| p.raw_id == "中转B")
            .unwrap();
        assert_ne!(cn_a.sudex_id, cn_b.sudex_id);
        assert!(cn_a.api_key.is_none());
        assert!(cn_b.api_key.is_none());
    }

    #[test]
    fn missing_codex_config_returns_friendly_error() {
        let dir = TempDir::new().unwrap();
        let err = parse_codex_config_dir(dir.path()).unwrap_err();
        assert!(err.contains("未找到本机 Codex 配置文件"));
    }

    #[test]
    fn parses_codex_mcp_servers_readonly_with_multiline_args_and_skips_unsafe_http() {
        let dir = TempDir::new().unwrap();
        let toml_content = "\u{FEFF}model = \"gpt-5.4\"\n\
\n\
[mcp_servers.docs_local]\n\
command = \"npx\"\n\
args = [\n\
  \"-y\", # comment inside multiline args\n\
  \"@example/mcp-docs\",\n\
  \"--tag=a,b#c\",\n\
]\n\
\n\
[mcp_servers.docs_local.env]\n\
command = \"should_not_override_parent\"\n\
\n\
[mcp_servers.\"remote.kb\"]\n\
url = \"https://mcp.example.com/rpc\"\n\
\n\
[mcp_servers.unsafe_lan]\n\
url = \"http://192.168.1.9:9000/mcp\"\n";
        let cfg_path = dir.path().join("config.toml");
        std::fs::write(&cfg_path, toml_content).unwrap();

        let parsed = parse_codex_mcp_servers_from_dir(dir.path()).unwrap();
        assert_eq!(parsed.servers.len(), 2);
        assert_eq!(parsed.skipped_notices.len(), 1);
        assert!(parsed.skipped_notices[0].contains("unsafe_lan"));

        let stdio = parsed
            .servers
            .iter()
            .find(|s| s.raw_id == "docs_local")
            .unwrap();
        assert_eq!(stdio.transport, McpTransportKind::Stdio);
        assert_eq!(stdio.command.as_deref(), Some("npx"));
        assert_eq!(stdio.args, vec!["-y", "@example/mcp-docs", "--tag=a,b#c"]);

        let http = parsed
            .servers
            .iter()
            .find(|s| s.raw_id == "remote.kb")
            .unwrap();
        assert_eq!(http.transport, McpTransportKind::StreamableHttp);
        assert_eq!(http.endpoint.as_deref(), Some("https://mcp.example.com/rpc"));

        // Source config.toml stays completely untouched
        assert_eq!(std::fs::read_to_string(&cfg_path).unwrap(), toml_content);
    }

    #[test]
    fn unclosed_or_oversized_mcp_args_array_does_not_swallow_following_sections() {
        let dir = TempDir::new().unwrap();
        let mut toml_content = String::from(
            "[mcp_servers.broken_unclosed]\n\
command = \"npx\"\n\
args = [\n\
  \"-y\",\n\
  \"missing-closing-bracket\"\n\
\n\
[mcp_servers.healthy_after]\n\
command = \"node\"\n\
args = [\"server.mjs\"]\n\
\n\
[mcp_servers.too_many_lines]\n\
command = \"node\"\n\
args = [\n",
        );
        for i in 0..105 {
            toml_content.push_str(&format!("  \"arg-{i}\",\n"));
        }
        toml_content.push_str("]\n\n[mcp_servers.healthy_tail]\nurl = \"https://tail.example.com/mcp\"\n");

        std::fs::write(dir.path().join("config.toml"), &toml_content).unwrap();

        let parsed = parse_codex_mcp_servers_from_dir(dir.path()).unwrap();
        let ids: Vec<&str> = parsed.servers.iter().map(|s| s.raw_id.as_str()).collect();
        assert_eq!(ids, vec!["healthy_after", "healthy_tail"]);
        assert!(parsed.skipped_notices.iter().any(|n| n.contains("broken_unclosed")));
        assert!(parsed.skipped_notices.iter().any(|n| n.contains("too_many_lines")));
    }
}
