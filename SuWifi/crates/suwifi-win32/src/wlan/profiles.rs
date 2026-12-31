use super::{guid, metadata, wide, WlanClient};
use crate::{
    error::{active, classify, native_error, NativeError, NativeResult},
    handles::WlanHandle,
};
use std::ptr::null;
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    identity::{normalize, valid_hex, Profile, SecretText},
};
use uuid::Uuid;
use windows_sys::Win32::NetworkManagement::WiFi::WLAN_PROFILE_INFO;

pub struct NewWifiProfile {
    pub ssid_hex: String,
    pub auth: String,
    pub cipher: String,
    pub allow_open: bool,
    pub auto_connect: bool,
    pub overwrite_profile_name: Option<String>,
}

pub struct AddedWifiProfile {
    pub profile: Profile,
    pub user_only: bool,
}

struct SensitiveWide(Vec<u16>);

impl SensitiveWide {
    fn from_str(text: &str) -> Self {
        let mut buf = Vec::with_capacity(text.len() + 1);
        buf.extend(text.encode_utf16());
        buf.push(0);
        Self(buf)
    }
    fn as_ptr(&self) -> *const u16 {
        self.0.as_ptr()
    }
}

impl Drop for SensitiveWide {
    fn drop(&mut self) {
        unsafe {
            let ptr = self.0.as_mut_ptr();
            let cap = self.0.capacity();
            for idx in 0..cap {
                std::ptr::write_volatile(ptr.add(idx), 0);
            }
        }
        self.0.clear();
    }
}

fn decode_ssid_name(hex: &str) -> Result<String, CoreError> {
    if !valid_hex(hex) {
        return Err(CoreError::new("invalidSsid", "无线网络 SSID 标识无效。").field("ssidHex"));
    }
    let mut bytes = Vec::with_capacity(hex.len() / 2);
    for idx in (0..hex.len()).step_by(2) {
        let byte = u8::from_str_radix(&hex[idx..idx + 2], 16).map_err(|_| {
            CoreError::new("invalidSsid", "无线网络 SSID 标识无效。").field("ssidHex")
        })?;
        bytes.push(byte);
    }
    let name = String::from_utf8(bytes).map_err(|_| {
        CoreError::new("invalidSsid", "暂不支持非 UTF-8 编码的无线网络名称。").field("ssidHex")
    })?;
    if name.trim().is_empty() || name.chars().any(|c| c < ' ') || name.encode_utf16().count() > 256
    {
        return Err(
            CoreError::new("invalidSsid", "无线网络名称包含无效控制字符。").field("ssidHex"),
        );
    }
    Ok(name)
}

#[cfg(test)]
pub(crate) fn build_profile_xml(
    name: &str,
    ssid_hex: &str,
    auth: &str,
    cipher: &str,
    allow_open: bool,
    auto_connect: bool,
    secret: &str,
) -> Result<SecretText, CoreError> {
    let spec = NewWifiProfile {
        ssid_hex: ssid_hex.into(),
        auth: auth.into(),
        cipher: cipher.into(),
        allow_open,
        auto_connect,
        overwrite_profile_name: None,
    };
    build_named_profile_xml(name, name, &spec, secret)
}

