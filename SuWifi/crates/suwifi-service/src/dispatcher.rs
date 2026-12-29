use crate::{cli::Startup, diagnostics, worker};
use std::{
    ptr::null_mut,
    sync::{
        atomic::{AtomicI32, Ordering},
        mpsc::{sync_channel, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};
use suwifi_core::{error::CoreError, setup::Result};
use suwifi_win32::{
    scm::power::{self, SIGNALS},
    SERVICE_NAME,
};
use windows_sys::Win32::System::Services::*;

static EXIT: AtomicI32 = AtomicI32::new(0);
const STOP_BUDGET: Duration = Duration::from_secs(8);
fn last() -> CoreError {
    diagnostics::io(std::io::Error::last_os_error())
}
fn report(handle: SERVICE_STATUS_HANDLE, state: u32, checkpoint: u32, code: u32) -> Result<()> {
    let status = SERVICE_STATUS {
        dwServiceType: SERVICE_WIN32_OWN_PROCESS,
        dwCurrentState: state,
        dwControlsAccepted: if state == SERVICE_RUNNING {
            SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_POWEREVENT
        } else {
            0
        },
        dwWin32ExitCode: code,
        dwCheckPoint: checkpoint,
        dwWaitHint: match state {
            SERVICE_START_PENDING => 18_000,
            SERVICE_STOP_PENDING => STOP_BUDGET.as_millis() as u32,
            _ => 0,
        },
        ..Default::default()
    };
    if unsafe { SetServiceStatus(handle, &status) } == 0 {
        return Err(last());
    }
    Ok(())
}
fn failed(detail: &str) -> ! {
    diagnostics::event("工作线程异常", detail);
    std::process::exit(2)
}
pub(crate) fn wait_for_exit(
    finished: impl Fn() -> bool,
    elapsed: impl Fn() -> Duration,
    mut sleep: impl FnMut(Duration),
) -> bool {
    while !finished() {
        let left = (STOP_BUDGET - diagnostics::STOP_LOG_BUDGET).saturating_sub(elapsed());
        if left.is_zero() {
            return false;
        }
        sleep(left.min(Duration::from_millis(50)));
    }
    true
}
fn supervise(handle: SERVICE_STATUS_HANDLE, args: Vec<String>) -> Result<()> {
    let startup = Startup::parse(&args)
        .ok_or_else(|| diagnostics::io(std::io::Error::from_raw_os_error(87)))?;
    let (tx, rx) = sync_channel(0);
    let worker = thread::Builder::new()
        .name("WLAN monitor".into())
        .spawn(move || worker::run(startup, tx))
        .map_err(diagnostics::io)?;
    let mut checkpoint = 1;
    loop {
        match rx.recv_timeout(Duration::from_secs(1)) {
            Ok(()) => break,
            Err(RecvTimeoutError::Timeout) => {
                checkpoint += 1;
                report(handle, SERVICE_START_PENDING, checkpoint, 0)?;
            }
            Err(RecvTimeoutError::Disconnected) => {
                return worker.join().unwrap_or_else(|_| failed("启动工作线程异常"))
            }
        }
    }
    let mut last_poll = Instant::now();
    report(handle, SERVICE_RUNNING, 0, 0)?;
    while !SIGNALS.stop.is_cancelled() && !worker.is_finished() {
        last_poll = Instant::now();
        thread::sleep(Duration::from_millis(50));
    }
    if SIGNALS.stop.is_cancelled() {
        // Stop can arrive at any point during the last polling interval.
        let end = last_poll + STOP_BUDGET;
        report(handle, SERVICE_STOP_PENDING, 1, 0)?;
        if !wait_for_exit(
            || worker.is_finished(),
            || last_poll.elapsed(),
            thread::sleep,
        ) {
            diagnostics::stop_event(end, "停止超时", "无线工作线程尚未退出，等待原生调用返回");
            return Ok(());
        }
        let result = worker
            .join()
            .unwrap_or_else(|_| Err(CoreError::new("worker", "无线工作线程异常退出")));
        if let Err(e) = result {
            if e.kind != "cancelled" {
                diagnostics::stop_event(end, "工作线程异常", "监测异常结束");
                return Err(e);
            }
        }
        diagnostics::stop_event(end, "已停止", "本次监测结束");
        return Ok(());
    }
    match worker.join() {
        Err(_) => failed("无线工作线程异常退出"),
        Ok(Err(e)) => failed(&e.message),
        Ok(Ok(())) => failed("监测意外结束"),
    }
}
unsafe extern "system" fn service_main(argc: u32, argv: *mut *mut u16) {
    let result = std::panic::catch_unwind(|| -> Result<()> {
        let handle = power::register()?;
        report(handle, SERVICE_START_PENDING, 1, 0)?;
        let args = (1..argc as usize)
            .map(|i| unsafe {
                let p = *argv.add(i);
                let mut n = 0;
                while *p.add(n) != 0 {
                    n += 1;
                }
                String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
            })
            .collect();
        let outcome = supervise(handle, args);
        let code = outcome.as_ref().err().map_or(0, diagnostics::exit_code);
        EXIT.store(code, Ordering::Release);
        report(handle, SERVICE_STOPPED, 0, code as u32)
    });
    match result {
        Err(_) => failed("服务调度异常"),
        Ok(Err(e)) => EXIT.store(diagnostics::exit_code(&e), Ordering::Release),
        Ok(Ok(())) => {}
    }
}
pub fn run() -> Result<()> {
    let mut name: Vec<_> = SERVICE_NAME.encode_utf16().chain([0]).collect();
    let table = [
        SERVICE_TABLE_ENTRYW {
            lpServiceName: name.as_mut_ptr(),
            lpServiceProc: Some(service_main),
        },
        SERVICE_TABLE_ENTRYW {
            lpServiceName: null_mut(),
            lpServiceProc: None,
        },
    ];
    if unsafe { StartServiceCtrlDispatcherW(table.as_ptr()) } == 0 {
        return Err(last());
    }
    match EXIT.load(Ordering::Acquire) {
        0 => Ok(()),
        code => Err(diagnostics::io(std::io::Error::from_raw_os_error(code))),
    }
}
