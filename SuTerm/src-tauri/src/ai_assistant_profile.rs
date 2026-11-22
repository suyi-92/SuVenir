use reqwest::Url;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::Read,
    path::Path,
    path::PathBuf,
};
use tauri::Manager;
use uuid::Uuid;
use zeroize::Zeroizing;

const MAX_LEGACY_BYTES: u64 = 8 * 1024;
const MAX_PROFILES_BYTES: u64 = 1024 * 1024;
const MAX_NAME_LENGTH: usize = 64;
const MAX_KEY_BYTES: usize = 2560;
const CHAT_COMPLETIONS_PATH: &str = "/chat/completions";
const VAULT_NAMESPACE: &str = "SuTerm/AI/chat-completions";
const PROFILES_VERSION: u32 = 2;
const READ_ERROR: &str = "无法读取已保存的助手配置。";
const WRITE_ERROR: &str = "无法保存助手配置。";
const REVISION_ERROR: &str = "助手配置已变更，请重新读取后再试。";
const MISSING_KEY: &str = "保存的 API 密钥不可用，请在应用设置中重新确认。";
const LEGACY_READ_ERROR: &str = "无法读取旧版助手配置。请修复原配置后重试。";
const LEGACY_KEY_ERROR: &str = "无法读取旧版助手配置的 API 密钥。请修复 Windows 凭据后重试。";
const MIGRATION_ERROR: &str = "无法迁移助手配置。原配置及凭据已保留，请重试。";

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    #[default]
    System,
    Local,
    Direct,
}

impl ProxyMode {
    fn is_default(&self) -> bool {
        matches!(self, Self::System)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    id: Option<Uuid>,
    name: String,
    endpoint: String,
    model: String,
    #[serde(default)]
    proxy_mode: ProxyMode,
    expected_revision: Option<Uuid>,
    key_action: KeyAction,
    #[serde(default, deserialize_with = "deserialize_key")]
    api_key: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelsInput {
    id: Option<Uuid>,
    endpoint: String,
    #[serde(default)]
    proxy_mode: ProxyMode,
    expected_revision: Option<Uuid>,
    key_action: KeyAction,
    #[serde(default, deserialize_with = "deserialize_key")]
    api_key: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestInput {
    id: Option<Uuid>,
    endpoint: String,
    model: String,
    #[serde(default)]
    proxy_mode: ProxyMode,
    expected_revision: Option<Uuid>,
    key_action: KeyAction,
    #[serde(default, deserialize_with = "deserialize_key")]
    api_key: Option<Zeroizing<String>>,
}

fn deserialize_key<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Zeroizing<String>>, D::Error> {
    Option::<String>::deserialize(deserializer).map(|key| key.map(Zeroizing::new))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum KeyAction {
    Keep,
    Replace,
    Remove,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMetadata {
    id: Uuid,
    name: String,
    endpoint: String,
    model: String,
    proxy_mode: ProxyMode,
    revision: Uuid,
    connection_revision: Uuid,
    has_key: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacyProfile {
    endpoint: String,
    model: String,
    revision: Uuid,
    credential_slot: Option<Slot>,
}

// The file stores only metadata. The inactive credential is written first so
// that an interrupted replacement leaves the previous profile usable.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: Uuid,
    name: String,
    endpoint: String,
    model: String,
    #[serde(default, skip_serializing_if = "ProxyMode::is_default")]
    proxy_mode: ProxyMode,
    revision: Uuid,
    connection_revision: Uuid,
    credential_slot: Option<Slot>,
}

impl Profile {
    fn metadata(&self) -> ProfileMetadata {
        ProfileMetadata {
            id: self.id,
            name: self.name.clone(),
            endpoint: self.endpoint.clone(),
            model: self.model.clone(),
            proxy_mode: self.proxy_mode,
            revision: self.revision,
            connection_revision: self.connection_revision,
            // Settings can replace or remove an unavailable vault entry.
            has_key: self.credential_slot.is_some(),
        }
    }

    fn credential_binding(&self) -> String {
        credential_binding(
            Some(self.id),
            self.connection_revision,
            &self.endpoint,
            &self.model,
        )
    }
}

fn credential_binding(id: Option<Uuid>, revision: Uuid, endpoint: &str, model: &str) -> String {
    let mut digest = Sha256::new();
    if let Some(id) = id {
        digest.update(id.as_bytes());
    }
    digest.update(revision.as_bytes());
    digest.update(endpoint.as_bytes());
    digest.update([0]);
    digest.update(model.as_bytes());
    format!("{:x}", digest.finalize())
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::ai_assistant) enum Slot {
    A,
    B,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Profiles {
    version: u32,
    profiles: Vec<Profile>,
    default_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pending_cleanup: Vec<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    migrated_revision: Option<Uuid>,
}

impl Default for Profiles {
    fn default() -> Self {
        Self {
            version: PROFILES_VERSION,
            profiles: Vec::new(),
            default_id: None,
            pending_cleanup: Vec::new(),
            migrated_revision: None,
        }
    }
}

impl Profiles {
    pub(super) fn metadata(&self) -> Vec<ProfileMetadata> {
        self.profiles.iter().map(Profile::metadata).collect()
    }

    pub(super) fn default_id(&self) -> Option<Uuid> {
        self.default_id
    }

    pub(super) fn connection_revision(&self, id: Uuid) -> Option<Uuid> {
        self.profiles
            .iter()
            .find(|profile| profile.id == id)
            .map(|profile| profile.connection_revision)
    }

    fn profile(&self, id: Uuid) -> Result<&Profile, String> {
        self.profiles
            .iter()
            .find(|profile| profile.id == id)
            .ok_or_else(|| REVISION_ERROR.into())
    }

    fn expected(
        &self,
        id: Option<Uuid>,
        revision: Option<Uuid>,
    ) -> Result<Option<&Profile>, String> {
        match (id, revision) {
            (None, None) => Ok(None),
            (Some(id), Some(revision)) => {
                let profile = self.profile(id)?;
                if profile.revision != revision {
                    return Err(REVISION_ERROR.into());
                }
                Ok(Some(profile))
            }
            _ => Err(REVISION_ERROR.into()),
        }
    }

    fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        self.version == PROFILES_VERSION
            && self.profiles.iter().all(|profile| {
                ids.insert(profile.id)
                    && valid_name(&profile.name)
                    && valid_connection(&profile.endpoint, &profile.model)
            })
            && self.default_id.is_none_or(|id| ids.contains(&id))
            && self.pending_cleanup.iter().collect::<HashSet<_>>().len()
                == self.pending_cleanup.len()
    }

    fn mark_cleanup(&mut self, id: Uuid) {
        if !self.pending_cleanup.contains(&id) {
            self.pending_cleanup.push(id);
        }
    }
}

pub(super) struct Snapshot {
    pub(super) endpoint: Url,
    pub(super) model: String,
    pub(super) proxy_mode: ProxyMode,
    pub(super) api_key: Option<Zeroizing<String>>,
}

pub(super) struct EmbeddingsTarget {
    pub(super) profile_id: Uuid,
    pub(super) connection_revision: Uuid,
    pub(super) endpoint: Url,
    pub(super) proxy_mode: ProxyMode,
    pub(super) api_key: Option<Zeroizing<String>>,
}

pub(in crate::ai_assistant) fn is_loopback_http(url: &Url) -> bool {
    if url.scheme() != "http" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    if let Some(ipv6) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        return ipv6
            .parse::<std::net::Ipv6Addr>()
            .is_ok_and(|ip| ip.is_loopback());
    }
    host.parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| ip.is_loopback())
}

pub(super) fn parse_endpoint(raw: &str) -> Result<Url, String> {
    let invalid =
        || "请输入 HTTPS 基础地址或本机回环 HTTP（127.0.0.1 / [::1] / localhost）网址。".to_string();
    let raw = raw.trim();
    if raw.len() > 2048
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || raw.contains('\\')
    {
        return Err(invalid());
    }
    let scheme_len = if raw
        .get(..8)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
    {
        8
    } else if raw
        .get(..7)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("http://"))
    {
        7
    } else {
        return Err(invalid());
    };
    let authority = raw[scheme_len..]
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let mut url = Url::parse(raw).map_err(|_| invalid())?;
    if authority.is_empty()
        || authority.contains('@')
        || authority.ends_with(':')
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.port() == Some(0)
        || url.query().is_some()
        || url.fragment().is_some()
        || (scheme_len == 7 && !is_loopback_http(&url))
    {
        return Err(invalid());
    }
    let path = url.path().trim_end_matches('/');
    let path = if path.is_empty() {
        "/v1/chat/completions".to_owned()
    } else if path.ends_with(CHAT_COMPLETIONS_PATH) {
        path.to_owned()
    } else {
        format!("{path}{CHAT_COMPLETIONS_PATH}")
    };
    url.set_path(&path);
    if url.as_str().len() > 2048 {
        return Err(invalid());
    }
    Ok(url)
}

pub(super) fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 128
        && !model.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub(in crate::ai_assistant) fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_KEY_BYTES
        && key.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && name.chars().count() <= MAX_NAME_LENGTH
        && !name.chars().any(char::is_control)
}

fn valid_connection(endpoint: &str, model: &str) -> bool {
    parse_endpoint(endpoint).is_ok_and(|url| url.as_str() == endpoint) && valid_model(model)
}

fn draft_model(raw: &str) -> Result<String, String> {
    let model = raw.trim();
    if !valid_model(model) {
        return Err("请输入有效的模型名称。".into());
    }
    Ok(model.to_owned())
}

pub(in crate::ai_assistant) fn read_json<T: DeserializeOwned>(
    path: &Path,
    limit: u64,
    error_message: &str,
) -> Result<Option<T>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(error_message.into()),
    };
    let mut body = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut body)
        .map_err(|_| error_message)?;
    if body.len() as u64 > limit {
        return Err(error_message.into());
    }
    serde_json::from_slice(&body)
        .map(Some)
        .map_err(|_| error_message.into())
}

