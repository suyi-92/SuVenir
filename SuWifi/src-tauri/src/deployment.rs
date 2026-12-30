use serde::{Deserialize, Serialize};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::{null, null_mut},
};
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    identity::Profile,
    policy::deployment_profiles,
    settings::Settings,
    setup::{apply_args, remove_args, FileId, Result},
    storage::{
        baseline::{check_baseline, ConfigBaseline, ConfigSnapshot},
        capacity::{check_capacity, COMMAND_LIMIT},
    },
};
use suwifi_win32::{
    error::native_error,
    storage::{self, Files},
    wlan::WlanClient,
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_CANCELLED, WAIT_OBJECT_0},
    Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
    },
    System::{
        Com::*,
        Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE},
    },
    UI::Shell::*,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApplyRequest {
    settings: Settings,
    baseline: ConfigBaseline,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveRequest {
    baseline: ConfigBaseline,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationResult {
    settings: Settings,
    command_length: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentResult {
    transaction_id: String,
    baseline: ConfigBaseline,
    warnings: Vec<String>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}
fn invalid_image() -> CoreError {
    CoreError::new(
        "companion",
        "请将与管理窗口同版本的 suwifi-service.exe 放在程序同一目录。",
    )
}
fn companion() -> Result<String> {
    let exe = std::env::current_exe().map_err(|_| invalid_image())?;
    let path = exe.with_file_name(FileId::Binary.name());
    path.into_os_string()
        .into_string()
        .map_err(|_| invalid_image())
}

fn check_version(file: &[u16]) -> Result<()> {
    unsafe {
        let size = GetFileVersionInfoSizeW(file.as_ptr(), null_mut());
        if size == 0 {
            return Err(invalid_image());
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(file.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0 {
            return Err(invalid_image());
        }
        let mut ptr = null_mut();
        let mut length = 0;
        if VerQueryValueW(
            data.as_ptr().cast(),
            wide("\\").as_ptr(),
            &mut ptr,
            &mut length,
        ) == 0
            || length < size_of::<VS_FIXEDFILEINFO>() as u32
        {
            return Err(invalid_image());
        }
        let info = ptr.cast::<VS_FIXEDFILEINFO>().read_unaligned();
        let (hi, lo) = (info.dwFileVersionMS, info.dwFileVersionLS);
        let version = format!("{}.{}.{}", hi >> 16, hi & 65535, lo >> 16);
        if version != env!("CARGO_PKG_VERSION") || lo & 65535 != 0 {
            return Err(invalid_image());
        }
        let key = wide(r"\StringFileInfo\040904B0\OriginalFilename");
        if VerQueryValueW(data.as_ptr().cast(), key.as_ptr(), &mut ptr, &mut length) == 0
            || std::slice::from_raw_parts(ptr.cast::<u16>(), length as usize)
                != wide(FileId::Binary.name())
        {
            return Err(invalid_image());
        }
    }
    Ok(())
}

fn preflight(
    req: &mut ApplyRequest,
    current: &ConfigSnapshot,
    path: &str,
    profiles: impl FnOnce(Uuid) -> Result<Vec<Profile>>,
) -> Result<ValidationResult> {
    check_baseline(&req.baseline, current)?;
    if let Some(saved) = &current.settings {
        req.settings.restore_legacy_paths(saved);
    }
    req.settings.validate()?;
    let id = Uuid::parse_str(&req.settings.adapter).map_err(|_| native_error(87))?;
    let settings = deployment_profiles(&req.settings, current.settings.as_ref(), &profiles(id)?)?;
    let command_length = check_capacity(path, &settings, &req.baseline)?;
    Ok(ValidationResult {
        settings,
        command_length,
    })
}
fn prepare(req: &mut ApplyRequest, path: &str, cancel: &CancelToken) -> Result<ValidationResult> {
    preflight(req, &Files::machine()?.snapshot(), path, |id| {
        let mut client = WlanClient::default();
        if !client
            .adapters(cancel)
            .map_err(native_error)?
            .iter()
            .any(|a| a.id == id)
        {
            return Err(CoreError::new("offline", "请选择在线的无线网卡。"));
        }
        client.profiles(id, cancel).map_err(native_error)
    })
}
pub fn validate(mut req: ApplyRequest, cancel: &CancelToken) -> Result<ValidationResult> {
    prepare(&mut req, &companion()?, cancel)
}
pub fn apply(mut req: ApplyRequest, cancel: &CancelToken) -> Result<DeploymentResult> {
    let id = Uuid::new_v4();
    let path = companion()?;
    let verified = prepare(&mut req, &path, cancel)?;
    let args = apply_args(&path, &verified.settings, &req.baseline, id, false)?;
    launch(&path, args, id, &req.baseline, cancel)
}
pub fn remove(req: RemoveRequest, cancel: &CancelToken) -> Result<DeploymentResult> {
    let id = Uuid::new_v4();
    check_baseline(&req.baseline, &Files::machine()?.snapshot())?;
    launch(
        &companion()?,
        remove_args(&req.baseline, id)?,
        id,
        &req.baseline,
        cancel,
    )
}

fn failure(id: Uuid, code: u32, detail: Option<String>) -> CoreError {
    let mut e = if code == ERROR_CANCELLED {
        CoreError::new("cancelled", "已取消管理员授权。")
    } else {
        let detail = detail
            .as_deref()
            .unwrap_or("请按上方事务 ID 检查提权账户下的 setup.log。");
        let detail = detail
            .strip_prefix(&format!("{} ", id.simple()))
            .unwrap_or(detail);
        CoreError::new(
            "setup",
            format!("服务设置未完成，退出码 {code}。\n{detail}"),
        )
    };
    e.win32_code = Some(code);
    e.transaction_id = Some(id.simple().to_string());
    e
}
fn exit_failure(
    id: Uuid,
    code: u32,
    detail: Option<String>,
    expected: &ConfigBaseline,
    snapshot: impl FnOnce() -> Result<ConfigSnapshot>,
) -> CoreError {
    let mut error = failure(id, code, detail);
    if code != ERROR_CANCELLED {
        match snapshot() {
            Ok(after) => {
                if let Err(e) = check_baseline(expected, &after) {
                    error.kind = e.kind;
                }
            }
            Err(_) => error.kind = "unreadable",
        }
    }
    error
}

fn launch(
    path: &str,
    args: Vec<String>,
    id: Uuid,
    expected: &ConfigBaseline,
    cancel: &CancelToken,
) -> Result<DeploymentResult> {
    let parameters = args.join(" ");
    if path.encode_utf16().count() + parameters.len() + 4 > COMMAND_LIMIT {
        return Err(CoreError::new("capacity", "部署参数超出命令行长度限制。"));
    }
    let directory = std::path::Path::new(path)
        .parent()
        .ok_or_else(invalid_image)?;
    let _guard = storage::open_companion(directory).map_err(|_| invalid_image())?;
    let file = wide(path);
    check_version(&file)?;
    ensure_active(cancel)?;
    let code = runas(file, wide(&parameters)).map_err(|code| failure(id, code, None))?;
    let detail = storage::setup_detail(id).ok().flatten();
    if code != 0 {
        return Err(exit_failure(id, code, detail, expected, || {
            Ok(Files::machine()?.snapshot())
        }));
    }
    Ok(DeploymentResult {
        transaction_id: id.simple().to_string(),
        baseline: Files::machine()?.snapshot().baseline,
        warnings: detail.into_iter().collect(),
    })
}

fn in_sta<T: Send + 'static>(
    work: impl FnOnce() -> std::result::Result<T, u32> + Send + 'static,
) -> std::result::Result<T, u32> {
    std::thread::spawn(move || unsafe {
        let hr = CoInitializeEx(
            null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        );
        if hr < 0 {
            return Err(hr as u32);
        }
        let result = work();
        CoUninitialize();
        result
    })
    .join()
    .unwrap_or(Err(windows_sys::Win32::Foundation::ERROR_GEN_FAILURE))
}

fn runas(file: Vec<u16>, parameters: Vec<u16>) -> std::result::Result<u32, u32> {
    let process = in_sta(move || {
        let verb = wide("runas");
        let mut info = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
            lpVerb: verb.as_ptr(),
            lpFile: file.as_ptr(),
            lpParameters: parameters.as_ptr(),
            nShow: 0,
            ..Default::default()
        };
        unsafe {
            if ShellExecuteExW(&mut info) == 0 {
                return Err(GetLastError());
            }
            if info.hProcess.is_null() {
                return Err(6);
            }
            Ok(OwnedHandle::from_raw_handle(info.hProcess))
        }
    })?;
    unsafe {
        let mut code = 0;
        if WaitForSingleObject(process.as_raw_handle(), INFINITE) != WAIT_OBJECT_0
            || GetExitCodeProcess(process.as_raw_handle(), &mut code) == 0
        {
            return Err(GetLastError());
        }
        Ok(code)
    }
}
#[cfg(test)]
#[path = "../../tests/native/desktop_deployment.rs"]
mod tests;
