use super::{
    baseline::ConfigBaseline,
    xml::{encode_settings, EncodeMode},
};
use crate::{
    error::CoreError,
    settings::{ProbePreset, Settings},
};

pub const COMMAND_LIMIT: usize = 30_000;

pub fn command_length(executable: &str, xml: &str) -> usize {
    executable.encode_utf16().count() + 4 + 33 + 9 + 8 + 4 * xml.len().div_ceil(3)
}

pub fn check_capacity(
    executable: &str,
    settings: &Settings,
    baseline: &ConfigBaseline,
) -> Result<usize, CoreError> {
    let length = |s| {
        encode_settings(s, EncodeMode::Submission(baseline))
            .map(|xml| command_length(executable, &xml))
    };
    let total = length(settings)?;
    if total <= COMMAND_LIMIT {
        return Ok(total);
    }
    if !settings.targets.is_empty() {
        let reduced = Settings {
            preset: ProbePreset::China,
            targets: vec![],
            ..settings.clone()
        };
        if length(&reduced)? <= COMMAND_LIMIT {
            return Err(
                CoreError::new("targetsTooLong", "请减少自定义端点或缩短主机名和路径。")
                    .field("targets"),
            );
        }
    }
    Err(CoreError::new("profilesTooLong", "请减少勾选的无线配置。").field("profiles"))
}
