use std::collections::HashMap;
use std::sync::Mutex;
use sudex_protocol::{ModelCapabilities, ModelOption, ProviderProfile, WireProtocol};
use zeroize::Zeroizing;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedEndpoint {
    pub normalized: String,
    pub is_local_loopback: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedEndpoint {
    pub url: String,
    pub display_url: String,
    pub is_local_loopback: bool,
}

pub fn sanitize_url_for_display(raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    if let Ok(mut parsed) = reqwest::Url::parse(trimmed) {
        let _ = parsed.set_username("");
        let _ = parsed.set_password(None);
        parsed.set_query(None);
        parsed.set_fragment(None);
        return parsed.to_string();
    }
    let no_frag = trimmed.split('#').next().unwrap_or(trimmed);
    let no_query = no_frag.split('?').next().unwrap_or(no_frag);
    if let Some((scheme, rest)) = no_query.split_once("://") {
        let authority_end = rest.find('/').unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let path = &rest[authority_end..];
        let clean_authority = authority.rsplit('@').next().unwrap_or(authority);
        format!("{scheme}://{clean_authority}{path}")
    } else if let Some(rest) = no_query.strip_prefix("//") {
        let authority_end = rest.find('/').unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let path = &rest[authority_end..];
        let clean_authority = authority.rsplit('@').next().unwrap_or(authority);
        format!("//{clean_authority}{path}")
    } else {
        no_query.to_string()
    }
}

fn strip_known_protocol_suffix(path_no_trailing_slash: &str) -> &str {
    for suffix in ["/chat/completions", "/responses", "/messages", "/models"] {
        if let Some(prefix) = path_no_trailing_slash.strip_suffix(suffix) {
            return prefix;
        }
    }
    path_no_trailing_slash
}

pub fn resolve_request_url(
    raw_endpoint: &str,
    protocol: WireProtocol,
) -> Result<ResolvedEndpoint, String> {
    let validated = validate_endpoint(raw_endpoint)?;
    let mut parsed = reqwest::Url::parse(&validated.normalized)
        .map_err(|e| format!("接口地址 URL 解析失败：{e}"))?;

    let target_suffix = match protocol {
        WireProtocol::OpenAiResponses => "/responses",
        WireProtocol::OpenAiChatCompletions => "/chat/completions",
        WireProtocol::AnthropicMessages => "/messages",
    };

    let raw_path = parsed.path().trim_end_matches('/');
    let resolved_path = if raw_path.ends_with(target_suffix) {
        raw_path.to_string()
    } else {
        let base_path = strip_known_protocol_suffix(raw_path).trim_end_matches('/');
        if base_path.is_empty() {
            format!("/v1{target_suffix}")
        } else {
            format!("{base_path}{target_suffix}")
        }
    };

    parsed.set_path(&resolved_path);
    let final_url = parsed.to_string();
    let display_url = sanitize_url_for_display(&final_url);

    Ok(ResolvedEndpoint {
        url: final_url,
        display_url,
        is_local_loopback: validated.is_local_loopback,
    })
}

pub fn resolve_models_url(
    raw_endpoint: &str,
    _protocol: WireProtocol,
) -> Result<ResolvedEndpoint, String> {
    let validated = validate_endpoint(raw_endpoint)?;
    let mut parsed = reqwest::Url::parse(&validated.normalized)
        .map_err(|e| format!("接口地址 URL 解析失败：{e}"))?;

    let raw_path = parsed.path().trim_end_matches('/');
    let resolved_path = if raw_path.ends_with("/models") {
        raw_path.to_string()
    } else {
        let base_path = strip_known_protocol_suffix(raw_path).trim_end_matches('/');
        if base_path.is_empty() {
            "/v1/models".to_string()
        } else {
            format!("{base_path}/models")
        }
    };

    parsed.set_path(&resolved_path);
    let final_url = parsed.to_string();
    let display_url = sanitize_url_for_display(&final_url);

    Ok(ResolvedEndpoint {
        url: final_url,
        display_url,
        is_local_loopback: validated.is_local_loopback,
    })
}

pub fn validate_endpoint(raw: &str) -> Result<ValidatedEndpoint, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("接口地址不能为空".into());
    }
    if trimmed.chars().any(|ch| ch.is_control() || ch.is_whitespace()) {
        return Err("接口地址不能包含空白或控制字符".into());
    }
    if trimmed.contains('\\') {
        return Err("接口地址不允许包含反斜杠 (\\)".into());
    }

    let (scheme, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        ("https", rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        ("http", rest)
    } else {
        return Err("接口地址必须以 https:// 或本地回环 http:// 开头".into());
    };

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err("接口地址缺少主机名".into());
    }
    if authority.contains('@') {
        return Err("接口地址不允许包含用户信息段 (@)".into());
    }

    let host = if authority.starts_with('[') {
        let close = authority
            .find(']')
            .ok_or_else(|| "IPv6 地址缺少闭合右括号 ]".to_string())?;
        let after = &authority[close + 1..];
        if !after.is_empty() {
            let port_str = after
                .strip_prefix(':')
                .ok_or_else(|| "IPv6 地址端口格式无效".to_string())?;
            let port: u16 = port_str
                .parse()
                .map_err(|_| "接口地址端口号无效".to_string())?;
            if port == 0 {
                return Err("接口地址端口号不能为 0".into());
            }
        }
        &authority[..=close]
    } else {
        match authority.rsplit_once(':') {
            Some((h, port_str)) => {
                if h.contains(':') {
                    return Err("IPv6 地址请使用方括号包裹，例如 [::1]".into());
                }
                let port: u16 = port_str
                    .parse()
                    .map_err(|_| "接口地址端口号无效".to_string())?;
                if port == 0 {
                    return Err("接口地址端口号不能为 0".into());
                }
                h
            }
            None => authority,
        }
    };

    if host.is_empty() {
        return Err("接口地址主机名不能为空".into());
    }

    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("接口地址 URL 格式无效：{e}"))?;
    if parsed.scheme() != scheme {
        return Err("接口地址协议头不一致".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("接口地址不允许包含用户名或口令信息".into());
    }
    if parsed.port() == Some(0) {
        return Err("接口地址端口号不能为 0".into());
    }
    if parsed
        .query()
        .is_some_and(|q| q.chars().any(|c| c.is_control() || c == '\\'))
        || parsed
            .fragment()
            .is_some_and(|f| f.chars().any(|c| c.is_control() || c == '\\'))
    {
        return Err("接口地址查询参数或锚点包含非法字符".into());
    }
    let parsed_host = parsed
        .host_str()
        .ok_or_else(|| "接口地址缺少有效主机名".to_string())?;
    let host_lower = parsed_host.to_ascii_lowercase();
    if host_lower != host.to_ascii_lowercase() {
        return Err("接口地址主机名格式异常".into());
    }
    let is_local_loopback = matches!(host_lower.as_str(), "localhost" | "127.0.0.1" | "[::1]");

    if scheme == "http" && !is_local_loopback {
        return Err(
            "公网接口强制要求 https://；http:// 仅允许 localhost / 127.0.0.1 / [::1] 本地回环地址"
                .into(),
        );
    }

    Ok(ValidatedEndpoint {
        normalized: trimmed.to_string(),
        is_local_loopback,
    })
}

