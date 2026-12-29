use crate::{
    error::CoreError,
    identity::{normalize, Profile},
    settings::Settings,
};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProfileAvailability {
    Available,
    Locked,
    Missing,
    Unreadable,
}

pub fn availability(p: &Profile) -> ProfileAvailability {
    match p.metadata_error {
        2 | 1168 => ProfileAvailability::Missing,
        5 => ProfileAvailability::Locked,
        0 if allowed(p) => ProfileAvailability::Available,
        0 => ProfileAvailability::Locked,
        _ => ProfileAvailability::Unreadable,
    }
}

pub fn saved(p: &Profile) -> bool {
    availability(p) == ProfileAvailability::Unreadable
        || p.metadata_error == 5
        || (p.metadata_error == 0 && (p.has_key || p.open || p.auth == "OWE" || p.enterprise()))
}

pub fn allowed(p: &Profile) -> bool {
    p.metadata_error == 0
        && !p.user_only
        && p.can_connect
        && ((p.personal() && p.has_key)
            || p.open
            || p.auth == "OWE"
            || (p.enterprise() && p.machine_auth))
}

pub fn identity_changed(settings: &Settings, p: &Profile) -> bool {
    if p.metadata_error != 0 {
        return false;
    }
    let Some(known) = settings.profiles.iter().find(|c| c.name == p.name) else {
        return false;
    };
    let hex = normalize(known.ssid_hex.as_deref());
    let tag = normalize(known.auth_tag.as_deref());
    (!hex.is_empty() && hex != normalize(Some(&p.ssid_hex)))
        || (!tag.is_empty() && tag != normalize(Some(&p.auth_tag)))
}

pub fn authorized(settings: &Settings, p: &Profile) -> bool {
    settings
        .profiles
        .iter()
        .any(|c| c.name == p.name && (!p.open || c.allow_open))
        && allowed(p)
        && !identity_changed(settings, p)
}

pub fn validate_profiles(
    settings: &Settings,
    profiles: &[Profile],
    capture: bool,
) -> Result<Settings, CoreError> {
    settings.validate()?;
    let mut result = settings.clone();
    for candidate in &mut result.profiles {
        let unavailable =
            || CoreError::new("profileUnavailable", "请选择所有用户可用且可连接的配置。");
        let p = profiles
            .iter()
            .find(|p| p.name == candidate.name)
            .ok_or_else(unavailable)?;
        if availability(p) == ProfileAvailability::Unreadable {
            let mut error = CoreError::new("profileUnreadable", "已选配置暂不可读，请刷新后重试。");
            error.win32_code = Some(p.metadata_error);
            return Err(error);
        }
        if identity_changed(settings, p) {
            return Err(CoreError::new(
                "identityChanged",
                "配置身份已变更，请重新确认。",
            ));
        }
        if !allowed(p) {
            return Err(unavailable());
        }
        if p.open && !candidate.allow_open {
            return Err(CoreError::new("openRisk", "请先确认开放网络风险。"));
        }
        if capture {
            candidate.ssid_hex = Some(normalize(Some(&p.ssid_hex)));
            candidate.auth_tag = Some(normalize(Some(&p.auth_tag)));
        }
    }
    if capture {
        result.validate()?;
    }
    Ok(result)
}

pub fn deployment_profiles(
    settings: &Settings,
    saved: Option<&Settings>,
    profiles: &[Profile],
) -> Result<Settings, CoreError> {
    if let Some(previous) = saved.filter(|p| p.adapter.eq_ignore_ascii_case(&settings.adapter)) {
        if profiles.iter().any(|p| {
            availability(p) == ProfileAvailability::Unreadable
                && previous.profiles.iter().any(|c| c.name == p.name)
        }) {
            return Err(CoreError::new(
                "profileUnreadable",
                "原白名单中有配置暂不可读，请刷新后重试。",
            ));
        }
    }
    let mut result = validate_profiles(settings, profiles, true)?;
    for candidate in &mut result.profiles {
        candidate.allow_open &= profiles.iter().any(|p| p.name == candidate.name && p.open);
    }
    Ok(result)
}
