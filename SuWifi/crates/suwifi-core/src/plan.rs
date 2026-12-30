use crate::{
    identity::Profile,
    policy::{authorized, identity_changed, ProfileAvailability},
    settings::Settings,
};
use std::{cmp::Reverse, collections::HashMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanState {
    Fresh,
    Cached,
    Cooldown,
    UnconfirmedCache,
    Denied,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NearbySecurity {
    Personal,
    Open,
    EnhancedOpen,
    Enterprise,
    Unsupported,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyNetwork {
    pub ssid: String,
    pub ssid_hex: String,
    pub auth: String,
    pub cipher: String,
    pub security: NearbySecurity,
    pub quality: u8,
    pub connectable: bool,
}

#[derive(Debug, Clone)]
pub struct ScanResult {
    pub quality: HashMap<String, u8>,
    pub nearby: Vec<NearbyNetwork>,
    pub state: ScanState,
}

#[derive(Debug)]
pub struct Plan {
    pub items: Vec<Profile>,
    pub notice: String,
    pub signals: Option<ScanResult>,
}

pub fn make_plan(settings: &Settings, profiles: &[Profile], signals: Option<ScanResult>) -> Plan {
    let mut items = Vec::new();
    let mut skipped = Vec::new();
    for candidate in &settings.profiles {
        let name = &candidate.name;
        let reason = match profiles.iter().find(|p| p.name == *name) {
            Some(p) if authorized(settings, p) => {
                items.push(p.clone());
                continue;
            }
            Some(p) if identity_changed(settings, p) => "身份已变更，需重新确认",
            Some(p) if p.availability == ProfileAvailability::Unreadable => "暂时无法读取",
            Some(p) if p.open && !candidate.allow_open => "开放网络待确认风险",
            _ => "不可用",
        };
        skipped.push(format!("{name}（{reason}）"));
    }
    let signals = signals.filter(|_| settings.by_signal && !items.is_empty());
    let mut notice = match signals.as_ref() {
        None => "按指定顺序轮询",
        Some(scan) => {
            items.sort_by_key(|p| Reverse(scan.quality.get(&p.name).copied()));
            match scan.state {
                ScanState::Denied => "系统定位权限受限，按列表顺序轮询",
                ScanState::Failed => "读取信号失败，按列表顺序轮询",
                ScanState::UnconfirmedCache => "无法确认扫描结果，使用缓存",
                ScanState::Cached => "使用缓存信号",
                ScanState::Cooldown => "等待扫描冷却，按列表顺序轮询",
                ScanState::Fresh if scan.quality.is_empty() => "无可用信号数据，按列表顺序轮询",
                ScanState::Fresh => "有信号的配置优先，同强度按列表顺序",
            }
        }
    }
    .to_owned();
    if !skipped.is_empty() {
        notice.push_str(&format!("。跳过 {}", skipped.join("、")));
    }
    Plan {
        items,
        notice,
        signals,
    }
}
