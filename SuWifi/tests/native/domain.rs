use crate::{
    identity::Profile,
    policy::*,
    settings::*,
    storage::{baseline::*, capacity::*, logs::*, status::*, xml::*},
};
use chrono::{DateTime, NaiveDateTime};
use serde::Deserialize;
use serde_json::{json, to_value};
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};
use uuid::Uuid;

#[derive(Deserialize)]
struct Vectors {
    defaults: Settings,
    settings: Settings,
    timing: HashMap<String, [u32; 2]>,
    submission: String,
    bytes: usize,
    executable: String,
    length: usize,
    domains: Vec<(String, Option<String>)>,
    addresses: Vec<(IpAddr, bool, bool)>,
    http: Vec<(String, u32, u32, bool)>,
    metadata: Vec<(u32, String)>,
    enterprise: Vec<(String, String, String, bool)>,
    slots: Vec<(usize, usize, usize)>,
    stale: Vec<(u32, u64, bool)>,
    age: Vec<(bool, String, u64, u64, u64, u64)>,
}

fn vectors() -> Vectors {
    serde_json::from_str(include_str!("../fixtures/domain-vectors.json")).unwrap()
}

const ADAPTER: &str = "00000000-0000-0000-0000-000000000001";
const NAME: &str = "Fixture";