pub(crate) fn build_named_profile_xml(
    profile_name: &str,
    ssid_name: &str,
    spec: &NewWifiProfile,
    secret: &str,
) -> Result<SecretText, CoreError> {
    let ssid_hex = spec.ssid_hex.as_str();
    let auth = spec.auth.as_str();
    let cipher = spec.cipher.as_str();
    let allow_open = spec.allow_open;
    let auto_connect = spec.auto_connect;
    let (xml_auth, xml_enc, key_type): (&str, &str, Option<&str>) = match (auth, cipher) {
        ("OPEN", "NONE") => {
            if !allow_open {
                return Err(CoreError::new(
                    "openRisk",
                    "开放网络无加密保护，请先确认旁听风险。",
                ));
            }
            if !secret.is_empty() {
                return Err(
                    CoreError::new("invalidPassphrase", "开放网络无需输入无线密码。")
                        .field("passphrase"),
                );
            }
            ("open", "none", None)
        }
        ("OWE", "AES") => {
            if !secret.is_empty() {
                return Err(CoreError::new(
                    "invalidPassphrase",
                    "增强开放网络（OWE）无需输入无线密码。",
                )
                .field("passphrase"));
            }
            ("OWE", "AES", None)
        }
        (psk @ ("WPAPSK" | "WPA2PSK"), enc @ ("AES" | "TKIP")) => {
            let is_hex_key = secret.len() == 64 && secret.bytes().all(|b| b.is_ascii_hexdigit());
            let is_ascii_passphrase = (8..=63).contains(&secret.len())
                && secret.bytes().all(|b| (0x20..=0x7E).contains(&b));
            if !is_hex_key && !is_ascii_passphrase {
                return Err(CoreError::new(
                    "invalidPassphrase",
                    "请输入 8–63 位可打印 ASCII 无线密码（或 64 位十六进制密钥）。",
                )
                .field("passphrase"));
            }
            (
                psk,
                enc,
                Some(if is_hex_key {
                    "networkKey"
                } else {
                    "passPhrase"
                }),
            )
        }
        ("WPA3SAE", "AES") => {
            let is_ascii_passphrase = (8..=63).contains(&secret.len())
                && secret.bytes().all(|b| (0x20..=0x7E).contains(&b));
            if !is_ascii_passphrase {
                return Err(CoreError::new(
                    "invalidPassphrase",
                    "请输入 8–63 位可打印 ASCII WPA3 无线密码。",
                )
                .field("passphrase"));
            }
            ("WPA3SAE", "AES", Some("passPhrase"))
        }
        _ => {
            return Err(CoreError::new(
                "unsupportedSecurity",
                "此网络需企业证书或系统网络设置完成首次配网。",
            ));
        }
    };

    let conn_mode = if auto_connect && auth != "OPEN" {
        "auto"
    } else {
        "manual"
    };

    let mut xml = SecretText::with_capacity(
        640 + profile_name.len() * 6 + ssid_name.len() * 6 + secret.len() * 6,
    );
    xml.push_str("<?xml version=\"1.0\"?>\n<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\n  <name>");
    xml.push_xml_escaped(profile_name);
    xml.push_str("</name>\n  <SSIDConfig>\n    <SSID>\n      <hex>");
    xml.push_str(ssid_hex);
    xml.push_str("</hex>\n      <name>");
    xml.push_xml_escaped(ssid_name);
    xml.push_str("</name>\n    </SSID>\n  </SSIDConfig>\n  <connectionType>ESS</connectionType>\n  <connectionMode>");
    xml.push_str(conn_mode);
    xml.push_str("</connectionMode>\n  <MSM>\n    <security>\n      <authEncryption>\n        <authentication>");
    xml.push_str(xml_auth);
    xml.push_str("</authentication>\n        <encryption>");
    xml.push_str(xml_enc);
    xml.push_str("</encryption>\n        <useOneX>false</useOneX>\n      </authEncryption>");
    if let Some(kt) = key_type {
        xml.push_str("\n      <sharedKey>\n        <keyType>");
        xml.push_str(kt);
        xml.push_str("</keyType>\n        <protected>false</protected>\n        <keyMaterial>");
        xml.push_xml_escaped(secret);
        xml.push_str("</keyMaterial>\n      </sharedKey>");
    }
    xml.push_str("\n    </security>\n  </MSM>\n</WLANProfile>");
    Ok(xml)
}

impl WlanHandle {
    pub(super) fn profiles(
        &self,
        id: Uuid,
        only: Option<&str>,
        cancel: &CancelToken,
    ) -> NativeResult<Vec<Profile>> {
        let id = guid(id);
        let list = self.buffer(|out| unsafe { (self.api.profiles)(self.raw, &id, null(), out) })?;
        let mut profiles = Vec::new();
        for row in unsafe { list.rows::<WLAN_PROFILE_INFO>()? } {
            active(cancel)?;
            let name = wide(&row.strProfileName).ok_or(13u32)?;
            if only.is_none_or(|wanted| name == wanted) {
                profiles.push(metadata::read(self, &id, row, &name)?);
            }
        }
        Ok(profiles)
    }
}

impl WlanClient {
    pub fn profiles(&mut self, id: Uuid, cancel: &CancelToken) -> NativeResult<Vec<Profile>> {
        self.with(cancel, |handle| handle.profiles(id, None, cancel))
    }

    pub fn delete_profile(
        &mut self,
        id: Uuid,
        profile_name: &str,
        cancel: &CancelToken,
    ) -> Result<bool, CoreError> {
        ensure_active(cancel)?;
        if profile_name.trim().is_empty()
            || profile_name.contains('\0')
            || profile_name.encode_utf16().count() > 256
        {
            return Err(
                CoreError::new("invalidProfile", "待忘记的无线配置名称无效。").field("profileName"),
            );
        }
        let name_wide: Vec<u16> = profile_name.encode_utf16().chain([0]).collect();
        let code = self
            .with(cancel, |handle| {
                let raw_id = guid(id);
                let code = unsafe {
                    (handle.api.delete_profile)(handle.raw, &raw_id, name_wide.as_ptr(), null())
                };
                if classify(code) == NativeError::InvalidHandle {
                    return Err(code);
                }
                Ok(code)
            })
            .map_err(native_error)?;
        match code {
            0 => Ok(true),
            2 | 1168 => Ok(false),
            5 => {
                let mut err = CoreError::new(
                    "accessDenied",
                    "系统拒绝删除此无线配置（可能由组策略下发，或需管理员权限移除所有用户配置）。",
                );
                err.win32_code = Some(5);
                Err(err)
            }
            87 => Err(
                CoreError::new("invalidProfile", "待忘记的无线配置名称无效。").field("profileName"),
            ),
            other => Err(native_error(other)),
        }
    }