pub trait SecretStore: Send + Sync {
    fn get_api_key(&self, provider_id: &str) -> Result<Option<Zeroizing<String>>, String>;
    fn set_api_key(&self, provider_id: &str, api_key: &str) -> Result<(), String>;
    fn delete_api_key(&self, provider_id: &str) -> Result<(), String>;
    fn has_api_key(&self, provider_id: &str) -> Result<bool, String> {
        Ok(self.get_api_key(provider_id)?.is_some())
    }

    fn get_mcp_secret(&self, server_id: &str) -> Result<Option<Zeroizing<String>>, String> {
        validate_provider_id(server_id)?;
        self.get_api_key(&format!("mcp:{server_id}"))
    }

    fn set_mcp_secret(&self, server_id: &str, secret: &str) -> Result<(), String> {
        validate_provider_id(server_id)?;
        self.set_api_key(&format!("mcp:{server_id}"), secret)
    }

    fn delete_mcp_secret(&self, server_id: &str) -> Result<(), String> {
        validate_provider_id(server_id)?;
        self.delete_api_key(&format!("mcp:{server_id}"))
    }

    fn has_mcp_secret(&self, server_id: &str) -> Result<bool, String> {
        Ok(self.get_mcp_secret(server_id)?.is_some())
    }
}

#[derive(Default)]
pub struct MemorySecretStore {
    entries: Mutex<HashMap<String, Zeroizing<String>>>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }
}

