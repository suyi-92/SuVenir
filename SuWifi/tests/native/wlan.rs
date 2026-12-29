use super::{
    adapters::match_interfaces,
    association::profile_name,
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
    policy::allowed,
    settings::{Candidate, Settings},
};
use uuid::Uuid;
use windows_sys::{
    core::GUID,
    Win32::{Foundation::HANDLE, NetworkManagement::WiFi::*},
};

const ID: Uuid = Uuid::from_u128(0x12345678123456781234123412345678);
type Reserved = *const c_void;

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

#[test]
fn wlan_fake_api_reauthorizes_never_requests_plaintext_and_unregisters_on_exit() {
    let xml = concat!(
        "<WLANProfile><SSID><hex>41</hex></SSID><authEncryption>",
        "<authentication>OWE</authentication><encryption>AES</encryption>",
        "</authEncryption></WLANProfile>"
    );
    let mut f = Fixture {
        xml: xml.encode_utf16().chain([0]).collect(),
        ..Default::default()
    };
    f.list.dwNumberOfItems = 1;
    f.list.ProfileInfo[0].strProfileName[0] = 65;
    f.access.set(0x20021);
    let mut api = Api::fake();
    api.profile = profile;
    api.profiles = profiles;
    api.connect = connect;
    api.scan = scan;
    api.register = register;
    api.networks = networks;
    api.close = close;
    let handle = WlanHandle {
        raw: std::ptr::from_ref(&f).cast_mut().cast(),
        api,
        invalid: Cell::new(false),
    };
    let mut client = WlanClient {
        handle: Some(handle),
        ..Default::default()
    };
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
