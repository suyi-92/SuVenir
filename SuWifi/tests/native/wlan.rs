use super::{
    adapters::match_interfaces,
    association::profile_name,
    connect::interactive_access,
    guid,
    loader::Api,
    radio::radio_off,
    retry,
    scan::{quality, ScanCache, Signal},
    WlanClient,
};
use crate::{
    error::{classify, native_error, NativeError},
    handles::WlanHandle,
    network::addresses::Interface,
};
use std::{
    cell::Cell,
    collections::HashMap,
    ffi::c_void,
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    identity::Profile,
    plan::{ScanResult, ScanState},
    policy::{allowed, ProfileAvailability},
    settings::{Candidate, Settings},
};
use uuid::Uuid;
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::{ERROR_REVISION_MISMATCH, HANDLE},
        NetworkManagement::WiFi::*,
    },
};

const ID: Uuid = Uuid::from_u128(0x12345678123456781234123412345678);
type Reserved = *const c_void;

#[test]
fn denied_connection_attributes_are_optional_only_for_the_keeper() {
    use suwifi_core::runtime::LinkMode;
    unsafe extern "system" fn denied(
        h: HANDLE,
        _: *const GUID,
        opcode: i32,
        _: Reserved,
        _: *mut u32,
        _: *mut *mut c_void,
        _: *mut i32,
    ) -> u32 {
        if opcode == 7 {
            unsafe { *h.cast::<u32>() }
        } else {
            50
        }
    }
    let mut code = 5u32;
    let mut api = Api::fake();
    api.query = denied;
    let mut client = WlanClient {
        handle: Some(WlanHandle {
            raw: (&raw mut code).cast(),
            api,
            invalid: Cell::new(false),
        }),
        ..Default::default()
    };
    let cancel = CancelToken::new();
    for _ in 0..5 {
        assert_eq!(client.passive_link(ID, &cancel).err(), Some(5));
        assert_eq!(client.association(ID, &cancel).unwrap().profile, None);
        let observed = client
            .observe_link(ID, LinkMode::AssociationOnly, 800, &cancel, None)
            .unwrap();
        assert_eq!(observed.connected_profile, None);
    }
    code = 6;
    assert_eq!(client.handle.as_ref().unwrap().query(ID, 7), Err(code));
}

#[test]
fn passive_queries_distinguish_unavailable_attributes_from_errors() {
    use super::association::{query_error, sample_passive, PassiveLinkState::*};
    for (opcode, code) in [(7, 5023), (19, 87), (19, 50), (4, 50)] {
        assert_eq!(query_error(opcode, code), Ok(vec![]));
    }
    for code in [5, 6, 87, 1168, 170, 1062] {
        assert_eq!(query_error(7, code), Err(code));
        let result = sample_passive(
            |op| {
                if op == 4 {
                    Ok(vec![])
                } else {
                    query_error(op, code)
                }
            },
            || panic!(),
        );
        assert_eq!(result.err(), Some(code));
    }
    for (state, expected) in [
        (4, Disconnected),
        (5, Transitioning),
        (1, Transitioning),
        (0, Unknown),
    ] {
        let link = sample_passive(
            |op| match op {
                4 => Ok(vec![]),
                7 => query_error(op, 5023),
                6 => Ok(vec![state]),
                _ => panic!(),
            },
            || panic!(),
        )
        .unwrap();
        assert_eq!(link.state, expected);
        assert!(link.profile.is_none());
    }
}

#[test]
fn passive_roaming_retries_once_and_never_publishes_mixed_samples() {
    use super::association::{sample_passive, PassiveLinkState::*};
    for stable in [false, true] {
        let mut samples = [
            (65, 65),
            (66, 65),
            (66, 66),
            (66, if stable { 66 } else { 67 }),
        ]
        .into_iter();
        let mut reads = 0;
        let link = sample_passive(
            |op| match op {
                4 => Ok(vec![1, 0, 1, 1]),
                7 => {
                    let (name, ssid) = samples.next().unwrap();
                    let mut data = vec![0; 139];
                    data[0] = 1;
                    data[2] = name;
                    data[130] = 1;
                    data[131] = ssid;
                    Ok(data)
                }
                19 => {
                    reads += 1;
                    Ok(vec![0, reads * 40])
                }
                _ => panic!(),
            },
            || Ok(Default::default()),
        )
        .unwrap();
        assert_eq!(reads, 2);
        assert_eq!(link.state, if stable { Connected } else { Transitioning });
        assert_eq!(link.profile.as_deref(), stable.then_some("B"));
        assert_eq!(link.ssid_hex.as_deref(), stable.then_some("42"));
        assert_eq!(link.quality, stable.then_some(80));
    }

    // F-08 & Round-9 F-05: distinct non-UTF-8 SSID byte sequences (0x80 vs 0x81) under the same profile name
    // both lossy-decode to U+FFFD, so raw SSID bytes must be compared within a sample and exported as ssid_hex.
    let mut non_utf8_samples = [
        (66, 0x80_u32),
        (66, 0x81_u32),
        (66, 0x80_u32),
        (66, 0x81_u32),
    ]
    .into_iter();
    let mixed = sample_passive(
        |op| match op {
            4 => Ok(vec![1, 0, 1, 1]),
            7 => {
                let (name, raw_byte) = non_utf8_samples.next().unwrap();
                let mut data = vec![0; 139];
                data[0] = 1;
                data[2] = name;
                data[130] = 1;
                data[131] = raw_byte;
                Ok(data)
            }
            19 => Ok(vec![0, 75]),
            _ => panic!(),
        },
        || Ok(Default::default()),
    )
    .unwrap();
    assert_eq!(mixed.state, Transitioning);
    assert!(mixed.profile.is_none());

    let stable_raw = sample_passive(
        |op| match op {
            4 => Ok(vec![1, 0, 1, 1]),
            7 => {
                let mut data = vec![0; 139];
                data[0] = 1;
                data[2] = 66;
                data[130] = 1;
                data[131] = 0x80;
                Ok(data)
            }
            19 => Ok(vec![0, 77]),
            _ => panic!(),
        },
        || Ok(Default::default()),
    )
    .unwrap();
    assert_eq!(stable_raw.state, Connected);
    assert_eq!(stable_raw.ssid.as_deref(), Some("\u{FFFD}"));
    assert_eq!(stable_raw.ssid_hex.as_deref(), Some("80"));
}

