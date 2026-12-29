use super::Result;
use crate::error::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FileId {
    Settings,
    Binary,
}
impl FileId {
    pub fn name(self) -> &'static str {
        match self {
            Self::Settings => "settings.xml",
            Self::Binary => "suwifi-service.exe",
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum FileReadState {
    Missing,
    Present(Vec<u8>),
    ReadFailed(CoreError),
}
impl FileReadState {
    pub fn into_bytes(self) -> Result<Option<Vec<u8>>> {
        match self {
            Self::Missing => Ok(None),
            Self::Present(bytes) => Ok(Some(bytes)),
            Self::ReadFailed(err) => Err(err),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServiceInfo {
    pub image: String,
    pub account: String,
    pub start_type: u32,
    pub running: bool,
    pub own_process: bool,
}

impl ServiceInfo {
    pub fn automatic(&self) -> bool {
        self.start_type == 2
    }
    pub fn validate(&self, image: &str) -> Result<()> {
        if !self.own_process || !self.image.eq_ignore_ascii_case(image) {
            return Err(CoreError::new(
                "serviceConflict",
                "已有同名服务，路径或服务类型不符。",
            ));
        }
        if !["", "LocalSystem", r"NT AUTHORITY\LocalSystem"]
            .iter()
            .any(|s| self.account.eq_ignore_ascii_case(s))
        {
            return Err(CoreError::new(
                "serviceAccount",
                "现有服务登录账户不是 LocalSystem，请先核对服务账户。",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Recovery {
    pub reset_seconds: u32,
    pub actions: Vec<(i32, u32)>,
    pub reboot_message: String,
    pub command: String,
}

impl Recovery {
    pub fn keeper() -> Self {
        Self {
            reset_seconds: 86400,
            actions: vec![(1, 15000), (1, 30000), (1, 60000)],
            ..Default::default()
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Properties {
    pub description: String,
    pub recovery: Recovery,
}
