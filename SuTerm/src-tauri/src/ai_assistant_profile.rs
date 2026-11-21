use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::PathBuf,
};
use tauri::Manager;
use uuid::Uuid;
use zeroize::Zeroizing;

const MAX_PROFILE_BYTES: u64 = 8 * 1024;
const MAX_KEY_BYTES: usize = 2560;
const CHAT_COMPLETIONS_PATH: &str = "/chat/completions";
const VAULT_NAMESPACE: &str = "SuTerm/AI/chat-completions/v1";
const READ_ERROR: &str = "无法读取已保存的助手配置。";
const WRITE_ERROR: &str = "无法保存助手配置。";
const REVISION_ERROR: &str = "助手配置已变更，请重新读取后再试。";
const MISSING_KEY: &str = "保存的 API 密钥不可用，请在应用设置中重新确认。";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProfileInput {
    endpoint: String,
    model: String,
    expected_revision: Option<Uuid>,
    key_action: KeyAction,
    #[serde(default, deserialize_with = "deserialize_key")]
    api_key: Option<Zeroizing<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelsInput {
    endpoint: String,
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
    endpoint: String,
    model: String,
    revision: Uuid,
    has_key: bool,
}

// The file stores only metadata. The inactive credential is written first so
// that a file replacement failure leaves the previous profile usable.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    endpoint: String,
    model: String,
    revision: Uuid,
    credential_slot: Option<Slot>,
}

impl Profile {
    fn metadata(&self, has_key: bool) -> ProfileMetadata {
        ProfileMetadata {
            endpoint: self.endpoint.clone(),
            model: self.model.clone(),
            revision: self.revision,
            has_key,
        }
    }

    #[cfg(windows)]
    fn credential_binding(&self) -> String {
        use sha2::{Digest, Sha256};
        let mut digest = Sha256::new();
        digest.update(self.revision.as_bytes());
        digest.update(self.endpoint.as_bytes());
        digest.update([0]);
        digest.update(self.model.as_bytes());
        format!("{:x}", digest.finalize())
    }
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Slot {
    A,
    B,
}

pub(super) struct Snapshot {
    pub(super) endpoint: Url,
    pub(super) model: String,
    pub(super) api_key: Option<Zeroizing<String>>,
}

pub(super) fn parse_endpoint(raw: &str) -> Result<Url, String> {
    let invalid = || "请输入 HTTPS 基础地址或 Chat Completions 网址。".to_string();
    let raw = raw.trim();
    if raw.len() > 2048
        || !raw
            .get(..8)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || raw.contains('\\')
    {
        return Err(invalid());
    }
    let authority = raw[8..].split(['/', '?', '#']).next().unwrap_or_default();
    let mut url = Url::parse(raw).map_err(|_| invalid())?;
    if authority.is_empty()
        || authority.contains('@')
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.query().is_some()
        || url.fragment().is_some()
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

fn valid_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_KEY_BYTES
        && key.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

pub(super) struct Store {
    path: PathBuf,
    vault_namespace: String,
}

impl Store {
    pub(super) fn for_app(app: &tauri::AppHandle) -> Result<Self, String> {
        Ok(Self {
            path: app
                .path()
                .app_data_dir()
                .map_err(|_| "无法定位助手配置目录。")?
                .join("assistant-profile-v1.json"),
            vault_namespace: VAULT_NAMESPACE.into(),
        })
    }

    // Keep file and credential operations under one lock, including across
    // app instances in the current Windows session.
    pub(super) fn lock() -> Result<platform::Lock, String> {
        platform::lock()
    }

    fn read(&self) -> Result<Option<Profile>, String> {
        let file = match File::open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(READ_ERROR.into()),
        };
        let mut body = Vec::new();
        file.take(MAX_PROFILE_BYTES + 1)
            .read_to_end(&mut body)
            .map_err(|_| READ_ERROR)?;
        if body.len() as u64 > MAX_PROFILE_BYTES {
            return Err(READ_ERROR.into());
        }
        let profile: Profile = serde_json::from_slice(&body).map_err(|_| READ_ERROR)?;
        if parse_endpoint(&profile.endpoint)?.as_str() != profile.endpoint
            || !valid_model(&profile.model)
        {
            return Err(READ_ERROR.into());
        }
        Ok(Some(profile))
    }

    fn read_expected(&self, revision: Option<Uuid>) -> Result<Option<Profile>, String> {
        let profile = self.read()?;
        if profile.as_ref().map(|profile| profile.revision) != revision {
            return Err(REVISION_ERROR.into());
        }
        Ok(profile)
    }

    fn commit(&self, profile: &Profile) -> Result<(), String> {
        let parent = self.path.parent().ok_or(WRITE_ERROR)?;
        fs::create_dir_all(parent).map_err(|_| WRITE_ERROR)?;
        let mut stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_ERROR)?;
        serde_json::to_writer(&mut stage, profile).map_err(|_| WRITE_ERROR)?;
        stage.as_file().sync_all().map_err(|_| WRITE_ERROR)?;
        stage.persist(&self.path).map_err(|_| WRITE_ERROR)?;
        Ok(())
    }