fn validate_provider_id(provider_id: &str) -> Result<(), String> {
    let trimmed = provider_id.trim();
    if trimmed.is_empty() || trimmed.len() > 256 || trimmed.contains(['\0', '\r', '\n']) {
        return Err("服务商标识无效".into());
    }
    Ok(())
}

fn validate_secret_value(api_key: &str) -> Result<&str, String> {
    let trimmed = api_key.trim();
    if trimmed.is_empty() {
        return Err("API 密钥不能为空".into());
    }
    if trimmed.len() > 2048 || trimmed.contains(['\0', '\r', '\n']) {
        return Err("API 密钥长度或字符无效".into());
    }
    Ok(trimmed)
}

impl SecretStore for MemorySecretStore {
    fn get_api_key(&self, provider_id: &str) -> Result<Option<Zeroizing<String>>, String> {
        validate_provider_id(provider_id)?;
        let guard = self
            .entries
            .lock()
            .map_err(|_| "内存密钥仓锁异常".to_string())?;
        Ok(guard.get(provider_id).cloned())
    }

    fn set_api_key(&self, provider_id: &str, api_key: &str) -> Result<(), String> {
        validate_provider_id(provider_id)?;
        let clean = validate_secret_value(api_key)?;
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| "内存密钥仓锁异常".to_string())?;
        guard.insert(provider_id.to_string(), Zeroizing::new(clean.to_string()));
        Ok(())
    }

    fn delete_api_key(&self, provider_id: &str) -> Result<(), String> {
        validate_provider_id(provider_id)?;
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| "内存密钥仓锁异常".to_string())?;
        guard.remove(provider_id);
        Ok(())
    }
}

#[cfg(windows)]
mod wincred {
    use super::{validate_provider_id, validate_secret_value, SecretStore};
    use std::{ffi::c_void, ptr, slice};
    use windows::{
        core::{w, HRESULT, PCWSTR, PWSTR},
        Win32::{
            Foundation::{CloseHandle, ERROR_NOT_FOUND, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0},
            Security::Credentials::{
                CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW,
                CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            },
            System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
        },
    };
    use zeroize::{Zeroize, Zeroizing};

    #[cfg(not(test))]
    const TARGET_PREFIX: &str = "SuDex/provider-key/v1/";
    #[cfg(test)]
    const TARGET_PREFIX: &str = "SuDex/test-provider-key/v1/";

    #[cfg(not(test))]
    const MCP_TARGET_PREFIX: &str = "SuDex/mcp-secret/v1/";
    #[cfg(test)]
    const MCP_TARGET_PREFIX: &str = "SuDex/test-mcp-secret/v1/";

    #[derive(Default)]
    pub struct WinCredSecretStore;

    impl WinCredSecretStore {
        pub fn new() -> Self {
            Self
        }

        fn encode_target_with_prefix(prefix: &str, id: &str) -> Result<Vec<u16>, String> {
            validate_provider_id(id)?;
            let hex_id: String = id.bytes().map(|byte| format!("{byte:02x}")).collect();
            let target = format!("{prefix}{hex_id}");
            Ok(target.encode_utf16().chain([0]).collect())
        }