pub(super) struct Store {
    path: PathBuf,
    legacy_path: PathBuf,
    vault_namespace: String,
}

impl Store {
    pub(super) fn for_app(app: &tauri::AppHandle) -> Result<Self, String> {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| "无法定位助手配置目录。")?;
        Ok(Self::new(&root, VAULT_NAMESPACE.into()))
    }

    fn new(root: &Path, vault_namespace: String) -> Self {
        Self {
            path: root.join("assistant-profiles-v2.json"),
            legacy_path: root.join("assistant-profile-v1.json"),
            vault_namespace,
        }
    }

    // All store operations and activation transitions share this lock.
    // Windows app instances in the same session also share the lock.
    pub(super) fn lock() -> Result<platform::Lock, String> {
        platform::lock()
    }

    fn legacy_namespace(&self) -> String {
        format!("{}/v1", self.vault_namespace)
    }

    fn profile_namespace(&self, id: Uuid) -> String {
        format!("{}/v2/{id}", self.vault_namespace)
    }

    pub(super) fn load(&self) -> Result<Profiles, String> {
        if let Some(mut profiles) =
            read_json::<Profiles>(&self.path, MAX_PROFILES_BYTES, READ_ERROR)?
        {
            if !profiles.valid() {
                return Err(READ_ERROR.into());
            }
            self.finish_cleanup(&mut profiles);
            return Ok(profiles);
        }
        let Some(legacy) = self.read_legacy()? else {
            return Ok(Profiles::default());
        };
        self.migrate(legacy)
    }

    fn read_legacy(&self) -> Result<Option<LegacyProfile>, String> {
        let legacy =
            read_json::<LegacyProfile>(&self.legacy_path, MAX_LEGACY_BYTES, LEGACY_READ_ERROR)?;
        if legacy
            .as_ref()
            .is_some_and(|profile| !valid_connection(&profile.endpoint, &profile.model))
        {
            return Err(LEGACY_READ_ERROR.into());
        }
        Ok(legacy)
    }

    fn migrate(&self, legacy: LegacyProfile) -> Result<Profiles, String> {
        let id = legacy.revision;
        let profile = Profile {
            id,
            name: "原有配置".into(),
            endpoint: legacy.endpoint,
            model: legacy.model,
            proxy_mode: ProxyMode::default(),
            revision: legacy.revision,
            connection_revision: legacy.revision,
            credential_slot: legacy.credential_slot.map(|_| Slot::A),
        };
        if let Some(slot) = legacy.credential_slot {
            let binding =
                credential_binding(None, legacy.revision, &profile.endpoint, &profile.model);
            let key = platform::read(&self.legacy_namespace(), slot, &binding)
                .map_err(|_| LEGACY_KEY_ERROR)?
                .ok_or(LEGACY_KEY_ERROR)?;
            platform::write(
                &self.profile_namespace(id),
                Slot::A,
                &profile.credential_binding(),
                &key,
            )
            .map_err(|_| MIGRATION_ERROR)?;
        }
        let mut profiles = Profiles {
            version: PROFILES_VERSION,
            profiles: vec![profile],
            default_id: Some(id),
            pending_cleanup: Vec::new(),
            migrated_revision: Some(legacy.revision),
        };
        if self.commit(&profiles).is_err() {
            // The stable migrated ID also lets a retry reuse the same staged slot.
            self.clean_inactive(id, None);
            return Err(MIGRATION_ERROR.into());
        }
        self.finish_cleanup(&mut profiles);
        Ok(profiles)
    }

    fn commit(&self, profiles: &Profiles) -> Result<(), String> {
        use std::io::Write;
        let parent = self.path.parent().ok_or(WRITE_ERROR)?;
        let body = serde_json::to_vec(profiles).map_err(|_| WRITE_ERROR)?;
        if body.len() as u64 > MAX_PROFILES_BYTES {
            return Err("已保存的助手配置超过大小上限。".into());
        }
        fs::create_dir_all(parent).map_err(|_| WRITE_ERROR)?;
        let mut stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_ERROR)?;
        stage.write_all(&body).map_err(|_| WRITE_ERROR)?;
        stage.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
        platform::persist(stage, &self.path)
    }

    fn finish_cleanup(&self, profiles: &mut Profiles) {
        let start_count = profiles.pending_cleanup.len();
        profiles.pending_cleanup.retain(|id| {
            let active = profiles
                .profiles
                .iter()
                .find(|profile| profile.id == *id)
                .and_then(|profile| profile.credential_slot);
            !self.clean_inactive(*id, active)
        });
        let retired_legacy = profiles
            .migrated_revision
            .is_some_and(|revision| self.retire_legacy(revision));
        if retired_legacy {
            profiles.migrated_revision = None;
        }
        if retired_legacy || start_count != profiles.pending_cleanup.len() {
            // Cleanup is idempotent if this metadata update is interrupted.
            let _ = self.commit(profiles);
        }
    }

    fn retire_legacy(&self, revision: Uuid) -> bool {
        match self.read_legacy() {
            Ok(Some(legacy)) if legacy.revision == revision => (),
            Ok(_) => return true,
            Err(_) => return false,
        };
        let namespace = self.legacy_namespace();
        for slot in [Slot::A, Slot::B] {
            if platform::delete(&namespace, slot).is_err() {
                return false;
            }
        }
        fs::remove_file(&self.legacy_path).is_ok()
    }

    fn key(&self, profile: &Profile) -> Result<Option<Zeroizing<String>>, String> {
        match profile.credential_slot {
            Some(slot) => platform::read(
                &self.profile_namespace(profile.id),
                slot,
                &profile.credential_binding(),
            )?
            .map(Some)
            .ok_or_else(|| MISSING_KEY.into()),
            None => Ok(None),
        }
    }

    fn resolve_key(
        &self,
        profile: Option<&Profile>,
        endpoint: &Url,
        action: KeyAction,
        api_key: Option<Zeroizing<String>>,
    ) -> Result<Option<Zeroizing<String>>, String> {
        match (action, api_key) {
            (KeyAction::Keep, None) => match profile {
                Some(profile)
                    if profile.credential_slot.is_some()
                        && profile.endpoint != endpoint.as_str() =>
                {
                    Err("更换助手地址时，请重新填写或移除 API 密钥。".into())
                }
                Some(profile) => self.key(profile),
                None => Ok(None),
            },
            (KeyAction::Replace, Some(key)) if valid_key(&key) => Ok(Some(key)),
            (KeyAction::Replace, _) => Err(format!(
                "API 密钥须为 1–{MAX_KEY_BYTES} 字节的可见 ASCII 字符。"
            )),
            (KeyAction::Remove, None) => Ok(None),
            _ => Err("API 密钥操作无效。".into()),
        }
    }

    fn clean_inactive(&self, id: Uuid, active: Option<Slot>) -> bool {
        let namespace = self.profile_namespace(id);
        let mut cleaned = true;
        for slot in [Slot::A, Slot::B] {
            if Some(slot) != active && platform::delete(&namespace, slot).is_err() {
                cleaned = false;
            }
        }
        cleaned
    }

    pub(super) fn save(&self, profiles: &mut Profiles, input: ProfileInput) -> Result<(), String> {
        let name = input.name.trim();
        if !valid_name(name) {
            return Err(format!("请输入 1–{MAX_NAME_LENGTH} 字符的配置名称。"));
        }
        let endpoint = parse_endpoint(&input.endpoint)?;
        let model = draft_model(&input.model)?;
        let previous = profiles.expected(input.id, input.expected_revision)?;
        let unchanged_connection = previous.filter(|profile| {
            profile.endpoint == endpoint.as_str()
                && profile.model == model
                && profile.proxy_mode == input.proxy_mode
                && input.api_key.is_none()
                && (matches!(input.key_action, KeyAction::Keep)
                    || matches!(input.key_action, KeyAction::Remove)
                        && profile.credential_slot.is_none())
        });
        if let Some(profile) = unchanged_connection {
            if profile.name == name {
                return Ok(());
            }
            let profile = profiles
                .profiles
                .iter_mut()
                .find(|p| Some(p.id) == input.id)
                .ok_or(REVISION_ERROR)?;
            profile.name = name.to_owned();
            profile.revision = Uuid::new_v4();
            return self.commit(profiles);
        }

        let key = self.resolve_key(previous, &endpoint, input.key_action, input.api_key)?;
        let id = input.id.unwrap_or_else(Uuid::new_v4);
        let active = previous.and_then(|profile| profile.credential_slot);
        let candidate = Profile {
            id,
            name: name.to_owned(),
            endpoint: endpoint.to_string(),
            model,
            proxy_mode: input.proxy_mode,
            revision: Uuid::new_v4(),
            connection_revision: Uuid::new_v4(),
            credential_slot: key.as_ref().map(|_| {
                if active == Some(Slot::A) {
                    Slot::B
                } else {
                    Slot::A
                }
            }),
        };
        if let (Some(slot), Some(key)) = (candidate.credential_slot, key.as_ref()) {
            // A crash between CredWriteW and the metadata update must leave
            // enough information to clean the new slot, even for a new ID.
            profiles.mark_cleanup(id);
            self.commit(profiles)?;
            if let Err(error) = platform::write(
                &self.profile_namespace(id),
                slot,
                &candidate.credential_binding(),
                key,
            ) {
                self.finish_cleanup(profiles);
                return Err(error);
            }
        } else if active.is_some() {
            profiles.mark_cleanup(id);
        }
        if let Some(previous) = profiles
            .profiles
            .iter_mut()
            .find(|profile| profile.id == id)
        {
            *previous = candidate;
        } else {
            profiles.profiles.push(candidate);
        }
        if let Err(error) = self.commit(profiles) {
            self.clean_inactive(id, active);
            return Err(error);
        }
        self.finish_cleanup(profiles);
        Ok(())
    }

    pub(super) fn delete(
        &self,
        profiles: &mut Profiles,
        id: Uuid,
        revision: Uuid,
    ) -> Result<(), String> {
        profiles.expected(Some(id), Some(revision))?;
        profiles.profiles.retain(|profile| profile.id != id);
        if profiles.default_id == Some(id) {
            profiles.default_id = None;
        }
        // Commit the removal before touching either credential slot. Keep the
        // ID until both slots are gone so an interruption can be recovered.
        profiles.mark_cleanup(id);
        self.commit(profiles)?;
        self.finish_cleanup(profiles);
        Ok(())
    }

    pub(super) fn set_default(
        &self,
        profiles: &mut Profiles,
        id: Uuid,
        revision: Uuid,
    ) -> Result<(), String> {
        profiles.expected(Some(id), Some(revision))?;
        if profiles.default_id == Some(id) {
            return Ok(());
        }
        profiles.default_id = Some(id);
        self.commit(profiles)
    }

    pub(super) fn models_request(
        &self,
        profiles: &Profiles,
        input: ModelsInput,
    ) -> Result<(Url, ProxyMode, Option<Zeroizing<String>>), String> {
        let mut endpoint = parse_endpoint(&input.endpoint)?;
        let profile = profiles.expected(input.id, input.expected_revision)?;
        let api_key = self.resolve_key(profile, &endpoint, input.key_action, input.api_key)?;
        let prefix = endpoint
            .path()
            .strip_suffix(CHAT_COMPLETIONS_PATH)
            .ok_or("无法定位模型列表接口。")?;
        endpoint.set_path(&format!("{prefix}/models"));
        Ok((endpoint, input.proxy_mode, api_key))
    }

    pub(super) fn test_request(
        &self,
        profiles: &Profiles,
        input: TestInput,
    ) -> Result<Snapshot, String> {
        let endpoint = parse_endpoint(&input.endpoint)?;
        let model = draft_model(&input.model)?;
        let profile = profiles.expected(input.id, input.expected_revision)?;
        let api_key = self.resolve_key(profile, &endpoint, input.key_action, input.api_key)?;
        Ok(Snapshot {
            endpoint,
            model,
            proxy_mode: input.proxy_mode,
            api_key,
        })
    }

    pub(super) fn snapshot(
        &self,
        profiles: &Profiles,
        id: Uuid,
        revision: Uuid,
    ) -> Result<Snapshot, String> {
        let profile = profiles.profile(id)?;
        if profile.connection_revision != revision {
            return Err(REVISION_ERROR.into());
        }
        let api_key = self.key(profile)?;
        Ok(Snapshot {
            endpoint: parse_endpoint(&profile.endpoint)?,
            model: profile.model.clone(),
            proxy_mode: profile.proxy_mode,
            api_key,
        })
    }

    pub(super) fn embeddings_request(
        &self,
        profiles: &Profiles,
        preferred_profile_id: Option<Uuid>,
        active_profile_id: Option<Uuid>,
    ) -> Result<EmbeddingsTarget, String> {
        let profile = if let Some(target_id) = preferred_profile_id {
            profiles
                .profiles
                .iter()
                .find(|p| p.id == target_id)
                .ok_or_else(|| "所选的向量检索 AI 配置不存在或已被删除，请在设置中重新选择。".to_string())?
        } else {
            active_profile_id
                .and_then(|id| profiles.profiles.iter().find(|p| p.id == id))
                .or_else(|| {
                    profiles
                        .default_id
                        .and_then(|id| profiles.profiles.iter().find(|p| p.id == id))
                })
                .or_else(|| profiles.profiles.first())
                .ok_or_else(|| "请先在 AI 助手设置中保存并选择用于向量检索的服务配置。".to_string())?
        };
        let mut endpoint = parse_endpoint(&profile.endpoint)?;
        let prefix = endpoint
            .path()
            .strip_suffix(CHAT_COMPLETIONS_PATH)
            .ok_or("无法定位向量嵌入接口。")?;
        endpoint.set_path(&format!("{prefix}/embeddings"));
        let api_key = self.key(profile)?;
        Ok(EmbeddingsTarget {
            profile_id: profile.id,
            connection_revision: profile.connection_revision,
            endpoint,
            proxy_mode: profile.proxy_mode,
            api_key,
        })
    }
}