    fn key(&self, profile: &Profile) -> Result<Option<Zeroizing<String>>, String> {
        match profile.credential_slot {
            Some(slot) => platform::read(&self.vault_namespace, slot, profile)?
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

    fn clean_inactive(&self, active: Option<Slot>) {
        for slot in [Slot::A, Slot::B] {
            if Some(slot) != active {
                // This also recovers an inactive entry left by interruption.
                let _ = platform::delete(&self.vault_namespace, slot);
            }
        }
    }

    pub(super) fn get(&self) -> Result<Option<ProfileMetadata>, String> {
        let profile = self.read()?;
        self.clean_inactive(profile.as_ref().and_then(|profile| profile.credential_slot));
        // Report whether this profile expects a key even if the vault is
        // currently inaccessible. Settings can still replace or remove it.
        Ok(profile.map(|profile| profile.metadata(profile.credential_slot.is_some())))
    }

    pub(super) fn save(&self, input: ProfileInput) -> Result<(ProfileMetadata, bool), String> {
        let endpoint = parse_endpoint(&input.endpoint)?;
        let model = input.model.trim().to_owned();
        if !valid_model(&model) {
            return Err("请输入有效的模型名称。".into());
        }
        let previous = self.read_expected(input.expected_revision)?;
        let active = previous
            .as_ref()
            .and_then(|profile| profile.credential_slot);
        let keep = matches!(input.key_action, KeyAction::Keep);
        let key = self.resolve_key(
            previous.as_ref(),
            &endpoint,
            input.key_action,
            input.api_key,
        )?;
        if let Some(profile) = previous.as_ref().filter(|profile| {
            keep && profile.endpoint == endpoint.as_str() && profile.model == model
        }) {
            self.clean_inactive(active);
            return Ok((profile.metadata(key.is_some()), false));
        }
        let candidate = Profile {
            endpoint: endpoint.to_string(),
            model,
            revision: Uuid::new_v4(),
            credential_slot: key.as_ref().map(|_| {
                if active == Some(Slot::A) {
                    Slot::B
                } else {
                    Slot::A
                }
            }),
        };
        if let (Some(slot), Some(key)) = (candidate.credential_slot, key.as_ref()) {
            platform::write(&self.vault_namespace, slot, &candidate, key)?;
        }
        if let Err(error) = self.commit(&candidate) {
            self.clean_inactive(active);
            return Err(error);
        }
        self.clean_inactive(candidate.credential_slot);
        Ok((candidate.metadata(key.is_some()), true))
    }

    pub(super) fn models_request(
        &self,
        input: ModelsInput,
    ) -> Result<(Url, Option<Zeroizing<String>>), String> {
        let mut endpoint = parse_endpoint(&input.endpoint)?;
        let profile = self.read_expected(input.expected_revision)?;
        let api_key =
            self.resolve_key(profile.as_ref(), &endpoint, input.key_action, input.api_key)?;
        let prefix = endpoint
            .path()
            .strip_suffix(CHAT_COMPLETIONS_PATH)
            .ok_or("无法定位模型列表接口。")?;
        endpoint.set_path(&format!("{prefix}/models"));
        Ok((endpoint, api_key))
    }

    pub(super) fn snapshot(&self, revision: Uuid) -> Result<Snapshot, String> {
        let profile = self.read_expected(Some(revision))?.ok_or(REVISION_ERROR)?;
        let api_key = self.key(&profile)?;
        Ok(Snapshot {
            endpoint: parse_endpoint(&profile.endpoint)?,
            model: profile.model,
            api_key,
        })
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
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

    pub(super) fn read(
        namespace: &str,
        slot: Slot,
        profile: &Profile,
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
            && unsafe { credential.Comment.to_string() }
                .is_ok_and(|comment| comment == profile.credential_binding());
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

    pub(super) fn write(
        namespace: &str,
        slot: Slot,
        profile: &Profile,
        key: &str,
    ) -> Result<(), String> {
        let mut name = target(namespace, slot);
        let mut binding = wide(&profile.credential_binding());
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

    pub(super) fn delete(namespace: &str, slot: Slot) -> Result<(), String> {
        let name = target(namespace, slot);
        match unsafe { CredDeleteW(PCWSTR(name.as_ptr()), CRED_TYPE_GENERIC, None) } {
            Ok(()) => Ok(()),
            Err(error) if missing(&error) => Ok(()),
            Err(_) => Err(VAULT_ERROR.into()),
        }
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
mod tests {
    use super::*;

    fn store(root: &tempfile::TempDir) -> Store {
        Store {
            path: root.path().join("assistant-profile-v1.json"),
            vault_namespace: format!("SuTerm/AI/test/v1/{}", Uuid::new_v4()),
        }
    }

    fn input(
        endpoint: &str,
        model: &str,
        expected_revision: Option<Uuid>,
        key_action: KeyAction,
    ) -> ProfileInput {
        ProfileInput {
            endpoint: endpoint.into(),
            model: model.into(),
            expected_revision,
            key_action,
            api_key: None,
        }
    }

    fn models_input(
        endpoint: &str,
        expected_revision: Option<Uuid>,
        key_action: KeyAction,
    ) -> ModelsInput {
        ModelsInput {
            endpoint: endpoint.into(),
            expected_revision,
            key_action,
            api_key: None,
        }
    }

    #[test]
    fn canonical_endpoints_only_accept_credentialless_https() {
        for (input, expected) in [
            (
                " HTTPS://EXAMPLE.INVALID:443 ",
                "https://example.invalid/v1/chat/completions",
            ),
            (
                "https://example.invalid/v1/",
                "https://example.invalid/v1/chat/completions",
            ),
            (
                "https://example.invalid/custom/%2f/v2",
                "https://example.invalid/custom/%2f/v2/chat/completions",
            ),
            (
                "https://example.invalid/v2/chat/completions/",
                "https://example.invalid/v2/chat/completions",
            ),
        ] {
            let endpoint = parse_endpoint(input).unwrap();
            assert_eq!(endpoint.as_str(), expected);
            assert_eq!(endpoint, parse_endpoint(endpoint.as_str()).unwrap());
        }
        for invalid in [
            "http://127.0.0.1/v1",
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
    fn model_discovery_uses_the_sibling_url_and_needs_no_saved_profile() {
        let root = tempfile::tempdir().unwrap();
        let store = store(&root);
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
            let (url, api_key) = store
                .models_request(models_input(draft, None, KeyAction::Keep))
                .unwrap();
            assert_eq!(url.as_str(), expected);
            assert!(api_key.is_none());
        }
        let (url, api_key) = store
            .models_request(
                serde_json::from_value(serde_json::json!({
                    "endpoint": "https://example.invalid/v1",
                    "expectedRevision": null,
                    "keyAction": "replace",
                    "apiKey": "synthetic-draft-key"
                }))
                .unwrap(),
            )
            .unwrap();
        assert_eq!(url.as_str(), "https://example.invalid/v1/models");
        assert_eq!(api_key.unwrap().as_str(), "synthetic-draft-key");
        assert!(!store.path.exists());
    }

    #[test]
    fn keyless_profile_can_be_reloaded_and_changed_only_with_current_revision() {
        let root = tempfile::tempdir().unwrap();
        let store = store(&root);
        assert!(store.get().unwrap().is_none());
        let (first, changed) = store
            .save(input("https://one.invalid", "mini", None, KeyAction::Keep))
            .unwrap();
        assert!(changed);
        let reopened = Store {
            path: store.path.clone(),
            vault_namespace: store.vault_namespace.clone(),
        };
        let current = reopened.get().unwrap().unwrap();
        assert_eq!(current.revision, first.revision);
        assert_eq!(current.endpoint, "https://one.invalid/v1/chat/completions");
        assert!(!current.has_key);
        assert!(reopened.snapshot(first.revision).unwrap().api_key.is_none());
        let (_, changed) = reopened
            .save(input(
                "https://one.invalid/v1/",
                "mini",
                Some(first.revision),
                KeyAction::Keep,
            ))
            .unwrap();
        assert!(!changed);
        assert!(reopened
            .save(input("https://two.invalid", "mini", None, KeyAction::Keep))
            .is_err());
        let (second, changed) = reopened
            .save(input(
                "https://two.invalid",
                "mini",
                Some(first.revision),
                KeyAction::Keep,
            ))
            .unwrap();
        assert!(changed);
        assert_ne!(first.revision, second.revision);
        assert!(reopened.snapshot(first.revision).is_err());
        assert_eq!(
            reopened
                .snapshot(second.revision)
                .unwrap()
                .endpoint
                .host_str(),
            Some("two.invalid")
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_credential_rotates_is_bound_to_profile_and_stays_out_of_metadata() {
        struct Cleanup(Store);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                self.0.clean_inactive(None);
            }
        }
        let root = tempfile::tempdir().unwrap();
        let cleanup = Cleanup(store(&root));
        let store = &cleanup.0;
        let mut create = input("https://one.invalid", "mini", None, KeyAction::Replace);
        create.api_key = Some(Zeroizing::new("synthetic-fixture-key".into()));
        let (first, _) = store.save(create).unwrap();
        let original = store.read().unwrap().unwrap();
        assert!(first.has_key);
        let (_, key) = store
            .models_request(models_input(
                "https://one.invalid/v1/",
                Some(first.revision),
                KeyAction::Keep,
            ))
            .unwrap();
        assert_eq!(key.unwrap().as_str(), "synthetic-fixture-key");
        assert_eq!(
            store
                .models_request(models_input(
                    "https://one.invalid/v1/",
                    Some(Uuid::new_v4()),
                    KeyAction::Keep,
                ))
                .unwrap_err(),
            REVISION_ERROR
        );
        let changed = "https://one.invalid/another/v1";
        assert!(store
            .models_request(models_input(changed, Some(first.revision), KeyAction::Keep))
            .unwrap_err()
            .contains("重新填写或移除"));
        let (_, key) = store
            .models_request(models_input(
                changed,
                Some(first.revision),
                KeyAction::Remove,
            ))
            .unwrap();
        assert!(key.is_none());
        let mut replacement = models_input(changed, Some(first.revision), KeyAction::Replace);
        replacement.api_key = Some(Zeroizing::new("synthetic-draft-key".into()));
        let (_, key) = store.models_request(replacement).unwrap();
        assert_eq!(key.unwrap().as_str(), "synthetic-draft-key");
        assert_eq!(store.read().unwrap().unwrap().revision, first.revision);
        assert_eq!(
            store
                .snapshot(first.revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-fixture-key"
        );
        assert!(!fs::read_to_string(&store.path)
            .unwrap()
            .contains("synthetic-fixture-key"));
        assert!(!serde_json::to_string(&first)
            .unwrap()
            .contains("synthetic-fixture-key"));
        assert!(store
            .save(input(
                "https://two.invalid",
                "mini",
                Some(first.revision),
                KeyAction::Keep
            ))
            .is_err());
        let (updated, _) = store
            .save(input(
                "https://one.invalid/v1/",
                "larger",
                Some(first.revision),
                KeyAction::Keep,
            ))
            .unwrap();
        assert!(store.snapshot(first.revision).is_err());
        assert_eq!(
            store
                .snapshot(updated.revision)
                .unwrap()
                .api_key
                .unwrap()
                .as_str(),
            "synthetic-fixture-key"
        );
        let mut tampered = store.read().unwrap().unwrap();
        assert!(tampered.credential_slot == Some(Slot::B));
        assert!(platform::read(&store.vault_namespace, Slot::A, &original)
            .unwrap()
            .is_none());
        tampered.endpoint = "https://two.invalid/v1/chat/completions".into();
        store.commit(&tampered).unwrap();
        assert!(store.get().unwrap().unwrap().has_key);
        assert!(store.snapshot(updated.revision).is_err());
        let (removed, _) = store
            .save(input(
                "https://two.invalid",
                "larger",
                Some(updated.revision),
                KeyAction::Remove,
            ))
            .unwrap();
        assert!(store.snapshot(removed.revision).unwrap().api_key.is_none());
        assert!(!removed.has_key);
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    use std::sync::{Mutex, MutexGuard};

    static LOCK: Mutex<()> = Mutex::new(());
    pub(in crate::ai_assistant) type Lock = MutexGuard<'static, ()>;

    pub(in crate::ai_assistant) fn lock() -> Result<Lock, String> {
        LOCK.lock()
            .map_err(|_| "助手配置暂时忙碌，请稍后再试。".into())
    }

    pub(super) fn read(_: &str, _: Slot, _: &Profile) -> Result<Option<Zeroizing<String>>, String> {
        Err("本系统无法读取 Windows 凭据管理器。".into())
    }

    pub(super) fn write(_: &str, _: Slot, _: &Profile, _: &str) -> Result<(), String> {
        Err("本系统无法使用 Windows 凭据管理器保存 API 密钥。".into())
    }

    pub(super) fn delete(_: &str, _: Slot) -> Result<(), String> {
        Ok(())
    }
}
