use super::ProbeMode;
use crate::settings::{ProbePreset, ProbeScope, ProbeTarget, Settings};

pub fn targets(settings: &Settings, mode: ProbeMode) -> Vec<ProbeTarget> {
    let internet = mode == ProbeMode::Normal && settings.has_internet();
    match settings.preset {
        ProbePreset::Custom => settings
            .targets
            .iter()
            .filter(|t| (t.scope() == ProbeScope::Internet) == internet)
            .cloned()
            .collect(),
        _ if !internet => vec![],
        ProbePreset::China => ["www.baidu.com", "www.microsoft.com", "www.qq.com"]
            .map(ProbeTarget::tls)
            .into(),
        ProbePreset::Global => vec![
            ProbeTarget::tls("www.microsoft.com"),
            ProbeTarget::tls("www.cloudflare.com"),
            ProbeTarget::tls("www.apple.com"),
            ProbeTarget {
                sni_host: Some("cloudflare-dns.com".into()),
                ..ProbeTarget::tls("1.1.1.1")
            },
        ],
    }
}