#[cfg(windows)]
pub(in crate::ai_assistant) mod platform {
    use super::*;
    use std::{ffi::c_void, os::windows::ffi::OsStrExt, ptr, slice};
    use windows::{
        core::{w, HRESULT, PCWSTR, PWSTR},
        Win32::{
            Foundation::{CloseHandle, ERROR_NOT_FOUND, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0},
            Security::Credentials::{
                CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW,
                CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
            },
            Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH},
            System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject},
        },
    };
    use zeroize::Zeroize;

    const VAULT_ERROR: &str = "无法访问 Windows 凭据管理器。";

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain([0]).collect()
    }

    fn target(namespace: &str, slot: Slot) -> Vec<u16> {
        let slot = match slot {
            Slot::A => "a",
            Slot::B => "b",
        };
        wide(&format!("{namespace}/{slot}"))
    }

    fn missing(error: &windows::core::Error) -> bool {
        error.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0)
    }

    struct CredentialBuffer(*mut c_void);

    impl Drop for CredentialBuffer {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CredFree(self.0) };
            }
        }
    }

    pub(in crate::ai_assistant) fn read(
        namespace: &str,
        slot: Slot,
        binding: &str,
    ) -> Result<Option<Zeroizing<String>>, String> {
        let name = target(namespace, slot);
        let mut entry = ptr::null_mut();
        match unsafe { CredReadW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, None, &mut entry) } {
            Ok(()) => (),
            Err(error) if missing(&error) => return Ok(None),
            Err(_) => return Err(VAULT_ERROR.into()),
        }
        let _buffer = CredentialBuffer(entry.cast());
        let Some(credential) = (unsafe { entry.as_mut() }) else {
            return Ok(None);
        };
        if credential.CredentialBlob.is_null()
            || credential.CredentialBlobSize == 0
            || credential.CredentialBlobSize > CRED_MAX_CREDENTIAL_BLOB_SIZE
        {
            return Ok(None);
        }
        // CredReadW owns this writable blob until CredFree.
        let bytes = unsafe {
            slice::from_raw_parts_mut(
                credential.CredentialBlob,
                credential.CredentialBlobSize as usize,
            )
        };
        let binding_matches = !credential.Comment.is_null()
            && unsafe { credential.Comment.to_string() }.is_ok_and(|comment| comment == binding);
        let key = if binding_matches && credential.Type == CRED_TYPE_GENERIC {
            std::str::from_utf8(bytes)
                .ok()
                .filter(|key| valid_key(key))
                .map(|key| Zeroizing::new(key.to_owned()))
        } else {
            None
        };
        bytes.zeroize();
        Ok(key)
    }

    pub(in crate::ai_assistant) fn write(
        namespace: &str,
        slot: Slot,
        binding: &str,
        key: &str,
    ) -> Result<(), String> {
        let mut name = target(namespace, slot);
        let mut binding = wide(binding);
        let mut blob = Zeroizing::new(key.as_bytes().to_vec());
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(name.as_mut_ptr()),
            Comment: PWSTR(binding.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0) }.map_err(|_| VAULT_ERROR.into())
    }

    pub(in crate::ai_assistant) fn delete(namespace: &str, slot: Slot) -> Result<(), String> {
        let name = target(namespace, slot);
        match unsafe { CredDeleteW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, None) } {
            Ok(()) => Ok(()),
            Err(error) if missing(&error) => Ok(()),
            Err(_) => Err(VAULT_ERROR.into()),
        }
    }

    pub(in crate::ai_assistant) fn persist(stage: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
        let stage = stage.into_temp_path();
        let source: Vec<u16> = stage.as_os_str().encode_wide().chain([0]).collect();
        let destination: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // Retiring the previous vault entry must follow a durable replacement.
        unsafe {
            MoveFileExW(
                PCWSTR(source.as_ptr()),
                PCWSTR(destination.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
        }
        .map_err(|_| WRITE_ERROR.into())
    }

    pub(in crate::ai_assistant) struct Lock(HANDLE);

    pub(in crate::ai_assistant) fn lock() -> Result<Lock, String> {
        let handle = unsafe { CreateMutexW(None, false, w!(r"Local\SuTerm.AiCredential.v1")) }
            .map_err(|_| VAULT_ERROR)?;
        if matches!(
            unsafe { WaitForSingleObject(handle, 1000) },
            WAIT_OBJECT_0 | WAIT_ABANDONED
        ) {
            return Ok(Lock(handle));
        }
        unsafe {
            let _ = CloseHandle(handle);
        }
        Err("助手配置暂时忙碌，请稍后再试。".into())
    }

    impl Drop for Lock {
        fn drop(&mut self) {
            unsafe {
                let _ = ReleaseMutex(self.0);
                let _ = CloseHandle(self.0);
            }
        }
    }
}

#[cfg(test)]
pub(in crate::ai_assistant) static TEST_VAULT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::MutexGuard;

    struct Fixture {
        store: Store,
        _root: tempfile::TempDir,
        _vault_guard: MutexGuard<'static, ()>,
    }

    impl Fixture {
        fn new() -> Self {
            let vault_guard = TEST_VAULT_LOCK
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            let root = tempfile::tempdir().unwrap();
            let store = Store::new(root.path(), format!("SuTerm/AI/test/{}", Uuid::new_v4()));
            Self {
                store,
                _root: root,
                _vault_guard: vault_guard,
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            if let Ok(Some(profiles)) =
                read_json::<Profiles>(&self.store.path, MAX_PROFILES_BYTES, READ_ERROR)
            {
                for id in profiles
                    .profiles
                    .into_iter()
                    .map(|p| p.id)
                    .chain(profiles.pending_cleanup)
                {
                    self.store.clean_inactive(id, None);
                }
            }
            for slot in [Slot::A, Slot::B] {
                let _ = platform::delete(&self.store.legacy_namespace(), slot);
            }
        }
    }

    fn input(endpoint: &str, model: &str, current: Option<&ProfileMetadata>) -> ProfileInput {
        ProfileInput {
            id: current.map(|profile| profile.id),
            name: "配置 A".into(),
            endpoint: endpoint.into(),
            model: model.into(),
            proxy_mode: current.map_or(ProxyMode::System, |profile| profile.proxy_mode),
            expected_revision: current.map(|profile| profile.revision),
            key_action: KeyAction::Keep,
            api_key: None,
        }
    }

    fn models_input(endpoint: &str, current: Option<&ProfileMetadata>) -> ModelsInput {
        ModelsInput {
            id: current.map(|profile| profile.id),
            endpoint: endpoint.into(),
            proxy_mode: current.map_or(ProxyMode::System, |profile| profile.proxy_mode),
            expected_revision: current.map(|profile| profile.revision),
            key_action: KeyAction::Keep,
            api_key: None,
        }
    }

    fn legacy_profile(key_slot: Option<Slot>) -> LegacyProfile {
        LegacyProfile {
            endpoint: "https://legacy.invalid/v1/chat/completions".into(),
            model: "legacy-model".into(),
            revision: Uuid::new_v4(),
            credential_slot: key_slot,
        }
    }

    #[test]
    fn canonical_endpoints_only_accept_credentialless_https_or_loopback_http() {
        for (input, expected, expected_loopback_http) in [
            (
                " HTTPS://EXAMPLE.INVALID:443 ",
                "https://example.invalid/v1/chat/completions",
                false,
            ),
            (
                "https://example.invalid/v1/",
                "https://example.invalid/v1/chat/completions",
                false,
            ),
            (
                "https://example.invalid/custom/%2f/v2",
                "https://example.invalid/custom/%2f/v2/chat/completions",
                false,
            ),
            (
                "https://example.invalid/v2/chat/completions/",
                "https://example.invalid/v2/chat/completions",
                false,
            ),
            (
                " http://127.0.0.1:11434/v1 ",
                "http://127.0.0.1:11434/v1/chat/completions",
                true,
            ),
            (
                "HTTP://[::1]:11434",
                "http://[::1]:11434/v1/chat/completions",
                true,
            ),
            (
                "http://localhost:1234/v1/chat/completions",
                "http://localhost:1234/v1/chat/completions",
                true,
            ),
            (
                "http://LOCALHOST:8000/v1/",
                "http://localhost:8000/v1/chat/completions",
                true,
            ),
        ] {
            let endpoint = parse_endpoint(input).unwrap();
            assert_eq!(endpoint.as_str(), expected);
            assert_eq!(is_loopback_http(&endpoint), expected_loopback_http);
            assert_eq!(endpoint, parse_endpoint(endpoint.as_str()).unwrap());
        }
        for invalid in [
            "http://example.invalid/v1",
            "http://192.168.1.10:11434/v1",
            "http://10.0.0.1/v1",
            "http://0.0.0.0:11434/v1",
            "http://[::]:11434/v1",
            "http://[::ffff:127.0.0.1]:11434/v1",
            "http://[::ffff:192.168.1.1]:11434/v1",
            "http://localhost.example.com/v1",
            "http://my-localhost:11434/v1",
            "http://localhost.:11434/v1",
            "http://127.0.0.1@evil.com/v1",
            "http://user@127.0.0.1:11434/v1",
            "http://@127.0.0.1:11434/v1",
            "http:///user@127.0.0.1:11434/v1",
            "http://127.0.0.1:0/v1",
            "http://127.0.0.1:/v1",
            "https://example.invalid:0/v1",
            "https://key@api.example.invalid/v1",
            "https://@api.example.invalid/v1",
            "https:///key@api.example.invalid/v1",
            "https://api.example.invalid/v1?token=a",
            "https://api.example.invalid/v1#anchor",
            "https://api.example.invalid/v1 path",
            "https://api.example.invalid\\v1",
        ] {
            assert!(parse_endpoint(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn draft_queries_use_the_sibling_url_and_probes_do_not_save() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let profiles = store.load().unwrap();
        for (draft, expected) in [
            (
                " HTTPS://EXAMPLE.INVALID:443 ",
                "https://example.invalid/v1/models",
            ),
            (
                "https://example.invalid/v1/",
                "https://example.invalid/v1/models",
            ),
            (
                "https://example.invalid:8443/custom/%2f/v2",
                "https://example.invalid:8443/custom/%2f/v2/models",
            ),
            (
                "https://example.invalid/custom/chat/completions/chat/completions/",
                "https://example.invalid/custom/chat/completions/models",
            ),
        ] {
            let (url, mode, api_key) = store
                .models_request(&profiles, models_input(draft, None))
                .unwrap();
            assert_eq!(url.as_str(), expected);
            assert_eq!(mode, ProxyMode::System);
            assert!(api_key.is_none());
        }
        let mut raw = serde_json::json!({
            "id": null,
            "endpoint": "https://example.invalid/v1",
            "expectedRevision": null,
            "keyAction": "replace",
            "apiKey": "synthetic-draft-key"
        });
        let (url, mode, api_key) = store
            .models_request(&profiles, serde_json::from_value(raw.clone()).unwrap())
            .unwrap();
        assert_eq!(url.as_str(), "https://example.invalid/v1/models");
        assert_eq!(mode, ProxyMode::System);
        assert_eq!(api_key.unwrap().as_str(), "synthetic-draft-key");
        raw["model"] = " draft-model ".into();
        let probe = store
            .test_request(&profiles, serde_json::from_value(raw).unwrap())
            .unwrap();
        assert_eq!(
            probe.endpoint.as_str(),
            "https://example.invalid/v1/chat/completions"
        );
        assert_eq!(probe.model, "draft-model");
        assert_eq!(probe.api_key.unwrap().as_str(), "synthetic-draft-key");
        assert!(!store.path.exists());
    }

    #[test]
    fn embeddings_request_resolves_profile_precedence_and_sibling_endpoint() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let mut profiles = store.load().unwrap();

        // Empty profiles -> clear prompt message
        assert_eq!(
            store.embeddings_request(&profiles, None, None).err().unwrap(),
            "请先在 AI 助手设置中保存并选择用于向量检索的服务配置。"
        );

        let mut p1 = input("https://openrouter.ai/api/v1", "gpt-4o", None);
        p1.name = "OpenRouter".into();
        p1.proxy_mode = ProxyMode::Local;
        store.save(&mut profiles, p1).unwrap();

        let mut p2 = input("http://127.0.0.1:11434/v1", "qwen2.5:7b", None);
        p2.name = "Ollama 本地".into();
        p2.proxy_mode = ProxyMode::Direct;
        store.save(&mut profiles, p2).unwrap();

        let mut p3 = input("https://api.deepseek.com/v1", "deepseek-chat", None);
        p3.name = "DeepSeek".into();
        store.save(&mut profiles, p3).unwrap();

        let meta = profiles.metadata();
        let (id1, id2, id3) = (meta[0].id, meta[1].id, meta[2].id);

        // 1. No default, no active -> falls back to first saved profile (id1)
        let first_target = store.embeddings_request(&profiles, None, None).unwrap();
        assert_eq!(first_target.profile_id, id1);
        assert_eq!(
            first_target.endpoint.as_str(),
            "https://openrouter.ai/api/v1/embeddings"
        );
        assert_eq!(first_target.proxy_mode, ProxyMode::Local);

        // 2. Default set to id2 -> falls back to default_id when active is None
        store
            .set_default(&mut profiles, id2, meta[1].revision)
            .unwrap();
        let def_target = store.embeddings_request(&profiles, None, None).unwrap();
        assert_eq!(def_target.profile_id, id2);
        assert_eq!(
            def_target.endpoint.as_str(),
            "http://127.0.0.1:11434/v1/embeddings"
        );
        assert!(is_loopback_http(&def_target.endpoint));

        // 3. Active set to id3 -> prefers active over default when preferred is None
        let active_target = store.embeddings_request(&profiles, None, Some(id3)).unwrap();
        assert_eq!(active_target.profile_id, id3);
        assert_eq!(
            active_target.endpoint.as_str(),
            "https://api.deepseek.com/v1/embeddings"
        );

        // 4. Explicit preferred_profile_id overrides active & default
        let explicit_target = store
            .embeddings_request(&profiles, Some(id2), Some(id3))
            .unwrap();
        assert_eq!(explicit_target.profile_id, id2);
        assert!(store
            .embeddings_request(&profiles, Some(Uuid::new_v4()), Some(id3))
            .is_err());
    }

    #[test]
    fn rename_keeps_connection_revision_and_stale_metadata_cannot_write() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let mut profiles = store.load().unwrap();
        store
            .save(&mut profiles, input("https://one.invalid", "mini", None))
            .unwrap();
        let first = profiles.metadata().remove(0);
        assert!(profiles.default_id().is_none());
        assert!(!first.has_key);
        assert_eq!(first.endpoint, "https://one.invalid/v1/chat/completions");
        assert_eq!(store.load().unwrap().metadata()[0].id, first.id);
        assert!(store
            .snapshot(&profiles, first.id, first.connection_revision)
            .unwrap()
            .api_key
            .is_none());

        let mut rename = input("https://one.invalid/v1/", "mini", Some(&first));
        rename.name = " Renamed ".into();
        store.save(&mut profiles, rename).unwrap();
        let renamed = profiles.metadata().remove(0);
        assert_eq!(renamed.name, "Renamed");
        assert_ne!(renamed.revision, first.revision);
        assert_eq!(renamed.connection_revision, first.connection_revision);
        assert_eq!(
            store
                .delete(&mut profiles, first.id, first.revision)
                .unwrap_err(),
            REVISION_ERROR
        );
        assert_eq!(
            store
                .set_default(&mut profiles, first.id, first.revision)
                .unwrap_err(),
            REVISION_ERROR
        );
        assert_eq!(
            store
                .save(
                    &mut profiles,
                    input("https://two.invalid", "mini", Some(&first))
                )
                .unwrap_err(),
            REVISION_ERROR
        );

        store
            .save(
                &mut profiles,
                input("https://two.invalid", "larger", Some(&renamed)),
            )
            .unwrap();
        let changed = profiles.metadata().remove(0);
        assert_eq!(changed.id, first.id);
        assert_ne!(changed.connection_revision, renamed.connection_revision);
        assert!(store
            .snapshot(&profiles, first.id, renamed.connection_revision)
            .is_err());
        assert_eq!(
            store
                .snapshot(&profiles, first.id, changed.connection_revision)
                .unwrap()
                .endpoint
                .host_str(),
            Some("two.invalid")
        );
        let mut stale_query = models_input("https://two.invalid", Some(&renamed));
        stale_query.key_action = KeyAction::Replace;
        stale_query.api_key = Some(Zeroizing::new("synthetic-draft-key".into()));
        assert_eq!(
            store.models_request(&profiles, stale_query).unwrap_err(),
            REVISION_ERROR
        );

        // Changing only proxy_mode (with identical name, endpoint, model, and key) MUST bump connection_revision.
        let mut proxy_only = input("https://two.invalid", "larger", Some(&changed));
        proxy_only.name = changed.name.clone();
        proxy_only.proxy_mode = ProxyMode::Local;
        store.save(&mut profiles, proxy_only).unwrap();
        let proxy_updated = profiles.metadata().remove(0);
        assert_eq!(proxy_updated.id, changed.id);
        assert_eq!(proxy_updated.endpoint, changed.endpoint);
        assert_eq!(proxy_updated.model, changed.model);
        assert_eq!(proxy_updated.proxy_mode, ProxyMode::Local);
        assert_ne!(proxy_updated.revision, changed.revision);
        assert_ne!(proxy_updated.connection_revision, changed.connection_revision);
        assert!(store
            .snapshot(&profiles, first.id, changed.connection_revision)
            .is_err());
        assert_eq!(
            store
                .snapshot(&profiles, first.id, proxy_updated.connection_revision)
                .unwrap()
                .proxy_mode,
            ProxyMode::Local
        );
    }

    #[test]
    fn legacy_keyless_profile_migrates_once_and_empty_v2_never_imports_again() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let legacy = legacy_profile(None);
        let original = serde_json::to_vec(&legacy).unwrap();
        fs::write(&store.legacy_path, &original).unwrap();
        let mut profiles = store.load().unwrap();
        let migrated = profiles.metadata().remove(0);
        assert_eq!(profiles.default_id(), Some(migrated.id));
        assert_eq!(migrated.endpoint, legacy.endpoint);
        assert_eq!(migrated.model, legacy.model);
        assert!(!migrated.has_key);
        assert!(!store.legacy_path.exists());
        let reopened = store.load().unwrap();
        assert_eq!(reopened.metadata().len(), 1);
        assert_eq!(reopened.metadata()[0].id, migrated.id);
        store
            .delete(&mut profiles, migrated.id, migrated.revision)
            .unwrap();
        // A legacy record can be restored by an older app or a file copy.
        fs::write(&store.legacy_path, &original).unwrap();
        let reopened = store.load().unwrap();
        assert!(reopened.metadata().is_empty());
        assert_eq!(reopened.default_id(), None);
        assert_eq!(fs::read(&store.legacy_path).unwrap(), original);
    }

    #[test]
    fn damaged_legacy_and_v2_metadata_fail_closed() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let damaged = b"{ invalid";
        fs::write(&store.legacy_path, damaged).unwrap();
        assert_eq!(store.load().err().unwrap(), LEGACY_READ_ERROR);
        assert_eq!(fs::read(&store.legacy_path).unwrap(), damaged);
        assert!(!store.path.exists());

        let valid = serde_json::to_vec(&legacy_profile(None)).unwrap();
        fs::write(&store.legacy_path, &valid).unwrap();
        fs::write(&store.path, damaged).unwrap();
        assert_eq!(store.load().err().unwrap(), READ_ERROR);
        assert_eq!(fs::read(&store.legacy_path).unwrap(), valid);
        assert_eq!(fs::read(&store.path).unwrap(), damaged);
    }

    #[cfg(windows)]
    #[test]
    fn keyed_migration_can_retry_without_changing_the_legacy_record_or_key() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let legacy = legacy_profile(Some(Slot::B));
        let raw = serde_json::to_vec(&legacy).unwrap();
        let namespace = store.legacy_namespace();
        let binding = credential_binding(None, legacy.revision, &legacy.endpoint, &legacy.model);
        let key = "synthetic-legacy-key";
        fs::write(&store.legacy_path, &raw).unwrap();
        assert_eq!(store.load().err().unwrap(), LEGACY_KEY_ERROR);
        assert!(!store.path.exists());

        platform::write(&namespace, Slot::B, &binding, key).unwrap();
        fs::create_dir(&store.path).unwrap();
        assert_eq!(
            store
                .migrate(store.read_legacy().unwrap().unwrap())
                .err()
                .unwrap(),
            MIGRATION_ERROR
        );
        assert_eq!(fs::read(&store.legacy_path).unwrap(), raw);
        assert_eq!(
            platform::read(&namespace, Slot::B, &binding)
                .unwrap()
                .unwrap()
                .as_str(),
            key
        );
        fs::remove_dir(&store.path).unwrap();

        let migrated = store.load().unwrap().metadata().remove(0);
        assert!(migrated.has_key);
        let profiles = store.load().unwrap();
        assert_eq!(profiles.default_id(), Some(migrated.id));
        assert_eq!(profiles.metadata().len(), 1);
        assert_eq!(profiles.metadata()[0].id, migrated.id);
        assert_eq!(
            store
                .snapshot(&profiles, migrated.id, migrated.connection_revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            key
        );
        assert!(platform::read(&namespace, Slot::B, &binding)
            .unwrap()
            .is_none());
        assert!(!store.legacy_path.exists());
    }

    #[cfg(windows)]
    #[test]
    fn windows_credentials_are_bound_per_profile_and_recovery_is_scoped() {
        let fixture = Fixture::new();
        let store = &fixture.store;
        let mut profiles = store.load().unwrap();
        for (name, key) in [("A", "synthetic-key-a"), ("B", "synthetic-key-b")] {
            let mut create = input("https://one.invalid", "mini", None);
            create.name = name.into();
            create.key_action = KeyAction::Replace;
            create.api_key = Some(Zeroizing::new(key.into()));
            store.save(&mut profiles, create).unwrap();
        }
        let mut metadata = profiles.metadata();
        let second = metadata.pop().unwrap();
        let first = metadata.pop().unwrap();
        let first_namespace = store.profile_namespace(first.id);
        let original_binding = profiles.profile(first.id).unwrap().credential_binding();
        let changed_path = "https://one.invalid/another/v1";
        let mut probe = TestInput {
            id: Some(first.id),
            endpoint: changed_path.into(),
            model: "draft-model".into(),
            proxy_mode: ProxyMode::System,
            expected_revision: Some(first.revision),
            key_action: KeyAction::Keep,
            api_key: None,
        };
        assert!(store
            .models_request(&profiles, models_input(changed_path, Some(&first)))
            .unwrap_err()
            .contains("重新填写或移除"));
        assert!(store
            .test_request(&profiles, probe)
            .err()
            .unwrap()
            .contains("重新填写或移除"));
        probe = serde_json::from_value(serde_json::json!({
            "id": first.id,
            "endpoint": changed_path,
            "expectedRevision": first.revision,
            "model": "draft-model",
            "keyAction": "remove"
        }))
        .unwrap();
        assert!(store
            .test_request(&profiles, probe)
            .unwrap()
            .api_key
            .is_none());
        let mut replacement = models_input(changed_path, Some(&first));
        replacement.key_action = KeyAction::Replace;
        replacement.api_key = Some(Zeroizing::new("synthetic-draft-key".into()));
        let (_, _, key) = store.models_request(&profiles, replacement).unwrap();
        assert_eq!(key.unwrap().as_str(), "synthetic-draft-key");
        assert_eq!(store.load().unwrap().metadata()[0].revision, first.revision);

        // Interrupt a replacement and a create after the new vault writes.
        let abandoned_id = Uuid::new_v4();
        let abandoned_namespace = store.profile_namespace(abandoned_id);
        profiles.mark_cleanup(first.id);
        profiles.mark_cleanup(abandoned_id);
        store.commit(&profiles).unwrap();
        platform::write(
            &first_namespace,
            Slot::B,
            &original_binding,
            "synthetic-inactive",
        )
        .unwrap();
        platform::write(
            &abandoned_namespace,
            Slot::A,
            &original_binding,
            "synthetic-abandoned",
        )
        .unwrap();
        profiles = store.load().unwrap();
        assert!(platform::read(&first_namespace, Slot::B, &original_binding)
            .unwrap()
            .is_none());
        assert!(
            platform::read(&abandoned_namespace, Slot::A, &original_binding)
                .unwrap()
                .is_none()
        );
        assert_eq!(profiles.metadata().len(), 2);
        assert_eq!(
            store
                .snapshot(&profiles, first.id, first.connection_revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-key-a"
        );
        assert_eq!(
            store
                .snapshot(&profiles, second.id, second.connection_revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-key-b"
        );
        assert!(!fs::read_to_string(&store.path)
            .unwrap()
            .contains("synthetic-key-"));
        assert!(!serde_json::to_string(&profiles.metadata())
            .unwrap()
            .contains("synthetic-key-"));

        let mut rotate = input("https://one.invalid", "larger", Some(&first));
        rotate.key_action = KeyAction::Replace;
        rotate.api_key = Some(Zeroizing::new("synthetic-updated-key".into()));
        store.save(&mut profiles, rotate).unwrap();
        let updated = profiles.metadata().remove(0);
        assert_eq!(
            store
                .snapshot(&profiles, first.id, updated.connection_revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-updated-key"
        );
        assert!(platform::read(&first_namespace, Slot::A, &original_binding)
            .unwrap()
            .is_none());
        let updated_binding = profiles.profile(first.id).unwrap().credential_binding();
        profiles.profiles[0].endpoint = "https://two.invalid/v1/chat/completions".into();
        store.commit(&profiles).unwrap();
        assert!(store
            .snapshot(&profiles, first.id, updated.connection_revision)
            .is_err());
        let mut remove = input("https://two.invalid", "larger", Some(&updated));
        remove.key_action = KeyAction::Remove;
        store.save(&mut profiles, remove).unwrap();
        let removed = profiles.metadata().remove(0);
        assert!(!removed.has_key);
        assert!(platform::read(&first_namespace, Slot::B, &updated_binding)
            .unwrap()
            .is_none());
        store
            .set_default(&mut profiles, first.id, removed.revision)
            .unwrap();
        store
            .delete(&mut profiles, first.id, removed.revision)
            .unwrap();
        assert_eq!(profiles.default_id(), None);
        assert_eq!(
            store
                .snapshot(&profiles, second.id, second.connection_revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-key-b"
        );
    }

    #[cfg(windows)]
    #[test]
    fn saved_profiles_send_their_own_authorization_on_shared_and_distinct_paths() {
        use super::super::{
            client, request_body, tests::loopback_json_responses, Message, Transport, TEST_LIMITS,
        };

        let fixture = Fixture::new();
        let store = &fixture.store;
        let mut profiles = store.load().unwrap();
        let (loopback, server) = loopback_json_responses(4);
        let base = format!("https://{}", loopback.socket_addrs(|| None).unwrap()[0]);
        let shared = format!("{base}/shared/v1");
        let distinct = format!("{base}/distinct/v1");

        for (name, model, key) in [
            ("A", "model-a", "synthetic-key-a"),
            ("B", "model-b", "synthetic-key-b"),
        ] {
            let mut create = input(&shared, model, None);
            create.name = name.into();
            create.key_action = KeyAction::Replace;
            create.api_key = Some(Zeroizing::new(key.into()));
            store.save(&mut profiles, create).unwrap();
        }
        let mut entries = profiles.metadata();
        let b = entries.pop().unwrap();
        let a = entries.pop().unwrap();
        assert_eq!(a.endpoint, b.endpoint);

        let send = |profiles: &Profiles, profile: &ProfileMetadata| {
            let Snapshot {
                mut endpoint,
                model,
                api_key,
                ..
            } = store
                .snapshot(profiles, profile.id, profile.connection_revision)
                .unwrap();
            // Keep the saved address and path. The local fixture serves HTTP.
            endpoint.set_scheme("http").unwrap();
            let messages = [Message::user("ping")];
            tauri::async_runtime::block_on(async move {
                Transport::open(
                    &client(false, ProxyMode::Direct).unwrap(),
                    endpoint,
                    api_key.as_deref().map(String::as_str),
                    request_body(&model, &messages, false, false).unwrap(),
                    false,
                    TEST_LIMITS,
                )
                .await
                .unwrap()
                .check()
                .await
                .unwrap();
            });
        };
        send(&profiles, &a);
        send(&profiles, &b);

        let mut update = input(&distinct, "model-a", Some(&a));
        update.name = a.name;
        update.key_action = KeyAction::Replace;
        update.api_key = Some(Zeroizing::new("synthetic-key-new-a".into()));
        store.save(&mut profiles, update).unwrap();
        send(&profiles, &profiles.metadata()[0]);
        send(&profiles, &b);

        let captured = server.join().unwrap();
        let expected = [
            ("shared", "synthetic-key-a", "model-a"),
            ("shared", "synthetic-key-b", "model-b"),
            ("distinct", "synthetic-key-new-a", "model-a"),
            ("shared", "synthetic-key-b", "model-b"),
        ];
        assert_eq!(captured.len(), expected.len());
        for ((headers, body), (path, key, model)) in captured.into_iter().zip(expected) {
            assert!(headers.starts_with(&format!("POST /{path}/v1/chat/completions HTTP/1.1\r\n")));
            let authorization = format!("authorization: Bearer {key}");
            assert!(headers.lines().any(|line| line == authorization));
            let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(payload["model"], model);
        }
    }
}

#[cfg(not(windows))]
pub(in crate::ai_assistant) mod platform {
    use super::*;
    use std::sync::{Mutex, MutexGuard};

    static LOCK: Mutex<()> = Mutex::new(());
    pub(in crate::ai_assistant) type Lock = MutexGuard<'static, ()>;

    pub(in crate::ai_assistant) fn lock() -> Result<Lock, String> {
        LOCK.lock()
            .map_err(|_| "助手配置暂时忙碌，请稍后再试。".into())
    }

    pub(in crate::ai_assistant) fn read(_: &str, _: Slot, _: &str) -> Result<Option<Zeroizing<String>>, String> {
        Err("本系统无法读取 Windows 凭据管理器。".into())
    }

    pub(in crate::ai_assistant) fn write(_: &str, _: Slot, _: &str, _: &str) -> Result<(), String> {
        Err("本系统无法使用 Windows 凭据管理器保存 API 密钥。".into())
    }

    pub(in crate::ai_assistant) fn delete(_: &str, _: Slot) -> Result<(), String> {
        Ok(())
    }

    pub(in crate::ai_assistant) fn persist(stage: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
        stage
            .persist(path)
            .map(|_| ())
            .map_err(|_| WRITE_ERROR.into())
    }
}