#[test]
fn passive_ssid_and_radio_distinguish_unknown_values() {
    use super::{association::current_ssid, radio::state};
    let mut words = [0u32; 139];
    words[130] = 3;
    words[131] = u32::from_le_bytes([0xe6, 0xb5, 0x8b, 0]);
    assert_eq!(current_ssid(&words).as_deref(), Some("测"));
    assert_eq!(current_ssid(&words[..131]), None);
    words[130] = 33;
    assert_eq!(current_ssid(&words), None);
    assert_eq!(state(&[2, 0, 2, 1, 1, 1, 1]), Some(true));
    assert_eq!(state(&[1, 0, 1, 2]), Some(false));
    assert_eq!(state(&[1, 0, 0, 1]), None);
    assert_eq!(state(&[]), None);
}

#[test]
fn wlan_layout_adapter_guid_join_and_all_phy_radio() {
    assert_eq!(size_of::<WLAN_INTERFACE_INFO>(), 532);
    assert_eq!(size_of::<WLAN_AVAILABLE_NETWORK>(), 628);
    assert_eq!(size_of::<WLAN_PROFILE_INFO>(), 516);
    if cfg!(target_pointer_width = "64") {
        assert_eq!(size_of::<WLAN_CONNECTION_PARAMETERS>(), 40);
        assert_eq!(size_of::<L2_NOTIFICATION_DATA>(), 40);
    }
    let mut rows = [WLAN_INTERFACE_INFO::default(); 2];
    rows[0].strInterfaceDescription[0] = 65;
    rows[1].InterfaceGuid = guid(ID);
    rows[1].isState = 1;
    let adapters = match_interfaces(
        &rows,
        &[Interface {
            id: ID,
            friendly: "无线网卡".into(),
            description: "适配器".into(),
            addresses: Default::default(),
        }],
    );
    assert!(adapters[0].connected);
    assert_eq!(adapters[0].name, "无线网卡");
    assert_eq!(adapters[0].description, "适配器");
    assert_eq!(adapters[1].name, "A");
    assert!(radio_off(&[2, 0, 2, 1, 1, 1, 2]));
    for words in [&[0][..], &[2, 0, 2, 1, 1, 1, 1], &[1, 1, 2], &[65]] {
        assert!(!radio_off(words));
    }
    let mut data = [0; 130];
    data[0] = 1;
    data[2] = 65;
    assert_eq!(profile_name(&data).as_deref(), Some("A"));
    assert!(profile_name(&data[..129]).is_none());
    data[0] = 4;
    assert_eq!(profile_name(&data), None);
}

#[test]
fn wlan_handle_retries_once_and_reuses_only_healthy_handles() {
    for code in [6, 1062, 1702, 1722, 1726] {
        assert_eq!(classify(code), NativeError::InvalidHandle);
        let opens = Cell::new(0);
        let open = || {
            opens.set(opens.get() + 1);
            Ok(opens.get())
        };
        let mut h = None;
        let token = CancelToken::new();
        assert_eq!(
            retry(&mut h, &token, open, |&n| if n == 1 {
                Err(code)
            } else {
                Ok(n)
            }),
            Ok(2)
        );
        assert_eq!(retry(&mut h, &token, open, |&n| Ok(n)), Ok(2));
        assert_eq!(opens.get(), 2);
        assert_eq!(
            retry(&mut h, &token, open, |_| Err::<(), _>(code)),
            Err(code)
        );
        assert_eq!(opens.get(), 3);
        assert_eq!(h, None);
    }
    for code in [5, 2, 1168, 13, 170, 5023, 126, 127] {
        let mut handle = None;
        let opens = Cell::new(0);
        let result = retry(
            &mut handle,
            &CancelToken::new(),
            || {
                opens.set(opens.get() + 1);
                Ok(())
            },
            |_| Err::<(), _>(code),
        );
        assert_eq!(result, Err(code));
        assert_eq!(opens.get(), 1);
    }
    assert_eq!(native_error(126).kind, "wlanUnavailable");
    assert_eq!(native_error(127).kind, "wlanEntryMissing");
    assert_eq!(native_error(1062).kind, "serviceStopped");
}

