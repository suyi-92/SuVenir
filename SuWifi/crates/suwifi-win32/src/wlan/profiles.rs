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

pub(crate) fn build_profile_xml(
    name: &str,
    ssid_hex: &str,
    auth: &str,
    cipher: &str,
    allow_open: bool,
    auto_connect: bool,
    secret: &str,
) -> Result<SecretText, CoreError> {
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

    let mut xml = SecretText::with_capacity(640 + name.len() * 12 + secret.len() * 6);
    xml.push_str("<?xml version=\"1.0\"?>\n<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\n  <name>");
    xml.push_xml_escaped(name);
    xml.push_str("</name>\n  <SSIDConfig>\n    <SSID>\n      <hex>");
    xml.push_str(ssid_hex);
    xml.push_str("</hex>\n      <name>");
    xml.push_xml_escaped(name);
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
        let name = decode_ssid_name(&ssid_hex)?;
        let xml = build_profile_xml(
            &name,
            &ssid_hex,
            &auth,
            &cipher,
            spec.allow_open,
            spec.auto_connect,
            secret.as_str(),
        )?;
        drop(secret);
        let xml_wide = SensitiveWide::from_str(xml.as_str());
        drop(xml);

        let existing = self
            .with(cancel, |handle| handle.profiles(id, Some(&name), cancel))
            .map_err(native_error)?;
        if !existing.is_empty() {
            return Err(CoreError::new(
                "alreadyExists",
                "该网络已在已保存的 Wi-Fi 列表中，请直接在上方连接。",
            ));
        }

        let mut user_only = false;
        let set_code = self
            .with(cancel, |handle| {
                let raw_id = guid(id);
                let mut reason = 0u32;
                let mut code = unsafe {
                    (handle.api.set_profile)(
                        handle.raw,
                        &raw_id,
                        0,
                        xml_wide.as_ptr(),
                        null(),
                        0,
                        null(),
                        &mut reason,
                    )
                };
                if classify(code) == NativeError::InvalidHandle {
                    return Err(code);
                }
                if code == 5 {
                    reason = 0;
                    let fallback = unsafe {
                        (handle.api.set_profile)(
                            handle.raw,
                            &raw_id,
                            2,
                            xml_wide.as_ptr(),
                            null(),
                            0,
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
            .with(cancel, |handle| handle.profiles(id, Some(&name), cancel))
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
