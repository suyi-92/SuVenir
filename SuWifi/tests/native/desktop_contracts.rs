use super::*;
use serde_json::{from_value, json, to_value};
use suwifi_core::probe::address::{Addresses, Source};

const ID: &str = "00000000-0000-0000-0000-000000000001";

#[test]
fn preference_revisions_survive_out_of_order_arrival_and_shutdown() {
    let state = AppState::default();
    let prefs = |preset: &str, revision: u64| {
        from_value::<UiPreferences>(json!({"preset":preset,"mode":"dark","revision":revision}))
            .unwrap()
    };
    let mut saved = Vec::new();
    state.accept_ui(prefs("pure", 7)).unwrap();
    state
        .ui
        .flush(|req| {
            for (rev, preset) in [(9, "glass"), (8, "paper"), (9, "silk")] {
                state.accept_ui(prefs(preset, rev))?;
            }
            saved.push(req.preset);
            Ok(())
        })
        .unwrap();
    state.close();
    state
        .ui
        .flush(|req| {
            saved.push(req.preset);
            Ok(())
        })
        .unwrap();
    state.accept_ui(prefs("botanical", 6)).unwrap();
    state.ui.flush(|_| panic!("late write")).unwrap();
    assert_eq!(saved, ["pure", "glass"]);
}

#[test]
fn unversioned_preference_follows_explicit_revision_and_failed_save_is_retried() {
    let state = AppState::default();
    for req in [
        json!({"preset":"paper","mode":"light","revision":42}),
        json!({"preset":"silk","mode":"dark"}),
    ] {
        state.accept_ui(from_value(req).unwrap()).unwrap();
    }
    assert!(state.ui.flush(|_| Err(worker_error())).is_err());
    state.close();
    let mut saved = None;
    state
        .ui
        .flush(|req| {
            saved = Some(req.preset);
            Ok(())
        })
        .unwrap();
    assert_eq!(saved.as_deref(), Some("silk"));
}