#[test]
fn wlan_n11_n12_only_recognized_outer_eap_tls_and_safe_shared_key() {
    let xml = |extra: &str| {
        format!("<WLANProfile><SSID><name>测试</name></SSID><authEncryption><authentication>WPA3ENT</authentication><encryption>AES</encryption></authEncryption><OneX><authMode>machineOrUser</authMode><EAPConfig>{extra}</EAPConfig></OneX></WLANProfile>")
    };
    let read = |body: &str| Profile::from_metadata("A", 0, 0x20021, 0, body);
    let method="<EapHostConfig xmlns='urn:test'><EapMethod><Type>13</Type></EapMethod><Config><Eap><Type>13</Type></Eap></Config></EapHostConfig>";
    let mixed = read(&xml(method));
    assert!(allowed(&mixed));
    assert_eq!(mixed.auth_tag, "WPA3ENT/AES/MACHINEORUSER");
    for fake in [
        "<Type>13</Type>",
        "<Other><EapMethod><Type>13</Type></EapMethod></Other>",
        "<Eap><Other><Type>13</Type></Other></Eap>",
        "<EapMethod><Type>25</Type></EapMethod><Eap><Type>13</Type></Eap>",
        "<sharedKey><keyMaterial><Eap><Type>13</Type></Eap></keyMaterial></sharedKey>",
    ] {
        assert!(!allowed(&read(&xml(fake))));
    }
    for malicious in [
        format!(
            "<!DOCTYPE WLANProfile SYSTEM 'file:///fixture'>{}",
            xml(method)
        ),
        xml("<EapMethod><Type>&external;</Type></EapMethod>"),
    ] {
        assert_eq!(read(&malicious).metadata_error, 13);
    }
}

#[test]
fn wlan_n32_cached_until_ten_seconds_per_guid_and_quality_clamped() {
    let mut rows = [WLAN_AVAILABLE_NETWORK::default(); 5];
    for (row, (name, signal)) in
        rows.iter_mut()
            .zip([(65, 70), (65, 120), (66, 0), (0, 90), (67, 99)])
    {
        row.strProfileName[0] = name;
        row.wlanSignalQuality = signal;
        row.bNetworkConnectable = i32::from(name != 67);
    }
    let values = quality(&rows);
    assert_eq!(values, HashMap::from([("A".into(), 100), ("B".into(), 0)]));
    let mut cache = ScanCache::default();
    let start = Instant::now();
    assert!(cache.begin(ID, true, start).is_none());
    cache.store(
        ID,
        start,
        ScanResult {
            quality: values,
            nearby: Vec::new(),
            state: ScanState::Fresh,
        },
    );
    assert_eq!(
        cache
            .begin(ID, true, start + Duration::from_millis(9999))
            .unwrap()
            .state,
        ScanState::Cached
    );
    assert!(cache
        .begin(ID, true, start + Duration::from_secs(10))
        .is_none());
    assert!(cache.begin(Uuid::nil(), true, start).is_none());
}

#[test]
fn cancelled_refresh_retains_the_previous_scan_until_the_next_submission_window() {
    let mut cache = ScanCache::default();
    let start = Instant::now();
    assert!(cache.begin(ID, true, start).is_none());
    let result = |quality| ScanResult {
        state: ScanState::Fresh,
        quality: HashMap::from([("A".into(), quality)]),
        nearby: Vec::new(),
    };
    cache.store(ID, start, result(70));
    let cancelled = start + Duration::from_secs(10);
    assert!(cache.begin(ID, true, cancelled).is_none());
    let hit = cache
        .begin(ID, true, cancelled + Duration::from_millis(9999))
        .unwrap();
    assert_eq!(hit.state, ScanState::Cached);
    assert_eq!(hit.quality["A"], 70);
    let next = cancelled + Duration::from_secs(10);
    assert!(cache.begin(ID, true, next).is_none());
    cache.store(ID, next, result(80));
    cache.store(ID, cancelled, result(90));
    assert_eq!(cache.begin(ID, true, next).unwrap().quality["A"], 80);
}

#[test]
fn wlan_n33_pre_activation_wrong_guid_source_late_success_and_failed_submission() {
    let signal = Signal::new(ID);
    signal.notify(ID, 8, 7);
    signal.start(|| 0);
    signal.notify(Uuid::nil(), 8, 7);
    signal.notify(ID, 4, 7);
    signal.notify(ID, 8, 9);
    assert_eq!(signal.outcome(), 0);
    signal.notify(ID, 8, 8);
    signal.notify(ID, 8, 7);
    assert_eq!(signal.outcome(), 8);
    for result in [0, 8] {
        let signal = Signal::new(ID);
        signal.start(|| {
            signal.notify(ID, 8, 7);
            result
        });
        assert_eq!(signal.outcome(), if result == 0 { 7 } else { 0 });
    }
}

#[derive(Default)]
struct Fixture {
    list: WLAN_PROFILE_INFO_LIST,
    xml: Vec<u16>,
    networks: WLAN_AVAILABLE_NETWORK_LIST,
    reads: Cell<u32>,
    flags: Cell<u32>,
    connects: Cell<u32>,
    access: Cell<u32>,
    registered: Cell<u32>,
    unregistered: Cell<u32>,
    callback: Cell<WLAN_NOTIFICATION_CALLBACK>,
    context: Cell<Reserved>,
    cancel: CancelToken,
    cancel_scan: Cell<bool>,
    request_error: Cell<u32>,
    closed: Cell<bool>,
}