fn settings(count: usize) -> Settings {
    Settings {
        adapter: ADAPTER.into(),
        profiles: (0..count)
            .map(|i| Candidate {
                name: format!("{NAME}-{i}"),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    }
}

fn metadata(auth: &str, cipher: &str, extra: &str) -> String {
    format!("<WLANProfile><SSID><hex> 4142 </hex><name>Fixture</name></SSID><authEncryption><authentication>{auth}</authentication><encryption>{cipher}</encryption></authEncryption>{extra}</WLANProfile>")
}

fn read(xml: &str) -> Profile {
    Profile::from_metadata("Fixture-0", 0, 0x20021, 0, xml)
}

#[test]
fn n01_to_n03_defaults_and_adapter_isolation() {
    let v = vectors();
    assert_eq!(Settings::default(), v.defaults);
    assert!(settings(0).validate().is_err());
    let mut copy = v
        .settings
        .for_adapter("00000000-0000-0000-0000-000000000002");
    assert!(copy.profiles.is_empty());
    assert_eq!(copy.targets, v.settings.targets);
    copy.targets[0].port = 1;
    assert_eq!(v.settings.targets[0].port, 443);
    copy.targets[0].port = 443;
    copy.adapter = v.settings.adapter.clone();
    copy.profiles = v.settings.profiles.clone();
    assert_eq!(copy, v.settings);
    assert!(!authorized(
        &settings(0),
        &read(&metadata("OWE", "AES", ""))
    ));
}

#[test]
fn timing_boundaries_and_camel_case_errors() {
    for (field, [low, high]) in vectors().timing {
        for n in [low - 1, low, high, high + 1] {
            let mut value = to_value(settings(1)).unwrap();
            value[&field] = json!(n);
            let s: Settings = serde_json::from_value(value).unwrap();
            assert_eq!(s.validate().is_ok(), (low..=high).contains(&n));
            if let Err(e) = s.validate() {
                assert_eq!(e.field, Some(field.as_str()));
            }
        }
    }
    let mut s = vectors().settings;
    s.targets[1].port = 0;
    let mut error = s.validate().unwrap_err();
    error.win32_code = Some(5);
    error.transaction_id = Some("fixture".into());
    let dto = to_value(error).unwrap();
    assert_eq!(dto["targetIndex"], 1);
    assert_eq!(dto["field"], "port");
    assert_eq!(dto["win32Code"], 5);
    assert_eq!(dto["transactionId"], "fixture");
}

#[test]
fn n04_n05_reserved_slots_and_profile_limit() {
    for (checked, missing, left) in vectors().slots {
        assert_eq!(remaining_slots(checked, missing), left);
    }
    assert!(settings(128).validate().is_ok());
    assert_eq!(settings(129).validate().unwrap_err().kind, "profileLimit");
    assert_eq!(
        validate_profiles(&settings(129), &[], true)
            .unwrap_err()
            .kind,
        "profileLimit"
    );
}

#[test]
fn names_and_fingerprints_use_utf16_and_ordinal_equality() {
    let mut s = settings(1);
    s.profiles[0].name = "😀".repeat(127) + "a";
    s.profiles[0].auth_tag = Some("x".repeat(96));
    s.profiles[0].ssid_hex = Some("af".repeat(32));
    s.validate().unwrap();
    s.profiles.push(s.profiles[0].clone());
    assert!(s.validate().is_err());
    s.profiles[1].name.make_ascii_uppercase();
    s.validate().unwrap();
    s.profiles[1].name.push('b');
    assert!(s.validate().is_err());
    for name in ["", "a\tb"] {
        s.profiles[1].name = name.into();
        assert!(s.validate().is_err());
    }
    s.profiles.pop();
    for hex in ["abc".into(), "ZZ".into(), "00".repeat(33)] {
        s.profiles[0].ssid_hex = Some(hex);
        assert!(s.validate().is_err());
    }
    s.profiles[0].ssid_hex = None;
    for tag in ["a\nb".into(), "a".repeat(97)] {
        s.profiles[0].auth_tag = Some(tag);
        assert!(s.validate().is_err());
    }
    assert!(Settings {
        adapter: Uuid::nil().to_string(),
        ..settings(1)
    }
    .validate()
    .is_err());
}

#[test]
fn n06_to_n08_classify_read_errors_and_access() {
    let xml = metadata("OWE", "AES", "");
    for (code, expected) in vectors().metadata {
        let p = Profile::from_metadata("Fixture-0", 0, 0x20021, code, &xml);
        assert_eq!(to_value(p.availability).unwrap(), expected);
        assert_eq!(allowed(&p), code == 0);
        assert_eq!(saved(&p), !matches!(code, 2 | 1168));
        if expected == "unreadable" {
            let error = validate_profiles(&settings(1), &[p], true).unwrap_err();
            assert_eq!(error.kind, "profileUnreadable");
            assert_eq!(error.win32_code, Some(code));
        }
    }
    assert!(!allowed(&Profile::from_metadata(NAME, 2, 0x20021, 0, &xml)));
    assert!(!allowed(&Profile::from_metadata(NAME, 0, 0x20020, 0, &xml)));
    for bad in [
        "<broken>",
        "<!DOCTYPE WLANProfile><WLANProfile/>",
        "<WLANProfile/>",
    ] {
        assert_eq!(read(bad).metadata_error, 13);
    }
}

#[test]
fn personal_auth_metadata_skips_shared_key_and_uses_ssid_bytes() {
    for auth in ["WPAPSK", "WPA2PSK", "WPA3SAE"] {
        assert!(!allowed(&read(&metadata(auth, "AES", "<sharedKey/>"))));
        let xml = metadata(
            auth,
            "AES",
            "<sharedKey><authentication>ignored</authentication></sharedKey>",
        );
        let p = read(&xml);
        assert!(allowed(&p));
        assert_eq!(p.auth, auth);
        assert!(!to_value(&p).unwrap().to_string().contains("ignored"));
    }
    let xml = "<root><SSID><name>测</name></SSID><authEncryption><authentication>wpa3sae</authentication><encryption>aes</encryption><transitionMode>1</transitionMode></authEncryption><sharedKey><keyType/></sharedKey></root>";
    let p = read(xml);
    assert_eq!(p.ssid_hex, "E6B58B");
    assert_eq!(p.auth_tag, "WPA3SAE/AES/TRANSITION");
    assert!(!allowed(&read(&metadata(
        "UNKNOWN",
        "AES",
        "<sharedKey></sharedKey>"
    ))));
}

#[test]
fn n09_identity_change_stops_even_capture() {
    let p = read(&metadata("OWE", "AES", ""));
    let s = settings(1);
    assert!(authorized(&s, &p));
    let profiles = std::slice::from_ref(&p);
    assert_eq!(validate_profiles(&s, profiles, false).unwrap(), s);
    let mut captured = validate_profiles(&s, profiles, true).unwrap();
    assert_eq!(captured.profiles[0].ssid_hex.as_deref(), Some("4142"));
    captured.profiles[0].auth_tag = Some(" owe/aes ".into());
    assert!(authorized(&captured, &p));
    for (hex, tag) in [("4142", "WPA2/AES"), ("FF", "OWE/AES")] {
        captured.profiles[0].ssid_hex = Some(hex.into());
        captured.profiles[0].auth_tag = Some(tag.into());
        assert!(identity_changed(&captured, &p));
        assert!(!authorized(&captured, &p));
        assert_eq!(
            validate_profiles(&captured, profiles, true)
                .unwrap_err()
                .kind,
            "identityChanged"
        );
    }
    assert!(validate_profiles(&s, &[], false).is_err());
}

#[test]
fn n10_open_risk_independent_of_identity() {
    let p = read(&metadata("OPEN", "NONE", ""));
    let mut s = settings(1);
    assert!(allowed(&p));
    assert!(!authorized(&s, &p));
    s.profiles[0].auth_tag = Some("OPEN/NONE".into());
    assert!(!authorized(&s, &p));
    assert_eq!(
        validate_profiles(&s, std::slice::from_ref(&p), true)
            .unwrap_err()
            .kind,
        "openRisk"
    );
    s.profiles[0].allow_open = true;
    assert!(authorized(&s, &p));
    let captured = validate_profiles(&s, &[p], true).unwrap();
    assert_eq!(captured.profiles[0].auth_tag.as_deref(), Some("OPEN/NONE"));
    assert!(!allowed(&read(&metadata("OPEN", "WEP", ""))));
}

#[test]
fn n11_n12_eap_type_must_belong_to_authentication_method() {
    for (mode, method, tag, eligible) in vectors().enterprise {
        for auth in ["WPA", "WPA2", "WPA3", "WPA3ENT", "WPA3ENT192"] {
            let one_x = format!("<OneX><authMode>{mode}</authMode>{method}</OneX>");
            let p = read(&metadata(auth, "AES", &one_x));
            assert_eq!(allowed(&p), eligible, "{one_x}");
            assert_eq!(p.auth_tag, format!("{auth}/AES/{tag}"));
        }
    }
}

#[test]
fn idna_std3_and_usable_addresses() {
    let v = vectors();
    for (host, expected) in v.domains {
        assert_eq!(domain_name(&host), expected, "{host}");
    }
    assert_eq!(domain_name(&("x".repeat(64) + ".test")), None);
    let mut t = ProbeTarget::tls("a.test");
    for (ip, direct, resolved) in v.addresses {
        assert_eq!(usable(ip, false), direct);
        assert_eq!(usable(ip, true), resolved);
        t.host = ip.to_string();
        t.sni_host = None;
        assert!(t.validate(ProbePreset::Custom).is_err());
        t.sni_host = Some("a.test".into());
        assert_eq!(t.validate(ProbePreset::Custom).is_ok(), direct);
        t.sni_host = Some("192.0.2.1".into());
        assert!(t.validate(ProbePreset::Custom).is_err());
    }
}

#[test]
fn private_ranges_tcp_and_protocol_change() {
    let mut t = ProbeTarget::tls("a.test");
    for ip in [
        Ipv4Addr::new(10, 0, 0, 0).into(),
        Ipv4Addr::new(172, 16, 0, 0).into(),
        Ipv4Addr::new(172, 31, 0, 0).into(),
        Ipv4Addr::new(192, 168, 0, 0).into(),
        IpAddr::V6(Ipv6Addr::from(0xfc00_u128 << 112)),
        IpAddr::V6(Ipv6Addr::from(0xfd00_u128 << 112)),
    ] {
        assert!(private_ip(ip));
        t = ProbeTarget::tls(&ip.to_string());
        t.sni_host = Some("a.test".into());
        assert_eq!(t.scope(), ProbeScope::Lan);
        t.explicit_scope = Some(ProbeScope::Internet);
        assert_eq!(t.scope(), ProbeScope::Internet);
        t.change_protocol(ProbeProtocol::Https);
        t.expected_status = 204;
        t.change_protocol(ProbeProtocol::Tcp);
        assert_eq!(t.scope(), ProbeScope::Lan);
        assert_eq!(
            (t.expected_status, t.path.as_ref(), t.sni_host.as_ref()),
            (0, None, None)
        );
        t.validate(ProbePreset::Custom).unwrap();
        assert!(t.validate(ProbePreset::China).is_err());
        assert!(t.usable_destination(ip, true));
    }
    t.host = "192.0.2.1".into();
    assert!(t.validate(ProbePreset::Custom).is_err());
    assert!(!t.usable_destination(t.host.parse().unwrap(), true));
    t.host = "local.test".into();
    t.explicit_scope = Some(ProbeScope::Internet);
    assert!(t.validate(ProbePreset::Custom).is_err());
}

#[test]
fn china_global_sites() {
    let mut s = Settings::default();
    let hosts = |s: &Settings| {
        s.active_targets()
            .into_iter()
            .map(|t| t.host)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        hosts(&s),
        ["www.baidu.com", "www.microsoft.com", "www.qq.com"]
    );
    s.preset = ProbePreset::Global;
    assert_eq!(
        hosts(&s),
        [
            "www.microsoft.com",
            "www.cloudflare.com",
            "www.apple.com",
            "1.1.1.1"
        ]
    );
    assert_eq!(
        s.active_targets()[3].sni_host.as_deref(),
        Some("cloudflare-dns.com")
    );
    for t in s.active_targets() {
        assert_eq!(t.protocol, ProbeProtocol::Tls);
        assert_eq!(t.port, 443);
        t.validate(s.preset).unwrap();
    }
}

#[test]
fn n13_n14_effective_scope_and_address_family() {
    let mut s = vectors().settings;
    assert!(s.has_internet());
    assert_eq!(s.active_targets(), s.targets[..2]);
    s.family = AddressFamilyPolicy::IPv6Only;
    s.validate_probe().unwrap();
    s.targets.remove(0);
    assert_eq!(s.validate_probe().unwrap_err().field, Some("family"));
    s.targets.remove(0);
    assert!(!s.has_internet());
    assert_eq!(s.active_targets(), s.targets);
    s.validate_probe().unwrap();
    s.targets.clear();
    assert!(s.validate_probe().is_err());
    s.targets = vec![ProbeTarget::tls("a.test"); 8];
    s.validate_probe().unwrap();
    s.targets.push(ProbeTarget::tls("a.test"));
    assert!(s.validate_probe().is_err());
}

#[test]
fn n15_to_n17_http_status_rules() {
    let mut t = ProbeTarget::tls("a.test");
    t.change_protocol(ProbeProtocol::Https);
    for (path, expected, status, ok) in vectors().http {
        t.path = Some(path);
        t.expected_status = expected;
        assert_eq!(t.accepts(status), ok);
    }
    for code in [199, 200, 399, 400] {
        t.expected_status = code;
        assert_eq!(
            t.validate(ProbePreset::Custom).is_ok(),
            (200..=399).contains(&code)
        );
    }
}

#[test]
fn ports_paths_and_unedited_legacy_path() {
    let mut s = vectors().settings;
    for port in [0, 1, 65535, 65536] {
        s.targets[0].port = port;
        assert_eq!(s.validate().is_ok(), (1..=65535).contains(&port));
    }
    s.targets[0].port = 443;
    for path in ["", "x", "/x y", "/未编码", "/\n"] {
        s.targets[0].path = Some(path.into());
        assert_eq!(s.validate().unwrap_err().field, Some("path"));
    }
    s.targets[0].path = Some(format!("/{}", "x".repeat(255)));
    s.validate().unwrap();
    s.targets[0].path.as_mut().unwrap().push('x');
    assert!(s.validate().is_err());
    assert!(encode_settings(&s, EncodeMode::Submission(&ConfigBaseline::Missing)).is_err());
    let path = s.targets[0].path.as_ref().unwrap();
    let legacy = format!(
        r#"<SuWifi adapter="{ADAPTER}" preset="Custom"><target protocol="Https" host="example.test" path="{path}"/><profile>Fixture</profile></SuWifi>"#
    );
    let old = decode_settings(&legacy, DecodeMode::Deployed)
        .unwrap()
        .settings;
    let mut s: Settings = serde_json::from_value(to_value(&old).unwrap()).unwrap();
    assert!(s.validate().is_err());
    s.targets[0].port = 80;
    s.restore_legacy_paths(&old);
    s.validate().unwrap();
    let xml = encode_settings(&s, EncodeMode::Deployed(Uuid::from_u128(1))).unwrap();
    assert_eq!(
        decode_settings(&xml, DecodeMode::Deployed)
            .unwrap()
            .settings,
        s
    );
    let submission = encode_settings(
        &s,
        EncodeMode::Submission(&ConfigBaseline::Valid {
            generation: String::new(),
        }),
    )
    .unwrap();
    assert!(decode_settings(&submission, DecodeMode::Submission(None)).is_err());
    assert_eq!(
        decode_settings(&submission, DecodeMode::Submission(Some(&old)))
            .unwrap()
            .settings,
        s
    );
    s.targets[0].path.as_mut().unwrap().push('x');
    assert!(s.validate().is_err());
}

#[test]
fn shared_xml_and_command_units() {
    let v = vectors();
    let xml = encode_settings(
        &v.settings,
        EncodeMode::Submission(&ConfigBaseline::Missing),
    )
    .unwrap();
    assert_eq!(xml, v.submission);
    assert_eq!(xml.len(), v.bytes);
    assert_eq!(command_length(&v.executable, &xml), v.length);
    let decoded = decode_settings(&xml, DecodeMode::Submission(None)).unwrap();
    assert_eq!(decoded.settings, v.settings);
    assert_eq!(decoded.baseline, ConfigBaseline::Missing);
    let path = v.executable + &"x".repeat(COMMAND_LIMIT - v.length);
    assert_eq!(
        check_capacity(&path, &v.settings, &ConfigBaseline::Missing),
        Ok(30000)
    );
    assert_eq!(
        check_capacity(&(path + "x"), &v.settings, &ConfigBaseline::Missing)
            .unwrap_err()
            .kind,
        "targetsTooLong"
    );
}

#[test]
fn xml_deployed_and_submission_control_markers() {
    let s = vectors().settings;
    for baseline in [
        ConfigBaseline::Missing,
        ConfigBaseline::Corrupt,
        ConfigBaseline::Valid {
            generation: String::new(),
        },
        ConfigBaseline::Valid {
            generation: "version".into(),
        },
    ] {
        let xml = encode_settings(&s, EncodeMode::Submission(&baseline)).unwrap();
        assert_eq!(
            decode_settings(&xml, DecodeMode::Submission(None))
                .unwrap()
                .baseline,
            baseline
        );
        assert_eq!(
            decode_settings(&xml, DecodeMode::Deployed).is_ok(),
            matches!(baseline, ConfigBaseline::Valid { .. })
        );
    }
    let deployed = encode_settings(&s, EncodeMode::Deployed(Uuid::from_u128(42))).unwrap();
    assert!(deployed.contains("generation=\"0000000000000000000000000000002a\""));
    assert!(!deployed.contains("create=") && !deployed.contains("repair="));
    assert_eq!(
        decode_settings(&deployed, DecodeMode::Deployed)
            .unwrap()
            .settings,
        s
    );
    assert!(encode_settings(
        &s,
        EncodeMode::Submission(&ConfigBaseline::Unreadable {
            reason: "busy".into()
        })
    )
    .is_err());
}

#[test]
fn xml_optional_fields_legacy_and_protocol_cleanup() {
    let legacy = format!("<SuWifi adapter='{ADAPTER}'><profile>Fixture-0</profile></SuWifi>");
    let decoded = decode_settings(&legacy, DecodeMode::Deployed).unwrap();
    assert_eq!(decoded.settings, settings(1));
    assert_eq!(
        decoded.baseline,
        ConfigBaseline::Valid {
            generation: String::new()
        }
    );
    let xml = format!(
        r#"<SuWifi adapter="{ADAPTER}" preset="custom">
    <target host="a.test" path="ignored"/>
    <target protocol="https" host="b.test" scope="Internet" expectedStatus="302"/>
    <target protocol="tcp" host="c.test" path="ignored" sni="ignored"/>
    <profile ssid=" a1b2 " auth=" wpa2psk/aes ">Fixture&#45;0</profile></SuWifi>"#
    );
    let s = decode_settings(&xml, DecodeMode::Deployed)
        .unwrap()
        .settings;
    assert_eq!(s.targets[0].explicit_scope, None);
    assert_eq!(s.targets[1].explicit_scope, Some(ProbeScope::Internet));
    assert_eq!(s.targets[1].path.as_deref(), Some("/"));
    assert_eq!(s.targets[2].sni_host, None);
    assert_eq!(s.profiles[0].name, "Fixture-0");
    assert_eq!(s.profiles[0].ssid_hex.as_deref(), Some("A1B2"));
    assert_eq!(s.profiles[0].auth_tag.as_deref(), Some("WPA2PSK/AES"));
    let xml = encode_settings(&s, EncodeMode::Deployed(Uuid::from_u128(1))).unwrap();
    assert_eq!(xml.matches(" scope=").count(), 1);
    assert_eq!(xml.matches(" expectedStatus=").count(), 1);
    assert_eq!(xml.matches(" path=").count(), 1);
    assert!(!xml.contains("ignored"));
    assert_eq!(
        decode_settings(&xml, DecodeMode::Deployed)
            .unwrap()
            .settings,
        s
    );
}

#[test]
fn xml_rejects_dtd_entities_ambiguous_or_malformed_input() {
    let valid = format!("<SuWifi adapter='{ADAPTER}'><profile>x</profile></SuWifi>");
    for xml in [
        format!("<!DOCTYPE SuWifi>{valid}"),
        format!("<!DOCTYPE SuWifi [<!ENTITY x SYSTEM 'urn:fixture'>]>{valid}"),
        format!("<?xml version='1.0' encoding='utf-16'?>{valid}"),
        format!("{valid}{valid}"),
        valid.replace("SuWifi", "Other"),
        valid.replace("<profile>", "<profile><nested/>"),
        valid.replace(">x<", ">&unknown;<"),
        valid.replace(">x<", ">x&<"),
        valid.replace("adapter=", "repair='true' create='true' adapter="),
        valid.replace("adapter=", "create='true' generation='' adapter="),
        valid.replace("adapter=", "interval='a' adapter="),
        valid.replace("adapter=", "bySignal='true' bySignal='false' adapter="),
        valid.replace("adapter=", "family='Unknown' adapter="),
        valid.replace("adapter=", "unknown='1' adapter="),
        valid.replace("</SuWifi>", ""),
        valid.replace("<profile>", "<target host='a.test' port='0'/><profile>"),
        valid.replace(
            "<profile>",
            "<target host='a.test' scope='Other'/><profile>",
        ),
    ] {
        assert!(
            decode_settings(&xml, DecodeMode::Submission(None)).is_err(),
            "{xml}"
        );
    }
}

#[test]
fn n34_xml_uses_utf16_not_utf8_or_code_points() {
    let mut xml = format!("<SuWifi adapter='{ADAPTER}'><profile>😀</profile></SuWifi>");
    xml.push_str(&" ".repeat(XML_LIMIT - xml.encode_utf16().count()));
    decode_settings(&xml, DecodeMode::Deployed).unwrap();
    xml.push(' ');
    assert_eq!(
        decode_settings(&xml, DecodeMode::Deployed)
            .unwrap_err()
            .kind,
        "xmlTooLarge"
    );
}

#[test]
fn n35_chinese_candidates_and_long_endpoints() {
    let mut s = settings(100);
    for p in &mut s.profiles {
        p.name.push_str(&"测".repeat(100));
    }
    let exe = "fixture.exe";
    assert_eq!(
        check_capacity(exe, &s, &ConfigBaseline::Missing)
            .unwrap_err()
            .kind,
        "profilesTooLong"
    );
    s.profiles.truncate(50);
    let mut t = ProbeTarget::tls("example.test");
    t.change_protocol(ProbeProtocol::Https);
    t.path = Some(format!("/{}", "&".repeat(255)));
    s.targets = vec![t; 8];
    s.preset = ProbePreset::Custom;
    assert_eq!(
        check_capacity(exe, &s, &ConfigBaseline::Missing)
            .unwrap_err()
            .kind,
        "targetsTooLong"
    );
}

#[test]
fn snapshot_preserves_read_failures_and_rejects_bad_utf8() {
    assert_eq!(
        ConfigSnapshot::from_read(Ok(None)).baseline,
        ConfigBaseline::Missing
    );
    let failure = ConfigSnapshot::from_read(Err("busy".into()));
    assert!(matches!(
        failure.baseline,
        ConfigBaseline::Unreadable { .. }
    ));
    for bytes in [b"".as_slice(), &[0xff, 0xfe], b"<SuWifi/>"] {
        assert_eq!(
            ConfigSnapshot::from_read(Ok(Some(bytes))).baseline,
            ConfigBaseline::Corrupt
        );
    }
    let legacy = format!("<SuWifi adapter='{ADAPTER}'><profile>Fixture-0</profile></SuWifi>");
    let current = ConfigSnapshot::from_read(Ok(Some(legacy.as_bytes())));
    assert_eq!(current.settings, Some(settings(1)));
    assert_eq!(
        current.baseline,
        ConfigBaseline::Valid {
            generation: String::new()
        }
    );
}

#[test]
fn baseline_states_and_generations_are_distinct() {
    let states = [
        ConfigBaseline::Missing,
        ConfigBaseline::Valid {
            generation: String::new(),
        },
        ConfigBaseline::Valid {
            generation: "v".into(),
        },
        ConfigBaseline::Corrupt,
        ConfigBaseline::Unreadable {
            reason: "busy".into(),
        },
    ];
    for a in &states {
        for b in &states {
            let current = ConfigSnapshot {
                baseline: b.clone(),
                settings: None,
            };
            assert_eq!(
                check_baseline(a, &current).is_ok(),
                a == b && !matches!(a, ConfigBaseline::Unreadable { .. })
            );
        }
    }
    assert_eq!(
        to_value(&states[1]).unwrap(),
        json!({"kind":"valid","generation":""})
    );
}

#[test]
fn n44_n45_event_rotation_and_safe_crlf_prefix() {
    let line = event_line(&("x".repeat(4092) + "测😀"));
    assert_eq!(line.len(), 4094);
    assert!(line.ends_with("\r\n"));
    assert!(!should_rotate(MAX_LOG - line.len(), line.len()));
    assert!(should_rotate(MAX_LOG - line.len() + 1, line.len()));
    assert_eq!(event_line(&("x".repeat(4090) + "😀")).len(), 4096);
    assert_eq!(event_line("a\r\nb"), "a  b\r\n");
}

#[test]
fn setup_log_transaction_lookup_and_retention() {
    let time = DateTime::parse_from_rfc3339("2026-01-01T00:00:00+08:00").unwrap();
    let mut log = String::new();
    for i in 1..=18 {
        log = record_setup(&log, Uuid::from_u128(i), time, "first\nsecond");
    }
    assert_eq!(log.lines().count(), 16);
    assert!(setup_detail(&log, Uuid::from_u128(2)).is_none());
    assert!(setup_detail(&log, Uuid::from_u128(3))
        .unwrap()
        .ends_with("2026-01-01T00:00:00+08:00  first second"));
    let entry = record_setup("", Uuid::from_u128(1), time, &"测".repeat(3000));
    assert!(entry.len() <= 4096 && entry.ends_with("\r\n"));
}

#[test]
fn n46_to_n48_stale_strictly_after_threshold() {
    assert_eq!(stale_threshold(None), 180);
    for (delay, age, stale) in vectors().stale {
        let mut s = settings(1);
        s.round_delay = delay;
        let mut draft = s.clone();
        draft.round_delay = 5;
        assert_eq!(stale_threshold(Some(&draft)), 180);
        assert_eq!(is_stale(age, Some(&s)), stale);
    }
}

#[test]
fn age_uses_monotonic_clock_and_resets_on_change_or_stop() {
    let mut tracker = StatusAge::default();
    for (run, text, stamp, utc, elapsed, age) in vectors().age {
        assert_eq!(tracker.observe(run, &text, stamp, utc, elapsed), age);
    }
}

#[test]
fn heartbeat_and_legacy_validation_columns() {
    assert!(should_write("联网正常", false, None, 0));
    assert!(!should_write("联网正常", false, Some(10), 60009));
    assert!(should_write("联网正常", false, Some(10), 60010));
    assert!(should_write("联网正常", true, Some(10), 11));
    assert!(should_write("复查网络", false, Some(10), 11));
    let time = NaiveDateTime::parse_from_str("2026-01-01 00:00:00", "%Y-%m-%d %H:%M:%S").unwrap();
    let text = format_status(time, "联网正常", "a\r\nb", Some("服务账户配置检查通过"));
    assert_eq!(
        text,
        "2026-01-01 00:00:00  联网正常  a  b\n服务账户配置检查通过"
    );
    let status = parse_status(&text, "").unwrap();
    assert_eq!(status.detail, "a  b");
    assert_eq!(status.validation, "服务账户配置检查通过");
    let legacy = format_status(time, "联网正常", "x", None);
    let mut log = format_status(time, "服务启动", "配置检查通过  Fixture", None);
    assert_eq!(
        parse_status(&legacy, &log).unwrap().validation,
        "等待服务账户校验"
    );
    log.push_str("\r\n2026-01-01 00:00:01  启动检查  待复核");
    assert_eq!(legacy_validation(&log), "服务账户配置待复核");
    log.push_str("\r\n2026-01-01 00:00:02  已停止  x");
    assert_eq!(legacy_validation(&log), "");
    assert!(parse_status("broken", &log).is_none());
}
