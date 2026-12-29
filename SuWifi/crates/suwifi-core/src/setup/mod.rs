mod rollback;
pub mod snapshot;
pub mod transaction;

pub use snapshot::*;
pub use transaction::{execute, Operation, Outcome};

use crate::{
    error::CoreError,
    identity::Profile,
    settings::Settings,
    storage::{
        baseline::ConfigBaseline,
        capacity::check_capacity,
        xml::{encode_settings, EncodeMode},
    },
};
use base64::{engine::general_purpose::STANDARD, Engine};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, CoreError>;

pub trait MutexGuard {
    fn abandoned(&self) -> bool;
}

pub trait SetupFs {
    fn lock(&self) -> Result<Box<dyn MutexGuard>>;
    fn preflight(&self) -> Result<String>;
    fn read(&mut self, file: FileId) -> FileReadState;
    fn protect(&mut self) -> Result<()>;
    fn backup(&mut self, file: FileId, id: Uuid, data: &[u8]) -> Result<String>;
    fn clean_backup(&mut self, file: FileId, id: Uuid) -> Result<()>;
    fn replace(&mut self, file: FileId, data: &[u8]) -> Result<()>;
    fn delete(&mut self, file: FileId) -> Result<()>;
    fn report_removed(&mut self);
    fn delay(&self, ms: u64) {
        std::thread::sleep(std::time::Duration::from_millis(ms));
    }
    fn diagnostic(&mut self, id: Uuid, message: &str) -> Result<()>;
}

pub trait ScmOps {
    fn query(&mut self) -> Result<Option<ServiceInfo>>;
    fn properties(&mut self) -> Result<Properties>;
    fn stop(&mut self) -> Result<()>;
    fn start(&mut self, generation: Option<&str>, verify: bool) -> Result<()>;
    fn register(&mut self, image: &str) -> Result<()>;
    fn delete(&mut self) -> Result<()>;
    fn set_start(&mut self, start: u32) -> Result<()>;
    fn set_recovery(&mut self, policy: &Recovery) -> Result<()>;
    fn describe(&mut self, text: &str) -> Result<()>;
}

pub trait ProfileAuthority {
    fn profiles(&mut self, settings: &Settings) -> Result<Vec<Profile>>;
}

pub fn apply_args(
    executable: &str,
    settings: &Settings,
    baseline: &ConfigBaseline,
    id: Uuid,
    verify: bool,
) -> Result<Vec<String>> {
    check_id(id)?;
    check_capacity(executable, settings, baseline)?;
    let xml = encode_settings(settings, EncodeMode::Submission(baseline))?;
    let mut args = vec![
        "--apply".into(),
        STANDARD.encode(xml),
        id.simple().to_string(),
    ];
    if verify {
        args.push("--verify".into());
    }
    Ok(args)
}

pub fn remove_args(baseline: &ConfigBaseline, id: Uuid) -> Result<Vec<String>> {
    check_id(id)?;
    let marker = match baseline {
        ConfigBaseline::Missing => "--missing".into(),
        ConfigBaseline::Corrupt => "--damaged".into(),
        ConfigBaseline::Valid { generation } => {
            format!("--generation={}", STANDARD.encode(generation))
        }
        ConfigBaseline::Unreadable { .. } => {
            return Err(CoreError::new(
                "unreadable",
                "配置暂时无法读取，请刷新后重试。",
            ))
        }
    };
    Ok(vec!["--remove".into(), marker, id.simple().to_string()])
}

fn check_id(id: Uuid) -> Result<()> {
    if id.is_nil() {
        return Err(CoreError::new("invalidTransaction", "事务 ID 不能为空。"));
    }
    Ok(())
}