#[test]
fn bounded_shutdown_flush_returns_promptly_under_blocked_writer_and_commits_highest_revision() {
    use std::sync::{mpsc::sync_channel, Arc};
    use std::time::{Duration, Instant};

    let state = Arc::new(AppState::default());
    let prefs = |preset: &str, revision: u64| {
        from_value::<UiPreferences>(json!({"preset":preset,"mode":"dark","revision":revision}))
            .unwrap()
    };
    assert!(state
        .ui
        .flush_shutdown(Duration::from_millis(25), |_| panic!(
            "clean state must not write"
        )));

    state.accept_ui(prefs("paper", 1)).unwrap();
    let (entered_tx, entered_rx) = sync_channel(1);
    let (release_tx, release_rx) = sync_channel(1);
    let saved = Arc::new(Mutex::new(Vec::<String>::new()));

    let first_state = Arc::clone(&state);
    let first_saved = Arc::clone(&saved);
    let stalled_writer = std::thread::spawn(move || {
        first_state
            .ui
            .flush(|req| {
                entered_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                first_saved.lock().unwrap().push(req.preset);
                Ok(())
            })
            .unwrap();
    });

    entered_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    state.accept_ui(prefs("glass", 3)).unwrap();
    state.accept_ui(prefs("silk", 2)).unwrap();

    let shutdown_saved = Arc::clone(&saved);
    let (done_tx, done_rx) = sync_channel(1);
    let started = Instant::now();
    let finished_in_time = state
        .ui
        .flush_shutdown(Duration::from_millis(25), move |req| {
            shutdown_saved.lock().unwrap().push(req.preset);
            let _ = done_tx.send(());
            Ok(())
        });
    assert!(!finished_in_time);
    assert!(started.elapsed() < Duration::from_millis(500));

    release_tx.send(()).unwrap();
    stalled_writer.join().unwrap();
    done_rx.recv_timeout(Duration::from_secs(2)).unwrap();
    for _ in 0..20 {
        if !state.ui.has_uncommitted() {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(!state.ui.has_uncommitted());
    assert_eq!(*saved.lock().unwrap(), vec!["paper", "glass"]);
}

#[test]
fn interactive_connection_and_tray_contracts_are_strict() {
    let ticket = json!({"job":"connect","adapterGuid":ID,"generation":1,"seq":1});
    let request = |name: &str| json!({"ticket":ticket,"profileName":name,"ssidHex":"41","authTag":"OPEN/NONE","allowOpen":true});
    let valid: ConnectRequest = from_value(request(&"📡".repeat(128))).unwrap();
    assert_eq!(valid.ticket.job, Job::Connect);
    assert!(valid.allow_open && valid.adapter().is_ok());
    for key in ["ssidHex", "authTag"] {
        let mut incomplete = request("Fixture");
        incomplete.as_object_mut().unwrap().remove(key);
        assert!(from_value::<ConnectRequest>(incomplete).is_err());
    }
    let changed = connection_error(ERROR_REVISION_MISMATCH);
    assert_eq!(changed.kind, "identityChanged");
    assert!(changed.message.contains("刷新后重新核对"));
    for name in ["", " ", "abc\0def", &"📡".repeat(129)] {
        assert!(from_value::<ConnectRequest>(request(name))
            .unwrap()
            .adapter()
            .is_err());
    }
    let mut extra = request("Fixture");
    extra["priority"] = json!(1);
    assert!(from_value::<ConnectRequest>(extra).is_err());
    let mut tray = json!({"serviceSummary":"运行中","linkSummary":"Fixture","closeAction":"tray"});
    assert!(from_value::<TrayState>(tray.clone()).is_ok());
    let mut protected_tray = tray.clone();
    protected_tray["protectClose"] = json!(true);
    assert!(from_value::<TrayState>(protected_tray).is_ok());
    tray["closeAction"] = json!("unknown");
    assert!(from_value::<TrayState>(tray.clone()).is_err());
    tray["closeAction"] = json!("exit");
    tray["extra"] = json!(1);
    assert!(from_value::<TrayState>(tray).is_err());
}

#[test]
fn connection_waits_for_requested_profile_or_returns_latest_snapshot() {
    let cancel = CancelToken::new();
    let id = Uuid::parse_str(ID).unwrap();
    let sample = |name: &str| {
        Ok(PassiveLink {
            state: PassiveLinkState::Connected,
            profile: Some(name.into()),
            ..Default::default()
        })
    };
    let mut readings = ["Old", "Fixture"].into_iter();
    let connected = observe_connection(
        id,
        "Fixture".into(),
        "",
        &cancel,
        || sample(readings.next().unwrap()),
        || true,
    )
    .unwrap();
    assert!(connected.connected);
    assert_eq!(
        to_value(connected).unwrap()["link"]["profileName"],
        "Fixture"
    );
    let pending = observe_connection(
        id,
        "Fixture".into(),
        "",
        &cancel,
        || sample("Old"),
        || false,
    )
    .unwrap();
    assert!(!pending.connected && pending.detail.contains("正在完成无线关联"));
    assert_eq!(pending.link.profile_name.as_deref(), Some("Old"));
    // Round-10 F-09: same profile name reporting a different known SSID hex must NOT report connected=true.
    let ssid_mismatch = observe_connection(
        id,
        "Fixture".into(),
        "41",
        &cancel,
        || {
            Ok(PassiveLink {
                state: PassiveLinkState::Connected,
                profile: Some("Fixture".into()),
                ssid: Some("B".into()),
                ssid_hex: Some("42".into()),
                ..Default::default()
            })
        },
        || false,
    )
    .unwrap();
    assert!(!ssid_mismatch.connected && ssid_mismatch.detail.contains("正在完成无线关联"));
    let ssid_match = observe_connection(
        id,
        "Fixture".into(),
        "41",
        &cancel,
        || {
            Ok(PassiveLink {
                state: PassiveLinkState::Connected,
                profile: Some("Fixture".into()),
                ssid: Some("A".into()),
                ssid_hex: Some("41".into()),
                ..Default::default()
            })
        },
        || false,
    )
    .unwrap();
    assert!(ssid_match.connected);
    // Round-17 F-02: missing observed SSID when expected SSID is known must keep waiting or return connected=false.
    let missing_ssid_timeout = observe_connection(
        id,
        "Fixture".into(),
        "41",
        &cancel,
        || {
            Ok(PassiveLink {
                state: PassiveLinkState::Connected,
                profile: Some("Fixture".into()),
                ssid: None,
                ssid_hex: None,
                ..Default::default()
            })
        },
        || false,
    )
    .unwrap();
    assert!(
        !missing_ssid_timeout.connected && missing_ssid_timeout.detail.contains("正在完成无线关联")
    );
    let mut delayed_ssid_samples = [None, Some("41".to_string())].into_iter();
    let delayed_ssid_confirmed = observe_connection(
        id,
        "Fixture".into(),
        "41",
        &cancel,
        || {
            let hex = delayed_ssid_samples.next().unwrap();
            Ok(PassiveLink {
                state: PassiveLinkState::Connected,
                profile: Some("Fixture".into()),
                ssid: hex.as_ref().map(|_| "A".into()),
                ssid_hex: hex,
                ..Default::default()
            })
        },
        || true,
    )
    .unwrap();
    assert!(delayed_ssid_confirmed.connected);
    let radio = observe_connection(
        id,
        "Fixture".into(),
        "",
        &cancel,
        || {
            Ok(PassiveLink {
                radio: Some(false),
                ..Default::default()
            })
        },
        || false,
    );
    let radio = radio.err().unwrap();
    assert_eq!(radio.kind, "radioOff");
    assert_eq!(radio.win32_code, Some(ERROR_NDIS_DOT11_POWER_STATE_INVALID));
    assert!(radio.message.contains("射频已关闭"));
    let stopped = observe_connection(
        id,
        "Fixture".into(),
        "",
        &cancel,
        || sample("Old"),
        || {
            cancel.cancel();
            true
        },
    );
    assert_eq!(stopped.err().unwrap().kind, "cancelled");
}

#[test]
fn scan_releases_the_cache_while_another_adapter_is_in_flight() {
    let cache = Mutex::new(ScanCache::default());
    let cancel = CancelToken::new();
    let scan = || {
        Ok(ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::new(),
            nearby: Vec::new(),
        })
    };
    cached_scan(&cache, Uuid::from_u128(1), true, &cancel, || {
        assert!(cache.try_lock().is_ok());
        std::thread::scope(|scope| {
            let other =
                scope.spawn(|| cached_scan(&cache, Uuid::from_u128(2), true, &cancel, scan));
            assert_eq!(other.join().unwrap().unwrap().state, ScanState::Fresh);
        });
        scan()
    })
    .unwrap();
}

#[test]
fn cancelled_scan_still_throttles_and_does_not_publish_its_result() {
    let cache = Mutex::new(ScanCache::default());
    let cancel = CancelToken::new();
    let id = Uuid::from_u128(1);
    let result = cached_scan(&cache, id, true, &cancel, || {
        cancel.cancel();
        Ok(ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("late".into(), 99)]),
            nearby: Vec::new(),
        })
    });
    assert_eq!(result.unwrap_err().kind, "cancelled");
    let hit = cached_scan(&cache, id, true, &CancelToken::new(), || {
        panic!("resubmitted")
    })
    .unwrap();
    assert_eq!(hit.state, ScanState::Cooldown);
    assert!(hit.quality.is_empty());
    assert_eq!(ScanSnapshot::new(ID.into(), hit).notice, "");
}