    pub fn add_profile(
        &mut self,
        id: Uuid,
        spec: &NewWifiProfile,
        secret: SecretText,
        cancel: &CancelToken,
    ) -> Result<AddedWifiProfile, CoreError> {
        ensure_active(cancel)?;
        let ssid_hex = normalize(Some(&spec.ssid_hex));
        let auth = normalize(Some(&spec.auth));
        let cipher = normalize(Some(&spec.cipher));
        let ssid_name = decode_ssid_name(&ssid_hex)?;
        let overwrite_target = match spec.overwrite_profile_name.as_deref() {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty()
                    || trimmed.contains('\0')
                    || trimmed.encode_utf16().count() > 256
                {
                    return Err(
                        CoreError::new("invalidProfile", "待更新的无线配置名称无效。")
                            .field("overwriteProfileName"),
                    );
                }
                Some(trimmed.to_owned())
            }
            None => None,
        };
        let profile_name = overwrite_target
            .as_deref()
            .unwrap_or(ssid_name.as_str())
            .to_owned();
        let normalized_spec = NewWifiProfile {
            ssid_hex: ssid_hex.clone(),
            auth,
            cipher,
            allow_open: spec.allow_open,
            auto_connect: spec.auto_connect,
            overwrite_profile_name: overwrite_target.clone(),
        };
        let xml =
            build_named_profile_xml(&profile_name, &ssid_name, &normalized_spec, secret.as_str())?;
        drop(secret);
        let xml_wide = SensitiveWide::from_str(xml.as_str());
        drop(xml);

        let existing = self
            .with(cancel, |handle| {
                handle.profiles(id, Some(&profile_name), cancel)
            })
            .map_err(native_error)?;
        let is_overwrite = overwrite_target.is_some();
        let mut prefer_user_scope = false;
        if is_overwrite {
            let Some(current) = existing.first() else {
                return Err(CoreError::new(
                    "invalidProfile",
                    "找不到待更新的已保存无线配置，请刷新后重试。",
                ));
            };
            if !current.ssid_hex.is_empty() && !current.ssid_hex.eq_ignore_ascii_case(&ssid_hex) {
                return Err(CoreError::new(
                    "identityChanged",
                    "同名配置的 SSID 已变化，请刷新列表后重新确认。",
                ));
            }
            prefer_user_scope = current.user_only;
        } else if !existing.is_empty() {
            return Err(CoreError::new(
                "alreadyExists",
                "该网络已在已保存的 Wi-Fi 列表中，请直接在上方连接。",
            ));
        }

        let overwrite_flag = i32::from(is_overwrite);
        let initial_flags = if prefer_user_scope { 2u32 } else { 0u32 };
        let mut user_only = prefer_user_scope;
        let set_code = self
            .with(cancel, |handle| {
                let raw_id = guid(id);
                let mut reason = 0u32;
                let mut code = unsafe {
                    (handle.api.set_profile)(
                        handle.raw,
                        &raw_id,
                        initial_flags,
                        xml_wide.as_ptr(),
                        null(),
                        overwrite_flag,
                        null(),
                        &mut reason,
                    )
                };
                if classify(code) == NativeError::InvalidHandle {
                    return Err(code);
                }
                if code == 5 && initial_flags == 0 {
                    reason = 0;
                    let fallback = unsafe {
                        (handle.api.set_profile)(
                            handle.raw,
                            &raw_id,
                            2,
                            xml_wide.as_ptr(),
                            null(),
                            overwrite_flag,
                            null(),
                            &mut reason,
                        )
                    };
                    if classify(fallback) == NativeError::InvalidHandle {
                        return Err(fallback);
                    }
                    if fallback == 0 {
                        user_only = true;
                    }
                    code = fallback;
                }
                Ok(code)
            })
            .map_err(native_error)?;
        drop(xml_wide);

        match set_code {
            0 => {}
            183 => {
                return Err(CoreError::new(
                    "alreadyExists",
                    "该网络已在已保存的 Wi-Fi 列表中，请直接在上方连接。",
                ));
            }
            1206 => {
                return Err(CoreError::new(
                    "invalidPassphrase",
                    "系统拒绝了该无线配置或密码格式，请核对密码后重试。",
                )
                .field("passphrase"));
            }
            code => return Err(native_error(code)),
        }

        let created = self
            .with(cancel, |handle| {
                handle.profiles(id, Some(&profile_name), cancel)
            })
            .map_err(native_error)?
            .pop()
            .ok_or_else(|| {
                CoreError::new(
                    "missingProfile",
                    "无线配置已写入，但未能读取到配置摘要，请刷新列表。",
                )
            })?;
        Ok(AddedWifiProfile {
            user_only: user_only || created.user_only,
            profile: created,
        })
    }
}
