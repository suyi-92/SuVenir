use suwifi_core::{clock::CancelToken, error::CoreError};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeError {
    InvalidHandle,
    Denied,
    Missing,
    Unavailable,
    MissingEntry,
    Transient,
}

pub fn classify(code: u32) -> NativeError {
    match code {
        6 | 1062 | 1702 | 1722 | 1726 => NativeError::InvalidHandle,
        5 => NativeError::Denied,
        2 | 1168 => NativeError::Missing,
        126 => NativeError::Unavailable,
        127 => NativeError::MissingEntry,
        _ => NativeError::Transient,
    }
}

pub fn native_error(code: u32) -> CoreError {
    let (kind, detail) = match code {
        1062 => ("serviceStopped", "WLAN 服务未启动"),
        126 => ("wlanUnavailable", "系统未安装无线网络组件"),
        127 => ("wlanEntryMissing", "系统缺少 WLAN 接口"),
        5 => ("accessDenied", "访问被拒绝"),
        2 | 1168 => ("missing", "找不到网卡或配置"),
        1223 => ("cancelled", "操作已取消"),
        _ => ("nativeError", "Windows 网络接口暂时不可用"),
    };
    let mut e = CoreError::new(kind, format!("{detail}（{code}）"));
    e.win32_code = Some(code);
    e
}

pub type NativeResult<T> = Result<T, u32>;

pub(crate) fn check(code: u32) -> NativeResult<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(code)
    }
}

pub(crate) fn active(cancel: &CancelToken) -> NativeResult<()> {
    if cancel.is_cancelled() {
        Err(1223)
    } else {
        Ok(())
    }
}
