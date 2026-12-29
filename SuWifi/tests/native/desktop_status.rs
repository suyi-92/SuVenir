use super::*;
use serde_json::{from_value, json, to_value};

fn service() -> ServiceInfo {
    ServiceInfo {
        image: String::new(),
        account: String::new(),
        start_type: 2,
        running: true,
        own_process: true,
    }
}
const REPORT: &str = "2025-01-02 03:04:05  联网正常  ok\n服务账户配置检查通过";
#[test]
fn reachable_without_readable_settings_keeps_scope_unknown() {
    let body = "2025-01-02 03:04:05  联网正常  局域网 · intranet · Https · IPv4";
    let current = snapshot(Some(&service()), None, body, 0, true, "");
    assert_eq!(current.target, "reachable");
    assert!(current.target_scope.is_none());
    assert!(current.detail.starts_with("局域网"));
}

#[test]
fn status_contract_uses_only_deployed_settings_and_strict_staleness() {
    let scm = service();
    let saved = Settings {
        round_delay: 300,
        ..Default::default()
    };
    let current = to_value(snapshot(Some(&scm), Some(&saved), REPORT, 360000, true, "")).unwrap();
    assert_eq!(
        current,
        json!({
            "installed":true,"automatic":true,"running":true,"stateText":"联网正常","detail":"ok","validation":"passed",
            "target":"reachable","targetScope":"Internet","reportedAt":"2025-01-02 03:04:05","ageSeconds":360,
            "stale":false,"staleAfterSeconds":360,"hasLog":true
        })
    );
    for (deployed, limit) in [(Some(&saved), 360000), (None, 180000)] {
        let old = snapshot(Some(&scm), deployed, REPORT, limit + 1, true, "");
        assert!(old.stale && old.target_scope.is_none());
        assert_eq!(old.target, "unknown");
        assert!(!snapshot(Some(&scm), deployed, REPORT, limit, true, "").stale);
    }
    let missing = to_value(snapshot(None, None, "", 0, false, "")).unwrap();
    assert_eq!(missing["validation"], "unknown");
    assert!(missing.get("ageSeconds").is_none() && missing.get("reportedAt").is_none());
}
#[test]
fn status_recovers_legacy_validation_and_clears_stopped_target() {
    let mut scm = service();
    let events = "2025-01-01 00:00:00  服务启动  ok\n2025-01-01 00:00:01  启动检查  warning";
    for (name, target) in [
        ("第 23 轮", "recovering"),
        ("等待重试", "recovering"),
        ("未通过检测", "unreachable"),
        ("启动缓冲", "unknown"),
    ] {
        let text = format!("2025-01-01 00:00:02  {name}  detail");
        let result = snapshot(Some(&scm), None, &text, 1200, true, events);
        assert_eq!(result.target, target);
        assert_eq!(result.validation, "review");
    }
    scm.running = false;
    let result = snapshot(Some(&scm), None, REPORT, 900000, true, "");
    assert_eq!(result.target, "unknown");
    assert_eq!(result.validation, "unknown");
    assert!(!result.stale);
}
#[test]
fn diagnostic_sources_are_closed_and_transactions_are_not_paths() {
    for name in ["status", "events", "previousEvents", "setup"] {
        let req: DiagnosticsRequest = from_value(json!({"source":name})).unwrap();
        assert_eq!(
            to_value(req.result("ok".into())).unwrap(),
            json!({"source":name,"text":"ok","truncated":false})
        );
    }
    for input in [
        json!({"source":"../events.log"}),
        json!({"source":"events","path":"other"}),
        json!({"source":"Setup"}),
    ] {
        assert!(from_value::<DiagnosticsRequest>(input).is_err());
    }
    assert!(transaction("../anything").is_err());
    assert!(transaction(&Uuid::nil().simple().to_string()).is_err());
    let id = Uuid::from_u128(1).simple().to_string();
    assert!(transaction(&id).is_ok());
    let req: DiagnosticsRequest = from_value(json!({"source":"setup","transactionId":id})).unwrap();
    let value = req.result(format!("{}\nlast", "字".repeat(100000)));
    assert!(value.truncated);
    assert_eq!(value.text, "last");
    assert_eq!(value.transaction_id, Some(id));
}
