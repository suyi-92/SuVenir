use super::*;
use serde_json::{from_value, json, to_value};
use suwifi_core::probe::address::{Addresses, Source};

const ID: &str = "00000000-0000-0000-0000-000000000001";

#[test]
fn scan_releases_the_cache_while_another_adapter_is_in_flight() {
    let cache = Mutex::new(ScanCache::default());
    let cancel = CancelToken::new();
    let scan = || {
        Ok(ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::new(),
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
        })
    });
    assert_eq!(result.unwrap_err().kind, "cancelled");
    let hit = cached_scan(&cache, id, true, &CancelToken::new(), || {
        panic!("resubmitted")
    })
    .unwrap();
    assert_eq!(hit.state, ScanState::Failed);
    assert!(hit.quality.is_empty());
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
fn scan_state_notices_and_link_snapshot_match_dto() {
    for (state, name) in [
        (ScanState::Fresh, "fresh"),
        (ScanState::Cached, "cached"),
        (ScanState::UnconfirmedCache, "unconfirmedCache"),
        (ScanState::Denied, "denied"),
        (ScanState::Failed, "failed"),
    ] {
        let result = ScanSnapshot::new(
            ID.into(),
            ScanResult {
                quality: HashMap::new(),
                state,
            },
        );
        assert_eq!(to_value(result).unwrap()["state"], name);
    }
    let link = LinkSnapshot::new(
        ID.into(),
        PassiveLink {
            profile: Some("profile".into()),
            ssid: Some("test".into()),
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
        json!({"adapterGuid":ID,"connected":true,"profileName":"profile","ssid":"test",
        "quality":87,"addresses":["192.0.2.10"],"gateways":["fe80::1%2"],"radio":"on"})
    );
    let empty = to_value(LinkSnapshot::new(ID.into(), PassiveLink::default())).unwrap();
    assert_eq!(empty["radio"], "unknown");
    assert_eq!(empty["profileName"], json!(null));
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
            detail: "ok".into(),
        },
        Some(winner),
    );
    assert_eq!(
        to_value(output).unwrap(),
        json!({"online":true,"scope":"Internet","detail":"ok","endpoint":"[2001:db8::2]:444","family":"IPv6","protocol":"Https"})
    );
    assert_eq!(
        to_value(ProbeResult::new(&settings, Health::default(), None)).unwrap(),
        json!({"online":false,"scope":"Internet","detail":""})
    );
}
