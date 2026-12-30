use super::*;
use serde_json::{from_value, json, to_value};
use suwifi_core::settings::Candidate;

fn req() -> ApplyRequest {
    ApplyRequest {
        settings: Settings {
            adapter: Uuid::from_u128(1).to_string(),
            profiles: vec![Candidate {
                name: "fixture".into(),
                ..Default::default()
            }],
            ..Default::default()
        },
        baseline: ConfigBaseline::Missing,
    }
}
fn profile() -> Profile {
    Profile::from_metadata("fixture",0,0x20021,0,"<WLANProfile><SSID><hex>4142</hex></SSID><authEncryption><authentication>OWE</authentication><encryption>AES</encryption></authEncryption></WLANProfile>")
}
#[test]
fn requests_reject_paths_encoded_cli_and_unexpected_fields() {
    let request = req();
    let mut input = json!({"settings":request.settings,"baseline":{"kind":"missing"}});
    assert!(from_value::<ApplyRequest>(input.clone()).is_ok());
    input["path"] = json!("other.exe");
    assert!(from_value::<ApplyRequest>(input).is_err());
    let input = json!({"baseline":{"kind":"valid","generation":""}});
    assert!(from_value::<RemoveRequest>(input).is_ok());
    assert!(
        from_value::<RemoveRequest>(json!({"baseline":{"kind":"missing"},"args":"--remove"}))
            .is_err()
    );
}
#[test]
fn preflight_captures_fingerprints_and_measures_final_command() {
    let current = ConfigSnapshot::from_read(Ok(None));
    let mut input = req();
    let valid = preflight(&mut input, &current, "service.exe", |id| {
        assert_eq!(id.as_u128(), 1);
        Ok(vec![profile()])
    })
    .unwrap();
    let length = check_capacity("service.exe", &valid.settings, &input.baseline).unwrap();
    let result = to_value(valid).unwrap();
    assert_eq!(result["commandLength"], length);
    assert_eq!(result["settings"]["profiles"][0]["ssidHex"], "4142");
    input.settings.profiles[0].ssid_hex = Some("4344".into());
    assert_eq!(
        preflight(&mut input, &current, "service.exe", |_| Ok(vec![profile()]))
            .err()
            .unwrap()
            .kind,
        "identityChanged"
    );
}
#[test]
fn invalid_settings_conflict_and_unreadable_previous_selection_block_deployment() {
    let mut input = req();
    let mut current = ConfigSnapshot::from_read(Ok(None));
    input.settings.interval = 1;
    assert_eq!(
        preflight(&mut input, &current, "x", |_| panic!())
            .err()
            .unwrap()
            .field,
        Some("interval")
    );
    input.settings.interval = 8;
    current.baseline = ConfigBaseline::Corrupt;
    assert_eq!(
        preflight(&mut input, &current, "x", |_| panic!())
            .err()
            .unwrap()
            .kind,
        "conflict"
    );
    let mut saved = input.settings.clone();
    saved.profiles[0].name = "earlier".into();
    current.baseline = ConfigBaseline::Valid {
        generation: "old".into(),
    };
    input.baseline = current.baseline.clone();
    current.settings = Some(saved);
    let unavailable = Profile::from_metadata("earlier", 0, 0, 170, "");
    let err = preflight(&mut input, &current, "x", |_| {
        Ok(vec![profile(), unavailable])
    })
    .err()
    .unwrap();
    assert_eq!(err.kind, "profileUnreadable");
}
#[test]
fn elevation_uses_a_fresh_sta_even_when_the_caller_is_mta() {
    std::thread::spawn(|| unsafe {
        assert!(CoInitializeEx(null(), COINIT_MULTITHREADED as u32) >= 0);
        let caller = std::thread::current().id();
        let result = in_sta(move || {
            assert_ne!(std::thread::current().id(), caller);
            let hr = CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32);
            if hr >= 0 {
                CoUninitialize();
            }
            Ok(hr)
        });
        CoUninitialize();
        assert_eq!(result, Ok(1)); // S_FALSE means the STA was already initialized.
    })
    .join()
    .unwrap();
}

#[test]
fn elevated_failures_recheck_disk_without_losing_transaction_diagnostics() {
    let id = Uuid::from_u128(13);
    let expected = ConfigBaseline::Valid {
        generation: "old".into(),
    };
    for (baseline, kind) in [
        (expected.clone(), "setup"),
        (
            ConfigBaseline::Valid {
                generation: "new".into(),
            },
            "conflict",
        ),
        (
            ConfigBaseline::Unreadable {
                reason: "locked".into(),
            },
            "unreadable",
        ),
    ] {
        let e = exit_failure(id, 5, Some("detail".into()), &expected, || {
            Ok(ConfigSnapshot {
                baseline,
                settings: None,
            })
        });
        assert_eq!(e.kind, kind);
        assert_eq!(e.transaction_id, Some(id.simple().to_string()));
        assert_eq!(e.win32_code, Some(5));
        assert!(e.message.contains("detail"));
    }
    assert_eq!(
        exit_failure(id, 1223, None, &expected, || panic!()).kind,
        "cancelled"
    );
}

#[test]
fn uac_cancellation_and_setup_error_keep_the_same_transaction() {
    let id = Uuid::from_u128(12);
    let cancelled = to_value(failure(id, 1223, None)).unwrap();
    assert_eq!(cancelled["kind"], "cancelled");
    assert_eq!(cancelled["win32Code"], 1223);
    assert_eq!(cancelled["transactionId"], id.simple().to_string());
    let error = failure(id, 1072, Some("same transaction".into()));
    assert_eq!(error.kind, "setup");
    assert!(error.message.contains("same transaction"));
    let line = format!("{} 2026-12-29T10:00:00Z  failed\nrollback", id.simple());
    let error = failure(id, 1072, Some(line));
    assert!(!error.message.contains(&id.simple().to_string()));
    assert!(error
        .message
        .ends_with("2026-12-29T10:00:00Z  failed\nrollback"));
    assert_eq!(error.transaction_id, Some(id.simple().to_string()));
    let result = to_value(DeploymentResult {
        transaction_id: id.simple().to_string(),
        baseline: ConfigBaseline::Corrupt,
        warnings: vec![],
    })
    .unwrap();
    assert_eq!(result["baseline"]["kind"], "corrupt");
    assert_eq!(result["warnings"], json!([]));
}