        fn read_target(target: &[u16]) -> Result<Option<Zeroizing<String>>, String> {
            let _lock = VaultLock::acquire()?;
            let mut entry = ptr::null_mut();
            match unsafe {
                CredReadW(
                    PCWSTR(target.as_ptr()),
                    CRED_TYPE_GENERIC,
                    None,
                    &mut entry,
                )
            } {
                Ok(()) => (),
                Err(err) if is_not_found(&err) => return Ok(None),
                Err(err) => return Err(vault_error(err)),
            }
            let _buffer = CredentialBuffer(entry.cast());
            let maybe_bytes = unsafe { entry.as_mut().and_then(|cred| blob_bytes(cred)) };
            Ok(maybe_bytes.and_then(|bytes| {
                let parsed = std::str::from_utf8(bytes)
                    .ok()
                    .map(|text| Zeroizing::new(text.to_owned()));
                bytes.zeroize();
                parsed
            }))
        }

        fn write_target(mut target: Vec<u16>, secret: &str) -> Result<(), String> {
            let clean = validate_secret_value(secret)?;
            if clean.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
                return Err("密钥超出 Windows 凭据箱容量上限".into());
            }
            let _lock = VaultLock::acquire()?;
            let mut blob = Zeroizing::new(clean.to_owned());
            let credential = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                TargetName: PWSTR(target.as_mut_ptr()),
                CredentialBlobSize: blob.len() as u32,
                CredentialBlob: unsafe { blob.as_mut_vec().as_mut_ptr() },
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                ..Default::default()
            };
            unsafe { CredWriteW(&credential, 0) }.map_err(vault_error)
        }

        fn delete_target(target: &[u16]) -> Result<(), String> {
            let _lock = VaultLock::acquire()?;
            match unsafe { CredDeleteW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None) } {
                Ok(()) => Ok(()),
                Err(err) if is_not_found(&err) => Ok(()),
                Err(err) => Err(vault_error(err)),
            }
        }
    }

    impl SecretStore for WinCredSecretStore {
        fn get_api_key(&self, provider_id: &str) -> Result<Option<Zeroizing<String>>, String> {
            let target = Self::encode_target_with_prefix(TARGET_PREFIX, provider_id)?;
            Self::read_target(&target)
        }

        fn set_api_key(&self, provider_id: &str, api_key: &str) -> Result<(), String> {
            let target = Self::encode_target_with_prefix(TARGET_PREFIX, provider_id)?;
            Self::write_target(target, api_key)
        }

        fn delete_api_key(&self, provider_id: &str) -> Result<(), String> {
            let target = Self::encode_target_with_prefix(TARGET_PREFIX, provider_id)?;
            Self::delete_target(&target)
        }

        fn get_mcp_secret(&self, server_id: &str) -> Result<Option<Zeroizing<String>>, String> {
            let target = Self::encode_target_with_prefix(MCP_TARGET_PREFIX, server_id)?;
            Self::read_target(&target)
        }

        fn set_mcp_secret(&self, server_id: &str, secret: &str) -> Result<(), String> {
            let target = Self::encode_target_with_prefix(MCP_TARGET_PREFIX, server_id)?;
            Self::write_target(target, secret)
        }

        fn delete_mcp_secret(&self, server_id: &str) -> Result<(), String> {
            let target = Self::encode_target_with_prefix(MCP_TARGET_PREFIX, server_id)?;
            Self::delete_target(&target)
        }
    }

    unsafe fn blob_bytes(credential: &mut CREDENTIALW) -> Option<&mut [u8]> {
        let len = credential.CredentialBlobSize;
        if credential.CredentialBlob.is_null() || len == 0 || len > CRED_MAX_CREDENTIAL_BLOB_SIZE {
            return None;
        }
        Some(slice::from_raw_parts_mut(
            credential.CredentialBlob,
            len as usize,
        ))
    }

    fn is_not_found(error: &windows::core::Error) -> bool {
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

    struct VaultLock(HANDLE);

    impl VaultLock {
        fn acquire() -> Result<Self, String> {
            let handle =
                unsafe { CreateMutexW(None, false, w!(r"Local\SuDex.ProviderCredential.v1")) }
                    .map_err(vault_error)?;
            let wait = unsafe { WaitForSingleObject(handle, 1500) };
            if matches!(wait, WAIT_OBJECT_0 | WAIT_ABANDONED) {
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
}

#[cfg(windows)]
pub use wincred::WinCredSecretStore;

pub fn default_provider_templates() -> Vec<ProviderProfile> {
    vec![
        ProviderProfile {
            id: "openai".into(),
            name: "OpenAI".into(),
            protocol: WireProtocol::OpenAiResponses,
            endpoint: "https://api.openai.com/v1".into(),
            has_api_key: false,
            is_local_loopback: false,
            models: vec![
                ModelOption {
                    id: "gpt-6.2-astra".into(),
                    label: "GPT-6.2 Astra".into(),
                },
                ModelOption {
                    id: "gpt-6.2-sol".into(),
                    label: "GPT-6.2 Sol".into(),
                },
                ModelOption {
                    id: "gpt-5.5".into(),
                    label: "GPT-5.5".into(),
                },
                ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                },
            ],
            default_model: "gpt-6.2-sol".into(),
            external_consent_granted: false,
            verified_at: None,
            capabilities: ModelCapabilities {
                supports_tools: true,
                supports_vision: true,
                supports_reasoning: true,
                context_window: None,
                ..Default::default()
            },
        },
        ProviderProfile {
            id: "anthropic".into(),
            name: "Anthropic Claude".into(),
            protocol: WireProtocol::AnthropicMessages,
            endpoint: "https://api.anthropic.com/v1".into(),
            has_api_key: false,
            is_local_loopback: false,
            models: vec![
                ModelOption {
                    id: "claude-sonnet-4-6".into(),
                    label: "Claude Sonnet 4.6".into(),
                },
                ModelOption {
                    id: "claude-opus-4-6".into(),
                    label: "Claude Opus 4.6".into(),
                },
                ModelOption {
                    id: "claude-opus-5-5".into(),
                    label: "Claude Opus 5.5".into(),
                },
                ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude Sonnet 4.5".into(),
                },
            ],
            default_model: "claude-sonnet-4-6".into(),
            external_consent_granted: false,
            verified_at: None,
            capabilities: ModelCapabilities {
                supports_tools: true,
                supports_vision: true,
                supports_reasoning: true,
                context_window: None,
                ..Default::default()
            },
        },
        ProviderProfile {
            id: "deepseek".into(),
            name: "DeepSeek / OpenAI 兼容".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://api.deepseek.com/v1".into(),
            has_api_key: false,
            is_local_loopback: false,
            models: vec![
                ModelOption {
                    id: "deepseek-v4-pro".into(),
                    label: "DeepSeek V4 Pro".into(),
                },
                ModelOption {
                    id: "deepseek-flash".into(),
                    label: "DeepSeek V4.1 Flash".into(),
                },
                ModelOption {
                    id: "deepseek-chat".into(),
                    label: "DeepSeek V3.2".into(),
                },
                ModelOption {
                    id: "deepseek-reasoner".into(),
                    label: "DeepSeek R1".into(),
                },
            ],
            default_model: "deepseek-v4-pro".into(),
            external_consent_granted: false,
            verified_at: None,
            capabilities: ModelCapabilities {
                supports_tools: true,
                supports_vision: false,
                supports_reasoning: true,
                context_window: None,
                ..Default::default()
            },
        },
        ProviderProfile {
            id: "openrouter".into(),
            name: "OpenRouter".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "https://openrouter.ai/api/v1".into(),
            has_api_key: false,
            is_local_loopback: false,
            models: vec![
                ModelOption {
                    id: "openai/gpt-6.2-sol".into(),
                    label: "OpenRouter · GPT-6.2 Sol".into(),
                },
                ModelOption {
                    id: "anthropic/claude-sonnet-4-6".into(),
                    label: "OpenRouter · Claude Sonnet 4.6".into(),
                },
                ModelOption {
                    id: "openai/gpt-5.4".into(),
                    label: "OpenRouter · GPT-5.4".into(),
                },
            ],
            default_model: "openai/gpt-6.2-sol".into(),
            external_consent_granted: false,
            verified_at: None,
            capabilities: ModelCapabilities {
                supports_tools: true,
                supports_vision: true,
                supports_reasoning: true,
                context_window: None,
                ..Default::default()
            },
        },
        ProviderProfile {
            id: "ollama".into(),
            name: "Ollama 本地".into(),
            protocol: WireProtocol::OpenAiChatCompletions,
            endpoint: "http://127.0.0.1:11434/v1".into(),
            has_api_key: false,
            is_local_loopback: true,
            models: vec![
                ModelOption {
                    id: "qwen2.5-coder:14b".into(),
                    label: "Qwen 2.5 Coder 14B".into(),
                },
                ModelOption {
                    id: "deepseek-r1:14b".into(),
                    label: "DeepSeek R1 14B (本地)".into(),
                },
            ],
            default_model: "qwen2.5-coder:14b".into(),
            external_consent_granted: true,
            verified_at: None,
            capabilities: ModelCapabilities {
                supports_tools: true,
                supports_vision: false,
                supports_reasoning: true,
                context_window: Some(32_768),
                ..Default::default()
            },
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_validation_enforces_https_except_loopback() {
        assert!(validate_endpoint("https://api.openai.com/v1/responses").is_ok());
        assert!(!validate_endpoint("https://api.openai.com/v1/responses")
            .unwrap()
            .is_local_loopback);
        assert!(validate_endpoint("http://127.0.0.1:11434/v1/chat/completions")
            .unwrap()
            .is_local_loopback);
        assert!(validate_endpoint("http://localhost:8080/v1")
            .unwrap()
            .is_local_loopback);
        assert!(validate_endpoint("http://[::1]:8080/v1")
            .unwrap()
            .is_local_loopback);
        assert!(validate_endpoint("http://api.openai.com/v1/responses").is_err());
        assert!(validate_endpoint("http://localhost.evil.com/v1").is_err());
        assert!(validate_endpoint("http://localhost@evil.com/v1").is_err());
        assert!(validate_endpoint("https://user:pass@api.openai.com/v1").is_err());
        assert!(validate_endpoint("https://evil.com\\@127.0.0.1/v1").is_err());
        assert!(validate_endpoint("https://api.openai.com\\v1\\responses").is_err());
        assert!(validate_endpoint("https://api.openai.com/v1?x=\x07").is_err());
    }

    #[test]
    fn resolve_request_and_models_url_handles_base_full_and_cross_protocol_paths() {
        // OpenAI Responses
        assert_eq!(
            resolve_request_url("https://zzz.suyi92.com/v1", WireProtocol::OpenAiResponses)
                .unwrap()
                .url,
            "https://zzz.suyi92.com/v1/responses"
        );
        assert_eq!(
            resolve_request_url("https://zzz.suyi92.com/v1/", WireProtocol::OpenAiResponses)
                .unwrap()
                .url,
            "https://zzz.suyi92.com/v1/responses"
        );
        assert_eq!(
            resolve_request_url("https://zzz.suyi92.com", WireProtocol::OpenAiResponses)
                .unwrap()
                .url,
            "https://zzz.suyi92.com/v1/responses"
        );
        assert_eq!(
            resolve_request_url("https://host.example/api/v1", WireProtocol::OpenAiResponses)
                .unwrap()
                .url,
            "https://host.example/api/v1/responses"
        );
        assert_eq!(
            resolve_request_url(
                "https://api.openai.com/v1/responses",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .url,
            "https://api.openai.com/v1/responses"
        );

        // OpenAI Chat Completions
        assert_eq!(
            resolve_request_url(
                "https://zzz.suyi92.com/v1",
                WireProtocol::OpenAiChatCompletions
            )
            .unwrap()
            .url,
            "https://zzz.suyi92.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_request_url("https://api.deepseek.com", WireProtocol::OpenAiChatCompletions)
                .unwrap()
                .url,
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_request_url(
                "https://api.deepseek.com/chat/completions",
                WireProtocol::OpenAiChatCompletions
            )
            .unwrap()
            .url,
            "https://api.deepseek.com/chat/completions"
        );

        // Anthropic Messages
        assert_eq!(
            resolve_request_url("https://api.anthropic.com", WireProtocol::AnthropicMessages)
                .unwrap()
                .url,
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_request_url("https://api.anthropic.com/v1", WireProtocol::AnthropicMessages)
                .unwrap()
                .url,
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_request_url(
                "https://api.anthropic.com/v1/messages",
                WireProtocol::AnthropicMessages
            )
            .unwrap()
            .url,
            "https://api.anthropic.com/v1/messages"
        );

        // Cross-protocol switching replaces old trailing suffix cleanly
        assert_eq!(
            resolve_request_url(
                "https://host.example/v1/chat/completions",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .url,
            "https://host.example/v1/responses"
        );
        assert_eq!(
            resolve_request_url(
                "https://host.example/v1/responses",
                WireProtocol::OpenAiChatCompletions
            )
            .unwrap()
            .url,
            "https://host.example/v1/chat/completions"
        );
        assert_eq!(
            resolve_request_url(
                "https://host.example/v1/messages",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .url,
            "https://host.example/v1/responses"
        );

        // Models URL resolution
        assert_eq!(
            resolve_models_url("https://zzz.suyi92.com/v1", WireProtocol::OpenAiResponses)
                .unwrap()
                .url,
            "https://zzz.suyi92.com/v1/models"
        );
        assert_eq!(
            resolve_models_url(
                "https://zzz.suyi92.com/v1/responses",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .url,
            "https://zzz.suyi92.com/v1/models"
        );
        assert_eq!(
            resolve_models_url(
                "https://api.deepseek.com/chat/completions",
                WireProtocol::OpenAiChatCompletions
            )
            .unwrap()
            .url,
            "https://api.deepseek.com/v1/models"
        );
        assert_eq!(
            resolve_models_url(
                "https://openrouter.ai/api/v1",
                WireProtocol::OpenAiChatCompletions
            )
            .unwrap()
            .url,
            "https://openrouter.ai/api/v1/models"
        );
        assert_eq!(
            resolve_models_url(
                "https://host.example/v1/models",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .url,
            "https://host.example/v1/models"
        );

        // Display URL sanitization strips query, fragment, userinfo (including protocol-relative)
        assert_eq!(
            sanitize_url_for_display("https://user:secret@host.example:8443/v1/responses?api_key=sk-123#frag"),
            "https://host.example:8443/v1/responses"
        );
        assert_eq!(
            sanitize_url_for_display("//user:pass@evil.example/v1/responses?api_key=sk-123#frag"),
            "//evil.example/v1/responses"
        );
        assert_eq!(
            resolve_request_url(
                "https://host.example/v1?api-version=2025-04-01",
                WireProtocol::OpenAiResponses
            )
            .unwrap()
            .display_url,
            "https://host.example/v1/responses"
        );
        assert!(resolve_request_url("http://evil.example/v1", WireProtocol::OpenAiResponses).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn wincred_roundtrip_and_cleanup() {
        let store = WinCredSecretStore::new();
        let pid = format!("unit-test-{}", std::process::id());
        let _ = store.delete_api_key(&pid);
        assert!(!store.has_api_key(&pid).unwrap());
        store.set_api_key(&pid, "sk-test-密钥-123").unwrap();
        assert!(store.has_api_key(&pid).unwrap());
        assert_eq!(
            store.get_api_key(&pid).unwrap().unwrap().as_str(),
            "sk-test-密钥-123"
        );
        store.delete_api_key(&pid).unwrap();
        assert!(!store.has_api_key(&pid).unwrap());
    }
}