unsafe extern "system" fn profiles(
    h: HANDLE,
    _: *const GUID,
    _: Reserved,
    out: *mut *mut WLAN_PROFILE_INFO_LIST,
) -> u32 {
    unsafe {
        *out = std::ptr::addr_of!((*h.cast::<Fixture>()).list).cast_mut();
    }
    0
}
unsafe extern "system" fn profile(
    h: HANDLE,
    _: *const GUID,
    _: *const u16,
    _: Reserved,
    out: *mut *mut u16,
    flags: *mut u32,
    access: *mut u32,
) -> u32 {
    unsafe {
        let f = &*h.cast::<Fixture>();
        f.reads.set(f.reads.get() + 1);
        f.flags.set(f.flags.get() | *flags);
        *flags = 1;
        *access = f.access.get();
        *out = f.xml.as_ptr().cast_mut();
    }
    0
}
unsafe extern "system" fn connect(
    h: HANDLE,
    _: *const GUID,
    p: *const WLAN_CONNECTION_PARAMETERS,
    _: Reserved,
) -> u32 {
    unsafe {
        let f = &*h.cast::<Fixture>();
        if (*p).wlanConnectionMode != 0 || (*p).dot11BssType != 1 || *(*p).strProfile != 65 {
            return 87;
        }
        f.connects.set(f.connects.get() + 1);
    }
    0
}
unsafe extern "system" fn register(
    h: HANDLE,
    source: u32,
    _: i32,
    cb: WLAN_NOTIFICATION_CALLBACK,
    context: Reserved,
    _: Reserved,
    _: *mut u32,
) -> u32 {
    let f = unsafe { &*h.cast::<Fixture>() };
    if source == 8 {
        f.registered.set(f.registered.get() + 1);
        f.callback.set(cb);
        f.context.set(context);
    } else if source == 0 && cb.is_none() {
        f.unregistered.set(f.unregistered.get() + 1);
    }
    0
}
unsafe extern "system" fn scan(
    h: HANDLE,
    id: *const GUID,
    _: *const DOT11_SSID,
    _: *const WLAN_RAW_DATA,
    _: Reserved,
) -> u32 {
    let f = unsafe { &*h.cast::<Fixture>() };
    if f.cancel_scan.get() {
        f.cancel.cancel();
    }
    if let Some(cb) = f.callback.get() {
        let mut notification = L2_NOTIFICATION_DATA {
            NotificationSource: 8,
            NotificationCode: 7,
            InterfaceGuid: unsafe { *id },
            ..Default::default()
        };
        unsafe {
            cb(&mut notification, f.context.get().cast_mut());
        }
    }
    f.request_error.get()
}
unsafe extern "system" fn networks(
    h: HANDLE,
    _: *const GUID,
    _: u32,
    _: Reserved,
    out: *mut *mut WLAN_AVAILABLE_NETWORK_LIST,
) -> u32 {
    unsafe {
        *out = std::ptr::addr_of!((*h.cast::<Fixture>()).networks).cast_mut();
    }
    0
}
unsafe extern "system" fn close(h: HANDLE, _: Reserved) -> u32 {
    unsafe {
        (*h.cast::<Fixture>()).closed.set(true);
    }
    0
}

fn profile_fixture(xml: &str) -> Fixture {
    let mut f = Fixture {
        xml: xml.encode_utf16().chain([0]).collect(),
        ..Default::default()
    };
    f.list.dwNumberOfItems = 1;
    f.list.ProfileInfo[0].strProfileName[0] = 65;
    f.access.set(0x20021);
    f
}

fn fake_client(f: &Fixture) -> WlanClient {
    let mut api = Api::fake();
    api.profile = profile;
    api.profiles = profiles;
    api.connect = connect;
    api.scan = scan;
    api.register = register;
    api.networks = networks;
    api.close = close;
    let handle = WlanHandle {
        raw: std::ptr::from_ref(f).cast_mut().cast(),
        api,
        invalid: Cell::new(false),
    };
    WlanClient {
        handle: Some(handle),
        ..Default::default()
    }
}

#[test]
fn interactive_connect_rejects_replaced_open_identity_without_submitting() {
    let xml = |hex: &str, transition: bool| {
        format!(
            "<WLANProfile><SSID><hex>{hex}</hex></SSID><authEncryption>\
             <authentication>OPEN</authentication><encryption>NONE</encryption>\
             <transitionMode>{transition}</transitionMode></authEncryption></WLANProfile>"
        )
    };
    let original = profile_fixture(&xml("41", false));
    let mut before = fake_client(&original);
    let seen = before
        .profiles(ID, &original.cancel)
        .unwrap()
        .pop()
        .unwrap();
    assert!(seen.open);
    for replacement in [xml("42", false), xml("41", true)] {
        let f = profile_fixture(&replacement);
        let mut client = fake_client(&f);
        assert_eq!(
            client.connect_profile(
                ID,
                &seen.name,
                &seen.ssid_hex,
                &seen.auth_tag,
                true,
                &f.cancel
            ),
            Err(ERROR_REVISION_MISMATCH)
        );
        assert_eq!(f.reads.get(), 1);
        assert_eq!(f.connects.get(), 0);
    }
    assert_eq!(
        before.connect_profile(ID, "A", "41", "open/none", false, &original.cancel),
        Err(5)
    );
    assert_eq!(original.connects.get(), 0);
    assert_eq!(
        before.connect_profile(ID, "A", "41", "open/none", true, &original.cancel),
        Ok(())
    );
    assert_eq!(original.connects.get(), 1);
}

