use super::{
    check, handle,
    mutex::PROTECTED,
    query::{inspect, Service},
    wide,
};
use crate::{
    storage::{acl::Descriptor, win_error},
    SERVICE_NAME,
};
use std::{
    os::windows::io::{AsRawHandle, OwnedHandle},
    ptr::{null, null_mut},
};
use suwifi_core::{
    error::CoreError,
    setup::{Properties, Recovery, Result, ScmOps, ServiceInfo},
};
use windows_sys::Win32::{
    Foundation::*,
    System::{Services::*, Threading::*},
};

pub struct Manager;
fn event_name(generation: &str) -> Vec<u16> {
    wide(&format!(r"Global\SuWifi.Loaded.{generation}"))
}
fn loaded_event(generation: &str) -> Result<OwnedHandle> {
    let sd = Descriptor::new(PROTECTED)?;
    let name = event_name(generation);
    unsafe {
        let raw = CreateEventW(&sd.attributes(), 1, 0, name.as_ptr());
        let code = GetLastError();
        let event = handle(raw)?;
        if code == ERROR_ALREADY_EXISTS {
            return Err(win_error(ERROR_ALREADY_EXISTS));
        }
        Ok(event)
    }
}
pub fn signal_loaded(generation: &str) -> Result<()> {
    let event =
        handle(unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, event_name(generation).as_ptr()) })?;
    check(unsafe { SetEvent(event.as_raw_handle()) })
}
impl ScmOps for Manager {
    fn query(&mut self) -> Result<Option<ServiceInfo>> {
        inspect(true)
    }
    fn properties(&mut self) -> Result<Properties> {
        Service::open(SERVICE_QUERY_CONFIG)?.properties()
    }
    fn register(&mut self, image: &str) -> Result<()> {
        let scm = Service::manager(SC_MANAGER_CREATE_SERVICE)?;
        let _service = Service::new(unsafe {
            CreateServiceW(
                scm.0,
                wide(SERVICE_NAME).as_ptr(),
                wide("SuWifi WLAN 守护").as_ptr(),
                SERVICE_QUERY_STATUS,
                SERVICE_WIN32_OWN_PROCESS,
                SERVICE_AUTO_START,
                SERVICE_ERROR_NORMAL,
                wide(image).as_ptr(),
                null(),
                null_mut(),
                null(),
                null(),
                null(),
            )
        })?;
        Ok(())
    }
    fn set_start(&mut self, start: u32) -> Result<()> {
        let service = Service::open(SERVICE_CHANGE_CONFIG)?;
        check(unsafe {
            ChangeServiceConfigW(
                service.0,
                SERVICE_NO_CHANGE,
                start,
                SERVICE_NO_CHANGE,
                null(),
                null(),
                null_mut(),
                null(),
                null(),
                null(),
                null(),
            )
        })
    }
    fn delete(&mut self) -> Result<()> {
        let service = Service::open(windows_sys::Win32::Storage::FileSystem::DELETE)?;
        check(unsafe { DeleteService(service.0) })
    }
    fn set_recovery(&mut self, policy: &Recovery) -> Result<()> {
        let service = Service::open(SERVICE_CHANGE_CONFIG | SERVICE_START)?;
        let mut reboot = wide(&policy.reboot_message);
        let mut command = wide(&policy.command);
        let mut actions: Vec<_> = policy
            .actions
            .iter()
            .map(|&(kind, delay)| SC_ACTION {
                Type: kind,
                Delay: delay,
            })
            .collect();
        let info = SERVICE_FAILURE_ACTIONSW {
            dwResetPeriod: policy.reset_seconds,
            lpRebootMsg: reboot.as_mut_ptr(),
            lpCommand: command.as_mut_ptr(),
            cActions: actions.len() as _,
            lpsaActions: actions.as_mut_ptr(),
        };
        check(unsafe {
            ChangeServiceConfig2W(
                service.0,
                SERVICE_CONFIG_FAILURE_ACTIONS,
                (&raw const info).cast(),
            )
        })
    }
    fn describe(&mut self, text: &str) -> Result<()> {
        let service = Service::open(SERVICE_CHANGE_CONFIG)?;
        let mut description = wide(text);
        let info = SERVICE_DESCRIPTIONW {
            lpDescription: description.as_mut_ptr(),
        };
        check(unsafe {
            ChangeServiceConfig2W(
                service.0,
                SERVICE_CONFIG_DESCRIPTION,
                (&raw const info).cast(),
            )
        })
    }
    fn stop(&mut self) -> Result<()> {
        let service = Service::open(SERVICE_STOP | SERVICE_QUERY_STATUS)?;
        if service.stable()?.dwCurrentState == SERVICE_STOPPED {
            return Ok(());
        }
        let mut status = SERVICE_STATUS::default();
        if let Err(e) =
            check(unsafe { ControlService(service.0, SERVICE_CONTROL_STOP, &mut status) })
        {
            if e.win32_code != Some(ERROR_SERVICE_NOT_ACTIVE) {
                return Err(e);
            }
        }
        service.wait_stopped()
    }
    fn start(&mut self, generation: Option<&str>, verify: bool) -> Result<()> {
        let service = Service::open(SERVICE_START | SERVICE_QUERY_STATUS)?;
        let loaded = generation.map(loaded_event).transpose()?;
        let mut args = Vec::new();
        if let Some(g) = generation {
            args.push(wide(&format!("generation={g}")));
        }
        if verify {
            args.push(wide("verify-online"));
        }
        let args_ptr: Vec<_> = args.iter().map(|s| s.as_ptr()).collect();
        let argv = if args_ptr.is_empty() {
            null()
        } else {
            args_ptr.as_ptr()
        };
        check(unsafe { StartServiceW(service.0, args.len() as _, argv) })?;
        let status = service.stable()?;
        if status.dwCurrentState != SERVICE_RUNNING {
            if status.dwWin32ExitCode != 0 {
                let mut e = win_error(status.dwWin32ExitCode);
                if verify {
                    e.message = format!("服务启动或严格联网校验失败，请检查 events.log。{e}");
                }
                return Err(e);
            }
            return Err(CoreError::new("start", "服务未能启动。"));
        }
        if loaded.is_some_and(
            |event| unsafe { WaitForSingleObject(event.as_raw_handle(), 0) } != WAIT_OBJECT_0,
        ) {
            return Err(CoreError::new("generation", "服务未确认加载目标代次。"));
        }
        Ok(())
    }
}
