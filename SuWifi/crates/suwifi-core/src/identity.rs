use crate::policy::{availability, ProfileAvailability};
use quick_xml::{events::Event, Reader};
use serde::Serialize;
use std::fmt::Write;

#[derive(Default)]
pub struct SecretText(String);

impl SecretText {
    pub fn new(value: String) -> Self {
        Self(value)
    }
    pub fn with_capacity(cap: usize) -> Self {
        Self(String::with_capacity(cap))
    }
    pub fn as_str(&self) -> &str {
        &self.0
    }
    pub fn push_str(&mut self, s: &str) {
        self.0.push_str(s);
    }
    pub fn push_xml_escaped(&mut self, input: &str) {
        for ch in input.chars() {
            match ch {
                '&' => self.0.push_str("&amp;"),
                '<' => self.0.push_str("&lt;"),
                '>' => self.0.push_str("&gt;"),
                '"' => self.0.push_str("&quot;"),
                '\'' => self.0.push_str("&apos;"),
                _ => self.0.push(ch),
            }
        }
    }
}

impl<'de> serde::Deserialize<'de> for SecretText {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        String::deserialize(deserializer).map(Self)
    }
}

impl Drop for SecretText {
    fn drop(&mut self) {
        let mut bytes = std::mem::take(&mut self.0).into_bytes();
        let cap = bytes.capacity();
        bytes.resize(cap, 0);
        bytes.fill(0);
        std::hint::black_box(bytes.as_mut_slice());
    }
}

pub fn normalize(value: Option<&str>) -> String {
    value.unwrap_or_default().trim().to_uppercase()
}

pub fn valid_hex(hex: &str) -> bool {
    !hex.is_empty()
        && hex.len() <= 64
        && hex.len().is_multiple_of(2)
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub name: String,
    pub ssid: String,
    pub ssid_hex: String,
    pub auth: String,
    pub auth_tag: String,
    pub user_only: bool,
    pub can_connect: bool,
    pub has_key: bool,
    pub open: bool,
    pub machine_auth: bool,
    pub user_auth: bool,
    pub metadata_error: u32,
    pub availability: ProfileAvailability,
}

impl Profile {
    pub fn enterprise(&self) -> bool {
        matches!(
            self.auth.as_str(),
            "WPA" | "WPA2" | "WPA3" | "WPA3ENT" | "WPA3ENT192"
        )
    }

    pub fn personal(&self) -> bool {
        matches!(self.auth.as_str(), "WPAPSK" | "WPA2PSK" | "WPA3SAE")
    }

    pub fn from_metadata(name: &str, flags: u32, granted: u32, error: u32, xml: &str) -> Self {
        let user_only = flags & 2 != 0;
        let mut p = Self {
            name: name.into(),
            user_only,
            can_connect: error == 0 && (user_only || granted & 0x20021 == 0x20021),
            metadata_error: error,
            ssid: name.into(),
            ssid_hex: String::new(),
            auth: String::new(),
            auth_tag: String::new(),
            machine_auth: false,
            user_auth: false,
            has_key: false,
            open: false,
            availability: ProfileAvailability::Locked,
        };
        if error == 0 && p.read_metadata(xml).is_none() {
            p.metadata_error = 13;
        }
        p.availability = availability(&p);
        p
    }

    fn read_metadata(&mut self, xml: &str) -> Option<()> {
        let mut reader = Reader::from_str(xml);
        let mut path = Vec::<String>::new();
        let mut text = String::new();
        let (mut cipher, mut mode, mut eap) = (String::new(), String::new(), None);
        let mut one_x_seen = false;
        let mut transition = false;
        let mut ssid = None;
        let mut root_seen = false;
        loop {
            match reader.read_event().ok()? {
                Event::Start(tag) => {
                    if path.is_empty() {
                        if root_seen {
                            return None;
                        }
                        root_seen = true;
                    }
                    let name = tag.local_name().into_inner();
                    if name == "OneX" && std::mem::replace(&mut one_x_seen, true) {
                        return None;
                    }
                    if name == "sharedKey" || name == "keyMaterial" {
                        let span = reader.read_to_end(tag.name()).ok()?;
                        if name == "sharedKey" {
                            self.has_key = !span.is_empty();
                        }
                        continue;
                    }
                    path.push(name.into());
                    text.clear();
                }
                Event::Empty(tag) => {
                    if path.is_empty() {
                        return None;
                    }
                    if tag.local_name().into_inner() == "sharedKey" {
                        self.has_key = false;
                    }
                }
                Event::Text(t) if path.is_empty() && !t.trim().is_empty() => return None,
                Event::Text(t) => text.push_str(&t),
                Event::CData(t) => text.push_str(&t),
                Event::GeneralRef(r) => {
                    text.push_str(&quick_xml::escape::unescape(&format!("&{};", &*r)).ok()?)
                }
                Event::End(_) => {
                    let name = path.pop()?;
                    let parent = path.last().map(String::as_str);
                    match (parent, name.as_str()) {
                        (Some("SSID"), "name") => ssid = Some(text.clone()),
                        (Some("SSID"), "hex") => self.ssid_hex = normalize(Some(&text)),
                        (Some("authEncryption"), "authentication") => {
                            self.auth = normalize(Some(&text))
                        }
                        (Some("authEncryption"), "encryption") => cipher = normalize(Some(&text)),
                        (Some("authEncryption"), "transitionMode") => {
                            transition = matches!(text.as_str(), "true" | "1")
                        }
                        (Some("OneX"), "authMode") => {
                            if !mode.is_empty() {
                                return None;
                            }
                            mode = normalize(Some(&text));
                        }
                        (_, "Type") if is_eap_method(&path) => {
                            let method = text.trim();
                            if eap.as_deref().is_some_and(|old| old != method) {
                                return None;
                            }
                            eap = Some(method.to_owned())
                        }
                        _ => {}
                    }
                    text.clear();
                }
                Event::DocType(_) => return None,
                Event::Eof => break,
                _ => {}
            }
        }
        if let Some(name) = ssid {
            if self.ssid_hex.is_empty() {
                for byte in name.as_bytes() {
                    write!(self.ssid_hex, "{byte:02X}").ok()?;
                }
            }
            self.ssid = name;
        }
        if !path.is_empty()
            || !valid_hex(&self.ssid_hex)
            || self.auth.is_empty()
            || cipher.is_empty()
        {
            return None;
        }
        self.open = self.auth == "OPEN" && cipher == "NONE";
        self.auth_tag = format!("{}/{}", self.auth, cipher);
        if self.enterprise() {
            self.user_auth = mode == "USER";
            self.machine_auth =
                mode == "MACHINE" || (mode == "MACHINEORUSER" && eap.as_deref() == Some("13"));
            self.auth_tag.push('/');
            self.auth_tag
                .push_str(if self.machine_auth || self.user_auth {
                    &mode
                } else {
                    "UNVERIFIED"
                });
        }
        if transition {
            self.auth_tag.push_str("/TRANSITION");
        }
        Some(())
    }
}

fn is_eap_method(path: &[String]) -> bool {
    let Some(start) = path.iter().position(|name| name == "OneX") else {
        return false;
    };
    let tail = path[start..].iter().map(String::as_str).collect::<Vec<_>>();
    matches!(
        tail.as_slice(),
        ["OneX", "EAPConfig", "EapMethod" | "Eap"]
            | ["OneX", "EAPConfig", "EapHostConfig", "EapMethod"]
            | ["OneX", "EAPConfig", "EapHostConfig", "Config", "Eap"]
    )
}