#[test]
fn reload_clears_cached_scan_payloads_and_blocks_stale_publications_while_keeping_throttle() {
    let state = AppState::default();
    let id = Uuid::from_u128(7);
    let fresh = cached_scan(&state.scans, id, true, &CancelToken::new(), || {
        Ok(ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("Studio-Lab".into(), 74)]),
            nearby: Vec::new(),
        })
    })
    .unwrap();
    assert_eq!(fresh.state, ScanState::Fresh);
    assert_eq!(fresh.quality.get("Studio-Lab"), Some(&74));

    let pre_reload_gen = state.scans.lock().unwrap().generation();
    let stale_stamp = Instant::now();
    state.reload();

    // Post-reload scan within 10s throttle window must NOT return stale cached quality (74%) for a potentially replaced profile:
    let post_reload = cached_scan(&state.scans, id, true, &CancelToken::new(), || {
        panic!("reload must retain native 10s scan throttle");
    })
    .unwrap();
    assert_eq!(post_reload.state, ScanState::Cooldown);
    assert!(post_reload.quality.is_empty());

    // Pre-reload generation cannot publish into post-reload cache:
    state.scans.lock().unwrap().store_for_generation(
        pre_reload_gen,
        id,
        stale_stamp,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("Studio-Lab".into(), 99)]),
            nearby: Vec::new(),
        },
    );
    let still_cooldown = cached_scan(&state.scans, id, true, &CancelToken::new(), || {
        panic!("throttle still active");
    })
    .unwrap();
    assert_eq!(still_cooldown.state, ScanState::Cooldown);
    assert!(still_cooldown.quality.is_empty());
}

