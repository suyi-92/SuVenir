use crate::{
    cli::{parse, Action, Command, Startup},
    diagnostics, runtime,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use suwifi_core::{
    error::CoreError,
    probe::Health,
    settings::{Candidate, Settings},
    setup::{apply_args, remove_args},
    storage::{
        baseline::ConfigBaseline,
        xml::{encode_settings, EncodeMode},
    },
};
use uuid::Uuid;

const TX: Uuid = Uuid::from_u128(5);
fn settings() -> Settings {
    Settings {
        adapter: Uuid::from_u128(1).to_string(),
        profiles: vec![Candidate {
            name: "无线".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}
fn cli(s: &str) -> Option<Command> {
    parse(&s.split_whitespace().map(str::to_owned).collect::<Vec<_>>())
}
#[test]
fn service_apply_and_remove_round_trip_for_every_baseline() {
    assert_eq!(cli("--service"), Some(Command::Service));
    let s = settings();
    for baseline in [
        ConfigBaseline::Missing,
        ConfigBaseline::Corrupt,
        ConfigBaseline::Valid {
            generation: "".into(),
        },
        ConfigBaseline::Valid {
            generation: "旧代次".into(),
        },
    ] {
        for verify in [true, false] {
            let args = apply_args("suwifi-service.exe", &s, &baseline, TX, verify).unwrap();
            let xml = encode_settings(&s, EncodeMode::Submission(&baseline)).unwrap();
            assert_eq!(
                parse(&args),
                Some(Command::Setup {
                    id: TX,
                    action: Action::Apply { xml, verify }
                })
            );
        }
        let args = remove_args(&baseline, TX).unwrap();
        assert_eq!(
            parse(&args),
            Some(Command::Setup {
                id: TX,
                action: Action::Remove(Some(baseline))
            })
        );
    }
    let bad = ConfigBaseline::Unreadable {
        reason: "locked".into(),
    };
    assert!(remove_args(&ConfigBaseline::Missing, Uuid::nil()).is_err());
    assert!(apply_args("service", &s, &ConfigBaseline::Missing, Uuid::nil(), false).is_err());
    assert!(remove_args(&bad, TX).is_err());
    assert!(apply_args("service", &s, &bad, TX, false).is_err());
}
#[test]
fn optional_transaction_and_verification_are_unambiguous() {
    assert!(matches!(
        cli("--remove"),
        Some(Command::Setup {
            action: Action::Remove(None),
            ..
        })
    ));
    assert_eq!(
        cli(&format!("--remove {}", TX.simple())),
        Some(Command::Setup {
            id: TX,
            action: Action::Remove(None)
        })
    );
    for suffix in ["", " --verify"] {
        let args = format!("--apply {}{suffix}", STANDARD.encode("测试"));
        let Command::Setup {
            id,
            action: Action::Apply { xml, verify },
        } = cli(&args).unwrap()
        else {
            panic!()
        };
        assert!(!id.is_nil());
        assert_eq!(xml, "测试");
        assert_eq!(verify, !suffix.is_empty());
    }
}
#[test]
fn invalid_cli_is_rejected_before_service_or_deployment_entry() {
    for s in [
        "",
        "--unknown",
        "--service extra",
        "--apply",
        "--apply --verify",
        "--apply XX",
        "--apply /w==",
        "--apply YQ== --verify --verify",
        "--remove --wrong",
        "--remove --missing --damaged",
        "--remove --verify",
        "--remove --generation=/w==",
        "--remove --generation=!!",
        "--remove 00000000000000000000000000000000",
        "--remove 00000000-0000-0000-0000-000000000001",
    ] {
        assert_eq!(cli(s), None, "{s}");
    }
}
#[test]
fn exit_codes_preserve_positive_win32_errors() {
    let mut e = CoreError::new("test", "failure");
    assert_eq!(diagnostics::exit_code(&e), 1);
    for code in [0, 2, 5, 87, 1072, 1460] {
        e.win32_code = Some(code);
        assert_eq!(diagnostics::exit_code(&e), code.max(1) as i32);
    }
}
#[test]
fn service_rejects_wrong_generation_invalid_config_and_unknown_start_arguments() {
    let g = TX.simple().to_string();
    let args = [format!("generation={g}"), "verify-online".into()];
    let start = Startup::parse(&args).unwrap();
    assert_eq!(start.generation.as_deref(), Some(g.as_str()));
    assert!(start.verify);
    assert!(Startup::parse(&[args[0].clone(), args[0].clone()]).is_none());
    assert!(Startup::parse(&["generation=".into()]).is_none());
    assert!(Startup::parse(&["--verify".into()]).is_none());
    assert_eq!(Startup::parse(&[]), Some(Startup::default()));
    let xml = encode_settings(&settings(), EncodeMode::Deployed(TX)).unwrap();
    assert_eq!(runtime::load(xml.as_bytes(), Some(&g)).unwrap(), settings());
    assert!(runtime::load(xml.as_bytes(), Some("wrong")).is_err());
    for bad in [&[255u8][..], b"", b"<broken>"] {
        assert!(runtime::load(bad, None).is_err());
    }
}
#[test]
fn verify_requires_system_and_all_candidates_before_probing() {
    assert!(runtime::verify(false, Ok(()), || panic!()).is_err());
    assert!(runtime::verify(true, Err(CoreError::new("profile", "denied")), || panic!()).is_err());
}
#[test]
fn verify_probes_at_most_three_times_and_stops_on_first_success() {
    for first in 1..=4 {
        let mut count = 0;
        let result = runtime::verify(true, Ok(()), || {
            count += 1;
            Ok(Health {
                online: count == first,
                detail: "ok".into(),
            })
        });
        assert_eq!(count, first.min(3));
        assert_eq!(result.is_ok(), first <= 3);
    }
}

#[test]
fn ordinary_start_is_ready_before_admission_and_strict_failure_never_signals() {
    use std::cell::Cell;
    for verify in [false, true] {
        let ready = Cell::new(false);
        let review = Cell::new(false);
        let outcome = crate::worker::startup(
            verify,
            || {
                ready.set(true);
                Ok(())
            },
            || {
                assert_eq!(ready.get(), !verify);
                Err(CoreError::new("profile", "unavailable"))
            },
            |result| review.set(result.is_err()),
        );
        assert_eq!(outcome.is_ok(), !verify);
        assert_eq!(ready.get(), !verify);
        assert_eq!(review.get(), !verify);
    }
}

#[test]
fn stop_does_not_wait_for_a_blocked_diagnostic_or_start_an_expired_one() {
    use std::{
        sync::mpsc,
        time::{Duration, Instant},
    };
    let (release, blocked) = mpsc::channel();
    let (started, observed) = mpsc::channel();
    let end = Instant::now() + diagnostics::STOP_LOG_BUDGET;
    diagnostics::until(end, move || {
        started.send(()).unwrap();
        blocked.recv_timeout(Duration::from_secs(5)).unwrap();
    });
    observed.recv_timeout(Duration::from_secs(1)).unwrap();
    release.send(()).unwrap();
    let (tx, rx) = mpsc::channel();
    diagnostics::until(Instant::now(), move || tx.send(()).unwrap());
    assert!(rx.recv().is_err());
}

#[test]
fn stop_wait_is_bounded_even_when_a_native_call_never_returns() {
    use std::{cell::Cell, time::Duration};
    for finish_ms in [50, 150, 7900, 7901, 8050] {
        let clock = Cell::new(Duration::from_millis(50));
        let result = crate::dispatcher::wait_for_exit(
            || clock.get() >= Duration::from_millis(finish_ms),
            || clock.get(),
            |delay| clock.set(clock.get() + delay),
        );
        assert_eq!(result, finish_ms <= 7900);
        assert_eq!(clock.get(), Duration::from_millis(finish_ms.min(7900)));
        assert!(clock.get() + diagnostics::STOP_LOG_BUDGET <= Duration::from_secs(8));
    }
}
