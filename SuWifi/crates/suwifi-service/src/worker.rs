use crate::{cli::Startup, runtime};
use std::{cell::RefCell, sync::mpsc::SyncSender};
use suwifi_core::{
    error::CoreError, policy::validate_profiles, probe::ProbeMode, runtime::KeeperRuntime,
    setup::Result,
};
use suwifi_win32::{
    runtime::WindowsRuntime,
    scm::{account, power::SIGNALS, signal_loaded},
    storage::{Files, Reporter},
};

pub(crate) fn startup(
    verify: bool,
    ready: impl FnOnce() -> Result<()>,
    check: impl FnOnce() -> Result<()>,
    record: impl FnOnce(Result<()>),
) -> Result<()> {
    if verify {
        check()?;
        record(Ok(()));
        ready()
    } else {
        ready()?;
        record(check());
        Ok(())
    }
}

pub fn run(start: Startup, ready: SyncSender<()>) -> Result<()> {
    let files = Files::machine()?;
    let settings = files
        .settings()
        .and_then(|bytes| runtime::load(&bytes, start.generation.as_deref()))
        .inspect_err(|e| crate::diagnostics::event("配置读取失败", &e.message))?;
    let stop = &SIGNALS.stop;
    let writer = RefCell::new(Reporter::new(files));
    let mut rt = WindowsRuntime::new(&settings, |r| writer.borrow_mut().report(r))?;
    {
        let mut reporter = writer.borrow_mut();
        reporter.validation = Some("等待服务账户校验".into());
        let names = settings
            .profiles
            .iter()
            .map(|p| p.name.as_str())
            .collect::<Vec<_>>()
            .join(" → ");
        reporter.report_status_and_event("服务启动", &format!("轮询配置 {names}"), true);
    }
    startup(
        start.verify,
        || {
            if let Some(g) = &start.generation {
                signal_loaded(g)?;
            }
            ready
                .send(())
                .map_err(|_| CoreError::new("dispatcher", "服务调度已结束。"))
        },
        || {
            let candidates = rt
                .profiles(stop)
                .and_then(|p| validate_profiles(&settings, &p, false).map(|_| ()));
            if !start.verify {
                return candidates;
            }
            let detail = account::is_system()
                .and_then(|system| {
                    runtime::verify(system, candidates, || {
                        rt.check(ProbeMode::Normal, 4000, stop)
                    })
                })
                .inspect_err(|e| crate::diagnostics::event("安装检查未通过", &e.message))?;
            writer.borrow_mut().report_status_and_event(
                "首次联网检查通过",
                &format!("服务账户已验证 {detail}"),
                true,
            );
            Ok(())
        },
        |candidates| {
            let mut reporter = writer.borrow_mut();
            match candidates {
                Ok(()) => {
                    reporter.validation = Some("服务账户配置检查通过".into());
                    reporter.report_status_and_event(
                        "配置检查通过",
                        &format!("服务账户可使用全部 {} 个配置", settings.profiles.len()),
                        true,
                    );
                }
                Err(e) => {
                    reporter.validation = Some("服务账户配置待复核".into());
                    reporter.report_status_and_event(
                        "启动检查",
                        &format!("{e}。轮询时重新检查"),
                        true,
                    );
                }
            }
        },
    )?;
    rt.run(stop, &SIGNALS.resume)
}