#[test]
fn interactive_connect_respects_user_access_independently_of_keeper_eligibility() {
    let mut user = profile_fixture(concat!(
        "<WLANProfile><SSID><hex>41</hex></SSID><authEncryption>",
        "<authentication>WPA2PSK</authentication><encryption>AES</encryption>",
        "</authEncryption><sharedKey>present</sharedKey></WLANProfile>"
    ));
    user.list.ProfileInfo[0].dwFlags = 2;
    let enterprise = profile_fixture(concat!(
        "<WLANProfile><SSID><hex>41</hex></SSID><authEncryption>",
        "<authentication>WPA2</authentication><encryption>AES</encryption>",
        "</authEncryption><OneX><authMode>user</authMode></OneX></WLANProfile>"
    ));
    for f in [&user, &enterprise] {
        let mut client = fake_client(f);
        let seen = client.profiles(ID, &f.cancel).unwrap().pop().unwrap();
        assert!(seen.can_connect && !allowed(&seen));
        assert_eq!(
            client.connect_profile(ID, "A", "41", &seen.auth_tag, false, &f.cancel),
            Ok(())
        );
        assert_eq!(f.connects.get(), 1);
    }
    enterprise.access.set(0);
    assert_eq!(
        fake_client(&enterprise).connect_profile(
            ID,
            "A",
            "41",
            "WPA2/AES/USER",
            false,
            &enterprise.cancel,
        ),
        Err(5)
    );
    assert_eq!(enterprise.connects.get(), 1);
}

