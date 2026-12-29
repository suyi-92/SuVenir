use suwifi_core::{
    error::CoreError,
    probe::Health,
    settings::Settings,
    setup::Result,
    storage::{
        baseline::ConfigBaseline,
        xml::{decode_settings, DecodeMode},
    },
};

pub fn load(bytes: &[u8], expected: Option<&str>) -> Result<Settings> {
    let xml =
        std::str::from_utf8(bytes).map_err(|_| CoreError::new("encoding", "配置文件编码无效。"))?;
    let decoded = decode_settings(xml, DecodeMode::Deployed)?;
    if let Some(expected) = expected {
        if !matches!(decoded.baseline,ConfigBaseline::Valid{generation} if generation==expected) {
            return Err(CoreError::new(
                "generation",
                "读取到的服务配置与部署代次不符。",
            ));
        }
    }
    Ok(decoded.settings)
}
pub fn verify(
    system: bool,
    candidates: Result<()>,
    mut probe: impl FnMut() -> Result<Health>,
) -> Result<String> {
    if !system {
        return Err(CoreError::new(
            "account",
            "严格校验要求服务以 LocalSystem 账户运行。",
        ));
    }
    candidates?;
    for _ in 0..3 {
        let health = probe()?;
        if health.online {
            return Ok(health.detail);
        }
    }
    Err(CoreError::new("offline", "安装时后台无法验证探测目标。"))
}