#[test]
fn scan_and_probe_require_nested_ticket_and_camel_case_policy() {
    let mut ticket = json!({"adapterGuid":ID,"generation":1,"seq":3,"job":"scan"});
    let scan: ScanRequest = from_value(json!({"ticket":ticket,"fresh":true})).unwrap();
    assert!(scan.fresh);
    ticket["job"] = json!("probe");
    let policy = json!({"preset":"Custom","family":"IPv6Only","targets":[{
        "protocol":"Https","host":"2001:db8::1","port":443,"path":"/","sniHost":"fixture.test",
        "explicitScope":"Internet","expectedStatus":204
    }]});
    let probe: ProbeRequest = from_value(json!({"ticket":ticket,"policy":policy})).unwrap();
    assert_eq!(probe.policy.family, AddressFamilyPolicy::IPv6Only);
    assert_eq!(probe.policy.targets[0].expected_status, 204);
    assert!(
        from_value::<ProbeRequest>(json!({"ticket":ticket,"policy":policy,"adapter":"other"}))
            .is_err()
    );
    assert!(from_value::<ScanRequest>(ticket).is_err());
}
#[test]
fn adapter_names_and_uncertain_link_states_keep_their_meaning() {
    let adapter = AdapterInfo::from(Adapter {
        id: Uuid::from_u128(1),
        name: "WLAN".into(),
        description: "Intel(R) Wi-Fi 6E AX210 160MHz".into(),
        connected: true,
    });
    assert_eq!(
        to_value(adapter).unwrap(),
        json!({"adapterGuid":ID, "name":"WLAN",
        "description":"Intel(R) Wi-Fi 6E AX210 160MHz", "connected":true, "offline":false})
    );
    for (state, label) in [
        (PassiveLinkState::Transitioning, "transitioning"),
        (PassiveLinkState::Unknown, "unknown"),
        (PassiveLinkState::Disconnected, "disconnected"),
    ] {
        let link = LinkSnapshot::new(
            ID.into(),
            PassiveLink {
                state,
                ..Default::default()
            },
        );
        assert_eq!(link.state, label);
        assert!(!link.connected);
    }
}

#[test]
fn scan_state_notices_and_link_snapshot_match_dto() {
    for (state, name) in [
        (ScanState::Fresh, "fresh"),
        (ScanState::Cached, "cached"),
        (ScanState::Cooldown, "cooldown"),
        (ScanState::UnconfirmedCache, "unconfirmedCache"),
        (ScanState::Denied, "denied"),
        (ScanState::Failed, "failed"),
    ] {
        let result = ScanSnapshot::new(
            ID.into(),
            ScanResult {
                quality: HashMap::new(),
                nearby: Vec::new(),
                state,
            },
        );
        assert_eq!(to_value(result).unwrap()["state"], name);
    }
    let link = LinkSnapshot::new(
        ID.into(),
        PassiveLink {
            state: PassiveLinkState::Connected,
            profile: Some("profile".into()),
            ssid: Some("test".into()),
            ssid_hex: Some("74657374".into()),
            quality: Some(87),
            radio: Some(true),
            addresses: Addresses {
                sources: vec![Source {
                    index: 2,
                    address: "192.0.2.10:0".parse().unwrap(),
                }],
                gateways: vec!["[fe80::1%2]:0".parse().unwrap()],
                ..Default::default()
            },
        },
    );
    assert_eq!(
        to_value(link).unwrap(),
        json!({"adapterGuid":ID,"state":"connected","connected":true,"profileName":"profile","ssid":"test","ssidHex":"74657374",
        "quality":87,"addresses":["192.0.2.10"],"gateways":["fe80::1%2"],"radio":"on"})
    );
    let empty = to_value(LinkSnapshot::new(ID.into(), PassiveLink::default())).unwrap();
    assert_eq!(empty["radio"], "unknown");
    assert_eq!(empty["profileName"], json!(null));
    assert!(empty.get("ssidHex").is_none());
}
#[test]
fn successful_probe_returns_the_actual_winner_and_failure_omits_optional_fields() {
    let settings = Settings::default();
    let winner = Winner {
        host: "2001:db8::2".into(),
        port: 444,
        ipv4: false,
        protocol: ProbeProtocol::Https,
    };
    let output = ProbeResult::new(
        &settings,
        Health {
            online: true,
            detail: "公网 · 2001:db8::2 · Https · IPv6".into(),
        },
        Some(winner),
    );
    assert_eq!(
        to_value(output).unwrap(),
        json!({"online":true,"scope":"Internet","detail":"目标响应符合预期","endpoint":"[2001:db8::2]:444","family":"IPv6","protocol":"Https"})
    );
    assert_eq!(
        to_value(ProbeResult::new(&settings, Health::default(), None)).unwrap(),
        json!({"online":false,"scope":"Internet","detail":""})
    );
}
