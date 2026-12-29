use super::xml::{decode_settings, DecodeMode};
use crate::{error::CoreError, settings::Settings};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ConfigBaseline {
    Missing,
    Valid { generation: String },
    Corrupt,
    Unreadable { reason: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigSnapshot {
    pub baseline: ConfigBaseline,
    pub settings: Option<Settings>,
}

impl ConfigSnapshot {
    pub fn from_read(read: Result<Option<&[u8]>, String>) -> Self {
        let baseline = match read {
            Ok(None) => ConfigBaseline::Missing,
            Err(reason) => ConfigBaseline::Unreadable { reason },
            Ok(Some(bytes)) => {
                if let Some(decoded) = std::str::from_utf8(bytes)
                    .ok()
                    .and_then(|xml| decode_settings(xml, DecodeMode::Deployed).ok())
                {
                    return Self {
                        baseline: decoded.baseline,
                        settings: Some(decoded.settings),
                    };
                }
                ConfigBaseline::Corrupt
            }
        };
        Self {
            baseline,
            settings: None,
        }
    }
}

pub fn check_baseline(
    expected: &ConfigBaseline,
    current: &ConfigSnapshot,
) -> Result<(), CoreError> {
    if matches!(expected, ConfigBaseline::Unreadable { .. })
        || matches!(current.baseline, ConfigBaseline::Unreadable { .. })
    {
        return Err(CoreError::new(
            "unreadable",
            "配置暂时无法读取，请刷新后重试。",
        ));
    }
    if expected != &current.baseline {
        return Err(CoreError::new(
            "conflict",
            "配置已被其他窗口或进程更新，请刷新后重试。",
        ));
    }
    Ok(())
}
