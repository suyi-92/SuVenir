pub use crate::probe::address::{private_ip, usable};
use crate::{error::CoreError, identity::normalize};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, net::IpAddr};
use uuid::Uuid;

pub const MAX_PROFILES: usize = 128;

pub fn remaining_slots(checked: usize, reserved_missing: usize) -> usize {
    MAX_PROFILES
        .saturating_sub(checked)
        .saturating_sub(reserved_missing)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProbePreset {
    China,
    Global,
    Custom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum AddressFamilyPolicy {
    Any,
    IPv4Only,
    IPv6Only,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProbeProtocol {
    Tls,
    Https,
    Tcp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProbeScope {
    Internet,
    Lan,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Candidate {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ssid_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_tag: Option<String>,
    pub allow_open: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProbeTarget {
    pub protocol: ProbeProtocol,
    pub host: String,
    pub port: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sni_host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    // Only a deployed XML snapshot may establish a legacy path, never the IPC DTO.
    #[serde(skip)]
    pub(crate) original_path: Option<String>,
    pub expected_status: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub explicit_scope: Option<ProbeScope>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub adapter: String,
    pub by_signal: bool,
    pub interval: u32,
    pub failures: u32,
    pub join_seconds: u32,
    pub round_delay: u32,
    pub preset: ProbePreset,
    pub family: AddressFamilyPolicy,
    pub targets: Vec<ProbeTarget>,
    pub profiles: Vec<Candidate>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            adapter: String::new(),
            by_signal: false,
            interval: 8,
            failures: 3,
            join_seconds: 16,
            round_delay: 15,
            preset: ProbePreset::China,
            family: AddressFamilyPolicy::Any,
            targets: vec![],
            profiles: vec![],
        }
    }
}

pub fn domain_name(host: &str) -> Option<String> {
    if host.is_empty()
        || host.encode_utf16().count() > 256
        || host.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let ascii = idna::domain_to_ascii(host).ok()?;
    let name = ascii.strip_suffix('.').unwrap_or(&ascii);
    let labels = name.split('.');
    if name.len() > 253
        || labels.clone().any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
    {
        return None;
    }
    if labels.into_iter().all(|s| match s.strip_prefix("0x") {
        Some(hex) => !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()),
        None => s.bytes().all(|b| b.is_ascii_digit()),
    }) {
        return None;
    }
    Some(name.to_owned())
}

impl ProbeTarget {
    pub fn tls(host: &str) -> Self {
        Self {
            protocol: ProbeProtocol::Tls,
            host: host.into(),
            port: 443,
            sni_host: None,
            path: None,
            original_path: None,
            expected_status: 0,
            explicit_scope: None,
        }
    }

    pub fn scope(&self) -> ProbeScope {
        if self.protocol == ProbeProtocol::Tcp {
            return ProbeScope::Lan;
        }
        self.explicit_scope.unwrap_or_else(|| {
            if self.host.parse().is_ok_and(private_ip) {
                ProbeScope::Lan
            } else {
                ProbeScope::Internet
            }
        })
    }

    pub fn change_protocol(&mut self, protocol: ProbeProtocol) {
        self.protocol = protocol;
        if protocol == ProbeProtocol::Tcp {
            self.sni_host = None;
            if self.explicit_scope == Some(ProbeScope::Internet) {
                self.explicit_scope = None;
            }
        }
        if protocol == ProbeProtocol::Https {
            self.path.get_or_insert_with(|| "/".into());
        } else {
            self.path = None;
            self.original_path = None;
            self.expected_status = 0;
        }
    }

    pub fn accepts(&self, status: u32) -> bool {
        if self.expected_status != 0 {
            return status == self.expected_status;
        }
        let path = self.path.as_deref().unwrap_or_default();
        if self.protocol == ProbeProtocol::Https
            && (path == "/generate_204" || path.starts_with("/generate_204?"))
        {
            return status == 204;
        }
        (200..300).contains(&status)
    }

    pub fn usable_destination(&self, ip: IpAddr, resolved: bool) -> bool {
        usable(ip, resolved) && (self.protocol != ProbeProtocol::Tcp || private_ip(ip))
    }

    pub fn validate(&self, preset: ProbePreset) -> Result<(), CoreError> {
        let error = |field, message: &str| CoreError::new("invalidTarget", message).field(field);
        if !(1..=65535).contains(&self.port) {
            return Err(error("port", "端口应为 1 至 65535。"));
        }
        let ip = self.host.parse::<IpAddr>().ok();
        if !ip.map_or_else(
            || domain_name(&self.host).is_some(),
            |ip| usable(ip, false) && self.host.len() <= 253,
        ) {
            return Err(error("host", "探测地址必须是有效的域名或单播地址。"));
        }
        if self.protocol == ProbeProtocol::Tcp {
            if preset != ProbePreset::Custom
                || self.explicit_scope == Some(ProbeScope::Internet)
                || ip.is_some_and(|ip| !private_ip(ip))
            {
                return Err(error("host", "纯 TCP 仅允许用于自定义局域网端点。"));
            }
        } else if self.tls_name().is_none() {
            return Err(error("sniHost", "直连 IP 必须指定有效的证书校验域名。"));
        }
        if self.protocol == ProbeProtocol::Https {
            let path = self.path.as_deref().unwrap_or_default();
            if !path.starts_with('/')
                || !path.bytes().all(|c| c.is_ascii_graphic())
                || (path.len() > 256 && Some(path) != self.original_path.as_deref())
            {
                return Err(error(
                    "path",
                    "路径应以 / 开头，最多 256 个可见 ASCII 字符，请使用 URL 编码。",
                ));
            }
        }
        if self.expected_status != 0
            && (self.protocol != ProbeProtocol::Https
                || !(200..=399).contains(&self.expected_status))
        {
            return Err(error(
                "expectedStatus",
                "HTTPS 预期状态码应为 0 或 200 至 399。",
            ));
        }
        Ok(())
    }
}

impl Settings {
    pub fn for_adapter(&self, id: impl Into<String>) -> Self {
        Self {
            adapter: id.into(),
            profiles: vec![],
            ..self.clone()
        }
    }

    pub fn has_internet(&self) -> bool {
        self.preset != ProbePreset::Custom
            || self
                .targets
                .iter()
                .any(|t| t.scope() == ProbeScope::Internet)
    }

    pub fn active_targets(&self) -> Vec<ProbeTarget> {
        crate::probe::presets::targets(self, crate::probe::ProbeMode::Normal)
    }

    pub fn restore_legacy_paths(&mut self, deployed: &Settings) {
        let mut paths: Vec<_> = deployed
            .targets
            .iter()
            .filter_map(|t| t.original_path.as_deref())
            .collect();
        for target in &mut self.targets {
            target.original_path = paths
                .iter()
                .position(|&p| Some(p) == target.path.as_deref())
                .map(|index| paths.swap_remove(index).to_owned());
        }
    }

    pub fn validate_probe(&self) -> Result<(), CoreError> {
        if self.targets.len() > 8 || (self.preset == ProbePreset::Custom && self.targets.is_empty())
        {
            return Err(
                CoreError::new("invalidSettings", "自定义探测需要 1 至 8 个端点。")
                    .field("targets"),
            );
        }
        for (index, t) in self.targets.iter().enumerate() {
            t.validate(self.preset).map_err(|mut e| {
                e.target_index = Some(index);
                e
            })?;
        }
        if self.preset == ProbePreset::Custom
            && self.family != AddressFamilyPolicy::Any
            && !self.active_targets().iter().any(|t| {
                t.host
                    .parse::<IpAddr>()
                    .ok()
                    .is_none_or(|ip| ip.is_ipv4() == (self.family == AddressFamilyPolicy::IPv4Only))
            })
        {
            return Err(CoreError::new(
                "invalidSettings",
                "生效探测目标的 IP 地址与地址族策略不匹配。",
            )
            .field("family"));
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), CoreError> {
        if self.adapter.len() != 36 || !Uuid::parse_str(&self.adapter).is_ok_and(|id| !id.is_nil())
        {
            return Err(CoreError::new("invalidSettings", "请选择无线网卡。").field("adapter"));
        }
        if self.profiles.len() > MAX_PROFILES {
            return Err(
                CoreError::new("profileLimit", "最多勾选 128 个轮询配置。").field("profiles")
            );
        }
        let mut names = HashSet::new();
        if self.profiles.is_empty()
            || self.profiles.iter().any(|p| {
                let hex = normalize(p.ssid_hex.as_deref());
                let tag = normalize(p.auth_tag.as_deref());
                p.name.is_empty()
                    || p.name.encode_utf16().count() > 255
                    || p.name.chars().any(char::is_control)
                    || !names.insert(&p.name)
                    || (!hex.is_empty() && !crate::identity::valid_hex(&hex))
                    || tag.encode_utf16().count() > 96
                    || tag.chars().any(char::is_control)
            })
        {
            return Err(
                CoreError::new("invalidSettings", "至少勾选一个有效配置，名称不能重复。")
                    .field("profiles"),
            );
        }
        for (field, value, range) in [
            ("interval", self.interval, 3..=120),
            ("failures", self.failures, 2..=10),
            ("joinSeconds", self.join_seconds, 8..=90),
            ("roundDelay", self.round_delay, 5..=300),
        ] {
            if !range.contains(&value) {
                return Err(
                    CoreError::new("invalidSettings", "检测间隔或重试设置超出范围。").field(field),
                );
            }
        }
        self.validate_probe()
    }
}
