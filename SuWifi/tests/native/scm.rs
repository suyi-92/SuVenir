use super::{power::Signals, query::wait_stable};
use std::{cell::Cell, time::Duration};
use windows_sys::Win32::System::Services::*;

#[test]
fn pending_states_are_polled_every_200ms_and_timeout_at_18_seconds() {
    for (pending, done) in [
        (SERVICE_START_PENDING, SERVICE_RUNNING),
        (SERVICE_STOP_PENDING, SERVICE_STOPPED),
    ] {
        for timeout in [false, true] {
            let clock = Cell::new(Duration::ZERO);
            let result = wait_stable(
                pending == SERVICE_STOP_PENDING,
                || {
                    Ok(SERVICE_STATUS {
                        dwCurrentState: if timeout || clock.get() < Duration::from_millis(400) {
                            pending
                        } else {
                            done
                        },
                        ..Default::default()
                    })
                },
                || clock.get(),
                |delta| {
                    assert_eq!(delta, Duration::from_millis(200));
                    clock.set(clock.get() + delta);
                },
            );
            if timeout {
                assert_eq!(result.err().unwrap().win32_code, Some(1460));
                assert_eq!(clock.get(), Duration::from_secs(18));
            } else {
                assert_eq!(result.unwrap().dwCurrentState, done);
                assert_eq!(clock.get(), Duration::from_millis(400));
            }
        }
    }
}
#[test]
fn stop_waits_through_running_until_the_supervisor_acknowledges_cancel() {
    let mut states = [
        SERVICE_RUNNING,
        SERVICE_RUNNING,
        SERVICE_STOP_PENDING,
        SERVICE_STOPPED,
    ]
    .into_iter();
    let clock = Cell::new(Duration::ZERO);
    let status = wait_stable(
        true,
        || {
            Ok(SERVICE_STATUS {
                dwCurrentState: states.next().unwrap(),
                ..Default::default()
            })
        },
        || clock.get(),
        |delay| clock.set(clock.get() + delay),
    )
    .unwrap();
    assert_eq!(status.dwCurrentState, SERVICE_STOPPED);
    assert_eq!(clock.get(), Duration::from_millis(600));
}
#[test]
fn power_events_never_stop_worker_but_shutdown_and_stop_do() {
    for command in [SERVICE_CONTROL_STOP, SERVICE_CONTROL_SHUTDOWN] {
        let signals = Signals::default();
        for event in [6, 7, 18, 4] {
            assert_eq!(signals.control(SERVICE_CONTROL_POWEREVENT, event), 0);
            assert!(!signals.stop.is_cancelled());
        }
        signals.control(command, 0);
        assert!(signals.stop.is_cancelled());
    }
}
#[test]
fn service_marked_for_delete_keeps_native_code_and_recovery_hint() {
    let e = crate::storage::win_error(1072);
    assert_eq!(e.win32_code, Some(1072));
    assert!(e.message.contains("1072") && e.message.contains("关闭服务管理窗口"));
}
#[test]
fn protected_security_descriptors_parse_without_touching_system_objects() {
    use crate::storage::acl::Descriptor;
    Descriptor::new(super::mutex::PROTECTED).unwrap();
    for directory in [true, false] {
        Descriptor::machine(directory).unwrap();
    }
}