#[test]
fn wlan_fake_api_reauthorizes_never_requests_plaintext_and_unregisters_on_exit() {
    let f = profile_fixture(concat!(
        "<WLANProfile><SSID><hex>41</hex></SSID><authEncryption>",
        "<authentication>OWE</authentication><encryption>AES</encryption>",
        "</authEncryption></WLANProfile>"
    ));
    let mut client = fake_client(&f);
    let mut settings = Settings {
        adapter: ID.to_string(),
        profiles: vec![Candidate {
            name: "A".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let saved = client.profiles(ID, &f.cancel).unwrap();
    assert!(allowed(&saved[0]));
    assert_eq!(client.connect(&settings, "A", &f.cancel), Ok(0));
    f.access.set(0x20020);
    assert_eq!(client.connect(&settings, "A", &f.cancel), Ok(5));
    f.access.set(0x20021);
    settings.profiles[0].ssid_hex = Some("BF".into());
    assert_eq!(client.connect(&settings, "A", &f.cancel), Ok(5));
    assert_eq!(f.connects.get(), 1);
    assert_eq!(f.reads.get(), 4);
    assert_eq!(
        client.connect_profile(ID, "missing", "41", "OWE/AES", false, &f.cancel),
        Err(1168)
    );
    assert_eq!(
        client.connect_profile(ID, "A", "41", "OWE/AES", false, &f.cancel),
        Ok(())
    );
    assert_eq!(f.connects.get(), 2);
    let mut user = saved[0].clone();
    user.user_only = true;
    user.availability = ProfileAvailability::Locked;
    assert!(!allowed(&user));
    assert_eq!(interactive_access(&user, false), Ok(()));
    user.open = true;
    assert_eq!(interactive_access(&user, false), Err(5));
    assert_eq!(interactive_access(&user, true), Ok(()));
    user.can_connect = false;
    assert_eq!(interactive_access(&user, true), Err(5));
    user.availability = ProfileAvailability::Unreadable;
    assert_eq!(interactive_access(&user, true), Err(13));
    user.availability = ProfileAvailability::Missing;
    assert_eq!(interactive_access(&user, true), Err(1168));
    assert_eq!(f.flags.get(), 0);
    assert_eq!(
        client.scan(ID, true, &f.cancel).unwrap().state,
        ScanState::Fresh
    );
    assert_eq!(
        client.scan(ID, true, &f.cancel).unwrap().state,
        ScanState::Cached
    );
    f.request_error.set(170);
    assert_eq!(
        client.scan(ID, false, &f.cancel).unwrap().state,
        ScanState::UnconfirmedCache
    );
    f.request_error.set(0);
    f.cancel_scan.set(true);
    assert_eq!(client.scan(ID, false, &f.cancel).unwrap_err(), 1223);
    assert_eq!(f.registered.get(), 3);
    assert_eq!(f.unregistered.get(), 3);
    drop(client);
    assert!(f.closed.get());
}

#[test]
fn wlan_runtime_stopped_before_start_never_opens_device_or_probes() {
    use crate::runtime::WindowsRuntime;
    use suwifi_core::{clock::ResumeSignal, probe::ProbeMode, runtime::KeeperRuntime};
    let settings = Settings {
        adapter: ID.to_string(),
        profiles: vec![Candidate {
            name: "A".into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let stop = CancelToken::new();
    stop.cancel();
    let mut worker = WindowsRuntime::new(&settings, |_| panic!("unexpected report")).unwrap();
    worker.run(&stop, &ResumeSignal::default()).unwrap();
    assert_eq!(
        worker
            .check(ProbeMode::Normal, 4000, &stop)
            .unwrap_err()
            .kind,
        "cancelled"
    );
    assert_eq!(worker.profiles(&stop).unwrap_err().kind, "cancelled");
}

#[test]
fn nearby_networks_excludes_saved_ssids_merges_bands_and_promotes_cache() {
    use super::scan::nearby_networks;
    use suwifi_core::plan::NearbySecurity;

    fn make_row(
        profile: &str,
        ssid: &[u8],
        flags: u32,
        auth: i32,
        cipher: i32,
        sec: i32,
        quality: u32,
    ) -> WLAN_AVAILABLE_NETWORK {
        let mut row = WLAN_AVAILABLE_NETWORK::default();
        for (dst, src) in row.strProfileName.iter_mut().zip(profile.encode_utf16()) {
            *dst = src;
        }
        row.dot11Ssid.uSSIDLength = ssid.len() as u32;
        row.dot11Ssid.ucSSID[..ssid.len()].copy_from_slice(ssid);
        row.dwFlags = flags;
        row.dot11BssType = 1;
        row.bNetworkConnectable = 1;
        row.bSecurityEnabled = sec;
        row.dot11DefaultAuthAlgorithm = auth;
        row.dot11DefaultCipherAlgorithm = cipher;
        row.wlanSignalQuality = quality;
        row
    }

    let rows = [
        // Saved profile row + duplicate raw beacon row for same SSID must both be excluded from nearby:
        make_row("Saved-5G", b"Saved-5G", 2, 7, 4, 1, 95),
        make_row("", b"Saved-5G", 0, 7, 4, 1, 95),
        // Multi-band unsaved network (2.4G WPA2 64% + 5G WPA3 91%) merges to max signal & WPA3SAE:
        make_row("", b"Lab-Next", 0, 7, 4, 1, 64),
        make_row("", b"Lab-Next", 0, 9, 4, 1, 91),
        // Open guest network:
        make_row("", b"Guest-Open", 0, 1, 0, 0, 78),
        // 802.1X Enterprise network:
        make_row("", b"eduroam", 0, 6, 4, 1, 84),
        // Hidden empty SSID ignored:
        make_row("", b"", 0, 7, 4, 1, 99),
    ];

    let list = nearby_networks(&rows);
    assert_eq!(list.len(), 3);
    assert_eq!(list[0].ssid, "Lab-Next");
    assert_eq!(list[0].quality, 91);
    assert_eq!(list[0].auth, "WPA3SAE");
    assert_eq!(list[0].security, NearbySecurity::Personal);
    assert_eq!(list[1].ssid, "eduroam");
    assert_eq!(list[1].security, NearbySecurity::Enterprise);
    assert_eq!(list[2].ssid, "Guest-Open");
    assert_eq!(list[2].security, NearbySecurity::Open);

    let mut cache = ScanCache::default();
    let now = Instant::now();
    assert!(cache.begin(ID, true, now).is_none());
    cache.store(
        ID,
        now,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("Saved-5G".into(), 95)]),
            nearby: list,
        },
    );
    cache.promote_saved(ID, "Lab-Next", "4C61622D4E657874");
    let promoted = cache
        .begin(ID, false, now + Duration::from_secs(2))
        .unwrap();
    assert_eq!(promoted.quality.get("Lab-Next"), Some(&91));
    assert_eq!(promoted.nearby.len(), 2);
    assert!(promoted.nearby.iter().all(|n| n.ssid != "Lab-Next"));

    // F-06: unconnectable WPA3 + connectable WPA2 selects connectable WPA2; Enterprise + Open preserves Enterprise:
    let mut unconn_wpa3 = make_row("", b"Mixed-PSK", 0, 9, 4, 1, 95);
    unconn_wpa3.bNetworkConnectable = 0;
    let conn_wpa2 = make_row("", b"Mixed-PSK", 0, 7, 4, 1, 80);
    let ent_ap = make_row("", b"Campus-Corp", 0, 6, 4, 1, 70);
    let rogue_open = make_row("", b"Campus-Corp", 0, 1, 0, 0, 99);
    let mixed_list = nearby_networks(&[unconn_wpa3, conn_wpa2, rogue_open, ent_ap]);
    let psk_hit = mixed_list.iter().find(|n| n.ssid == "Mixed-PSK").unwrap();
    assert_eq!(psk_hit.auth, "WPA2PSK");
    assert!(psk_hit.connectable);
    assert_eq!(psk_hit.quality, 80);
    let corp_hit = mixed_list.iter().find(|n| n.ssid == "Campus-Corp").unwrap();
    assert_eq!(corp_hit.security, NearbySecurity::Enterprise);
}

#[test]
fn profile_xml_connection_modes_wpa3_ascii_and_realtek_connection_quality_fallback() {
    use super::association::{sample_passive, PassiveLinkState::Connected};
    use super::profiles::build_profile_xml;

    // F-01 & F-02: save-only and open networks always emit <connectionMode>manual</connectionMode>;
    // encrypted connect-now emits <connectionMode>auto</connectionMode>, and special XML chars are escaped:
    let save_only = build_profile_xml(
        "Lab&5G",
        "4C6162263547",
        "WPA2PSK",
        "AES",
        false,
        false,
        "P@ss<1>&\"'23",
    )
    .unwrap();
    assert!(save_only
        .as_str()
        .contains("<connectionMode>manual</connectionMode>"));
    assert!(save_only
        .as_str()
        .contains("<keyMaterial>P@ss&lt;1&gt;&amp;&quot;&apos;23</keyMaterial>"));

    let connect_now = build_profile_xml(
        "Lab5G",
        "4C61623547",
        "WPA3SAE",
        "AES",
        false,
        true,
        "ValidAscii2026!",
    )
    .unwrap();
    assert!(connect_now
        .as_str()
        .contains("<connectionMode>auto</connectionMode>"));

    let open_connect =
        build_profile_xml("OpenNet", "4F70656E4E6574", "OPEN", "NONE", true, true, "").unwrap();
    assert!(open_connect
        .as_str()
        .contains("<connectionMode>manual</connectionMode>"));

    // F-12: WPA3SAE rejects non-ASCII characters:
    assert_eq!(
        build_profile_xml(
            "Lab5G",
            "4C61623547",
            "WPA3SAE",
            "AES",
            false,
            false,
            "中文密码123456"
        )
        .err()
        .unwrap()
        .kind,
        "invalidPassphrase"
    );

    // R-01: when opcode 19 returns empty (ERROR_NOT_SUPPORTED on Realtek Wi-Fi 6), fallback reads word 144 of 151-word WLAN_CONNECTION_ATTRIBUTES:
    let link = sample_passive(
        |op| match op {
            4 => Ok(vec![1, 0, 1, 1]),
            7 => {
                let mut data = vec![0u32; 151];
                data[0] = 1;
                data[2] = u32::from(b'A');
                data[130] = 1;
                data[131] = u32::from(b'A');
                data[144] = 96;
                Ok(data)
            }
            19 => Ok(vec![]),
            _ => panic!("unexpected opcode {op}"),
        },
        || Ok(Default::default()),
    )
    .unwrap();
    assert_eq!(link.state, Connected);
    assert_eq!(link.quality, Some(96));
}

#[test]
fn scan_cache_retains_recent_5g_signals_within_35s_ttl_and_clears_on_reload() {
    use super::profiles::build_named_profile_xml;
    use suwifi_core::plan::{NearbyNetwork, NearbySecurity};

    let mut cache = ScanCache::default();
    let t0 = Instant::now();
    let gen = cache.generation();
    assert!(cache.begin(ID, true, t0).is_none());

    let nearby_a = NearbyNetwork {
        ssid: "CAD330B-S1".into(),
        ssid_hex: "434144333330422D5331".into(),
        auth: "WPA2PSK".into(),
        cipher: "AES".into(),
        security: NearbySecurity::Personal,
        quality: 100,
        connectable: true,
    };
    let s1 = cache.store_for_generation_at(
        gen,
        ID,
        t0,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("CAD330B-C".into(), 100)]),
            nearby: vec![nearby_a],
        },
        t0,
    );
    assert_eq!(s1.quality.get("CAD330B-C"), Some(&100));
    assert_eq!(s1.nearby.len(), 1);

    // 12s later: partial off-channel sweep sees CAD330B-T (62%) and CAD330B-S1_5G (92%) but misses CAD330B-C and CAD330B-S1:
    let t1 = t0 + Duration::from_secs(12);
    assert!(cache.begin(ID, true, t1).is_none());
    let s2 = cache.store_for_generation_at(
        gen,
        ID,
        t1,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("CAD330B-T".into(), 62), ("CAD330B-S1_5G".into(), 92)]),
            nearby: Vec::new(),
        },
        t1,
    );
    assert_eq!(s2.quality.get("CAD330B-C"), Some(&100));
    assert_eq!(s2.quality.get("CAD330B-T"), Some(&62));
    assert_eq!(s2.quality.get("CAD330B-S1_5G"), Some(&92));
    assert_eq!(s2.nearby.len(), 1);
    assert_eq!(s2.nearby[0].ssid, "CAD330B-S1");

    // 15s later: user updates CAD330B-S1 in Windows WLAN flyout so CAD330B-S1 binds into quality -> immediately evicted from nearby:
    let t_bound = t0 + Duration::from_secs(15);
    let s_bound = cache.store_passive_for_generation_at(
        gen,
        ID,
        ScanResult {
            state: ScanState::Cached,
            quality: HashMap::from([("CAD330B-S1".into(), 100)]),
            nearby: Vec::new(),
        },
        t_bound,
    );
    assert_eq!(s_bound.quality.get("CAD330B-S1"), Some(&100));
    assert!(s_bound.nearby.is_empty());

    // 50s after t0 (38s after t1): CAD330B-C (age 50s > 35s) and CAD330B-T (age 38s > 35s) both expire cleanly:
    let t2 = t0 + Duration::from_secs(50);
    let s3 = cache.store_passive_for_generation_at(
        gen,
        ID,
        ScanResult {
            state: ScanState::Cached,
            quality: HashMap::from([("CAD330BS2".into(), 96)]),
            nearby: Vec::new(),
        },
        t2,
    );
    assert_eq!(s3.quality.get("CAD330B-C"), None);
    assert_eq!(s3.quality.get("CAD330B-T"), None);
    assert_eq!(s3.quality.get("CAD330BS2"), Some(&96));
    assert!(s3.nearby.is_empty());

    // Reload wipes recent memory immediately:
    cache.invalidate_for_reload();
    let post = cache.store_passive_for_generation_at(
        cache.generation(),
        ID,
        ScanResult {
            state: ScanState::Cached,
            quality: HashMap::new(),
            nearby: Vec::new(),
        },
        t2 + Duration::from_secs(1),
    );
    assert!(post.quality.is_empty());

    // Overwrite XML preserves distinct profile_name vs ssid_name:
    let spec = super::profiles::NewWifiProfile {
        ssid_hex: "434144333330422D5331".into(),
        auth: "WPA2PSK".into(),
        cipher: "AES".into(),
        allow_open: false,
        auto_connect: true,
        overwrite_profile_name: Some("CAD330B-S1 (Legacy)".into()),
    };
    let xml = build_named_profile_xml(
        "CAD330B-S1 (Legacy)",
        "CAD330B-S1",
        &spec,
        "UpdatedPass2026!",
    )
    .unwrap();
    assert!(xml.as_str().contains("<name>CAD330B-S1 (Legacy)</name>"));
    assert!(xml.as_str().contains("<name>CAD330B-S1</name>"));
}

#[test]
fn delete_profile_validates_names_maps_win32_codes_and_clears_scan_cache() {
    use suwifi_core::plan::{NearbyNetwork, NearbySecurity};

    #[derive(Default)]
    struct DeleteFixture {
        calls: Cell<u32>,
        next_code: Cell<u32>,
        last_name: std::cell::RefCell<String>,
    }

    unsafe extern "system" fn fake_delete(
        h: HANDLE,
        id: *const GUID,
        name: *const u16,
        _: Reserved,
    ) -> u32 {
        let f = unsafe { &*h.cast::<DeleteFixture>() };
        assert_eq!(super::uuid(unsafe { *id }), ID);
        let mut len = 0usize;
        while unsafe { *name.add(len) } != 0 {
            len += 1;
        }
        let slice = unsafe { std::slice::from_raw_parts(name, len) };
        *f.last_name.borrow_mut() = String::from_utf16(slice).unwrap();
        f.calls.set(f.calls.get() + 1);
        f.next_code.get()
    }
    unsafe extern "system" fn noop_close(_: HANDLE, _: Reserved) -> u32 {
        0
    }

    let fixture = DeleteFixture::default();
    let mut api = Api::fake();
    api.delete_profile = fake_delete;
    api.close = noop_close;
    let mut client = WlanClient {
        handle: Some(WlanHandle {
            raw: std::ptr::from_ref(&fixture).cast_mut().cast(),
            api,
            invalid: Cell::new(false),
        }),
        ..Default::default()
    };
    let cancel = CancelToken::new();

    for invalid in ["", "   ", "bad\0name", &"无线".repeat(129)] {
        let err = client.delete_profile(ID, invalid, &cancel).unwrap_err();
        assert_eq!(err.kind, "invalidProfile");
        assert_eq!(err.field, Some("profileName"));
    }
    assert_eq!(fixture.calls.get(), 0);

    fixture.next_code.set(0);
    assert_eq!(client.delete_profile(ID, "Office-24G", &cancel), Ok(true));
    assert_eq!(fixture.calls.get(), 1);
    assert_eq!(&*fixture.last_name.borrow(), "Office-24G");

    for missing_code in [2u32, 1168u32] {
        fixture.next_code.set(missing_code);
        assert_eq!(client.delete_profile(ID, "Gone-Net", &cancel), Ok(false));
    }

    fixture.next_code.set(5);
    let denied = client.delete_profile(ID, "Corp-GPO", &cancel).unwrap_err();
    assert_eq!(denied.kind, "accessDenied");
    assert_eq!(denied.win32_code, Some(5));

    let mut cache = ScanCache::default();
    let t0 = Instant::now();
    let gen0 = cache.generation();
    assert!(cache.begin(ID, true, t0).is_none());
    cache.store_for_generation_at(
        gen0,
        ID,
        t0,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("Office-24G".into(), 88), ("Studio-Lab".into(), 94)]),
            nearby: Vec::new(),
        },
        t0,
    );
    // Forgetting Office-24G clears its 35s recent_quality retention AND unthrottles immediate rescan:
    cache.forget_saved(ID, "Office-24G");
    let t1 = t0 + Duration::from_secs(1);
    assert!(cache.begin(ID, true, t1).is_none());
    let gen1 = cache.generation();
    let post = cache.store_for_generation_at(
        gen1,
        ID,
        t1,
        ScanResult {
            state: ScanState::Fresh,
            quality: HashMap::from([("Studio-Lab".into(), 94)]),
            nearby: vec![NearbyNetwork {
                ssid: "Office-24G".into(),
                ssid_hex: "4F66666963652D323447".into(),
                auth: "WPA2PSK".into(),
                cipher: "AES".into(),
                security: NearbySecurity::Personal,
                quality: 86,
                connectable: true,
            }],
        },
        t1,
    );
    assert_eq!(post.quality.get("Office-24G"), None);
    assert_eq!(post.quality.get("Studio-Lab"), Some(&94));
    assert_eq!(post.nearby.len(), 1);
    assert_eq!(post.nearby[0].ssid, "Office-24G");
}
