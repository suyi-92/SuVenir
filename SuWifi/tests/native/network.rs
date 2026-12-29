use super::{
    addresses::collect,
    bound_socket::option,
    gateway::{bounded, pairs, probe_gateway},
    schannel::{retain_extra, FLAGS},
};
use crate::wlan::association::sample;
use std::{
    cell::Cell,
    net::SocketAddr,
    sync::mpsc,
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    probe::address::{Addresses, Source},
    runtime::LinkState,
};
use windows_sys::Win32::{
    NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
    Networking::WinSock::*,
    Security::Authentication::Identity::*,
};

fn addr(s: &str) -> SocketAddr {
    SocketAddr::new(s.parse().unwrap(), 0)
}
fn fixture() -> Addresses {
    Addresses {
        sources: [
            "192.0.2.10",
            "192.0.2.11",
            "192.0.2.12",
            "2001:db8::10",
            "fe80::10",
        ]
        .into_iter()
        .map(|s| Source {
            index: 11,
            address: addr(s),
        })
        .collect(),
        gateways: [
            "192.0.2.10",
            "192.0.2.12",
            "224.0.0.1",
            "192.0.2.1",
            "192.0.2.1",
            "192.0.2.2",
            "192.0.2.3",
            "fe80::1",
        ]
        .map(addr)
        .into(),
        dns: vec![],
    }
}

#[test]
fn echo_status_uses_the_matching_windows_reply_layout() {
    use super::gateway::echo_success;
    let mut reply = [0u64; 16];
    assert!(echo_success(&reply, true) && echo_success(&reply, false));
    unsafe {
        (*reply.as_mut_ptr().cast::<ICMP_ECHO_REPLY>()).Status = 11010;
    }
    assert!(!echo_success(&reply, true) && echo_success(&reply, false));
    unsafe {
        (*reply.as_mut_ptr().cast::<ICMPV6_ECHO_REPLY_LH>()).Status = 11010;
    }
    assert!(!echo_success(&reply, false));
}

#[test]
fn network_preferred_up_interface_and_scoped_ipv6_dns() {
    let mut raw = SOCKADDR_IN {
        sin_family: AF_INET,
        ..Default::default()
    };
    raw.sin_addr.S_un.S_addr = u32::from_ne_bytes([192, 0, 2, 10]);
    let mut v6 = SOCKADDR_IN6 {
        sin6_family: AF_INET6,
        ..Default::default()
    };
    v6.sin6_addr.u.Byte = "fe80::53".parse::<std::net::Ipv6Addr>().unwrap().octets();
    let mut source = IP_ADAPTER_UNICAST_ADDRESS_LH {
        Address: SOCKET_ADDRESS {
            lpSockaddr: (&raw mut raw).cast(),
            iSockaddrLength: size_of::<SOCKADDR_IN>() as i32,
        },
        DadState: IpDadStatePreferred,
        ..Default::default()
    };
    let mut dns = IP_ADAPTER_DNS_SERVER_ADDRESS_XP {
        Address: SOCKET_ADDRESS {
            lpSockaddr: (&raw mut v6).cast(),
            iSockaddrLength: size_of::<SOCKADDR_IN6>() as i32,
        },
        ..Default::default()
    };
    let mut nic = IP_ADAPTER_ADDRESSES_LH {
        FirstUnicastAddress: &raw mut source,
        FirstDnsServerAddress: &raw mut dns,
        Ipv6IfIndex: 11,
        ..Default::default()
    };
    nic.Anonymous1.Anonymous.IfIndex = 7;
    assert!(unsafe { collect(&nic) }.sources.is_empty());
    nic.OperStatus = IfOperStatusUp;
    let data = unsafe { collect(&nic) };
    assert_eq!(
        data.sources,
        [Source {
            index: 7,
            address: addr("192.0.2.10")
        }]
    );
    assert_eq!(data.dns, ["[fe80::53%11]:0".parse::<SocketAddr>().unwrap()]);
    source.DadState = IpDadStateTentative;
    v6.Anonymous.sin6_scope_id = 12;
    nic.FirstUnicastAddress = &raw mut source;
    dns.Address.lpSockaddr = (&raw mut v6).cast();
    nic.FirstDnsServerAddress = &raw mut dns;
    let data = unsafe { collect(&nic) };
    assert!(data.sources.is_empty() && data.dns.is_empty());
}

#[test]
fn network_interface_option_byte_order_and_schannel_contract() {
    let index = 0x01020304u32;
    assert_eq!(option(true, index), (IPPROTO_IP, 31, [1, 2, 3, 4]));
    assert_eq!(
        option(false, index),
        (IPPROTO_IPV6, 31, index.to_ne_bytes())
    );
    assert_ne!(FLAGS & SCH_CRED_AUTO_CRED_VALIDATION, 0);
    assert_eq!(
        FLAGS & (SCH_CRED_MANUAL_CRED_VALIDATION | SCH_CRED_NO_SERVERNAME_CHECK),
        0
    );
    let mut pending = vec![1, 2, 3, 4, 5];
    let mut extra = SecBuffer {
        BufferType: SECBUFFER_EXTRA,
        cbBuffer: 2,
        ..Default::default()
    };
    retain_extra(&mut pending, &[extra]).unwrap();
    assert_eq!(pending, [4, 5]);
    extra.cbBuffer = 3;
    assert!(retain_extra(&mut pending, &[extra]).is_err());
}

#[test]
fn network_gateway_limits_and_link_local_scope() {
    let mut data = fixture();
    data.gateways.push("[fe80::2%12]:0".parse().unwrap());
    let paths = pairs(&data);
    assert_eq!(paths.len(), 5);
    assert_eq!(paths[3], (addr("192.0.2.11"), addr("192.0.2.2")));
    assert_eq!(
        paths[4],
        (addr("2001:db8::10"), "[fe80::1%11]:0".parse().unwrap())
    );
}

#[test]
fn network_gateway_mac_and_source_specific_echo() {
    let src = addr("192.0.2.10");
    let dst = addr("192.0.2.1");
    assert!(probe_gateway(
        src,
        dst,
        |d, s, mac, size| {
            assert_eq!(
                (d.to_ne_bytes(), s.to_ne_bytes()),
                ([192, 0, 2, 1], [192, 0, 2, 10])
            );
            assert_eq!(*size, 8);
            *size = 6;
            mac[0] = 2;
            0
        },
        |_, _| panic!()
    ));
    for (code, len, first) in [(0, 6, 0), (0, 5, 1), (50, 6, 1)] {
        let called = Cell::new(false);
        assert!(probe_gateway(
            src,
            dst,
            |_, _, mac, size| {
                *size = len;
                mac[0] = first;
                code
            },
            |s, d| {
                called.set(true);
                s == src && d == dst
            }
        ));
        assert!(called.get());
    }
    let src = addr("2001:db8::10");
    let dst = addr("2001:db8::1");
    assert!(probe_gateway(
        src,
        dst,
        |_, _, _, _| panic!(),
        |s, d| s == src && d == dst
    ));
}

#[test]
fn network_late_arp_never_reuses_buffers_or_permits() {
    let (entered, started) = mpsc::channel();
    let (done, finished) = mpsc::channel();
    let mut releases = Vec::new();
    let mut workers = Vec::new();
    for _ in 0..2 {
        let (tx, rx) = mpsc::channel();
        let (entered, done) = (entered.clone(), done.clone());
        let cancel = CancelToken::new();
        let stop = cancel.clone();
        let worker = std::thread::spawn(move || {
            bounded(&cancel, 250, move |_, _| {
                entered.send(()).unwrap();
                let _ = rx.recv_timeout(Duration::from_secs(3));
                done.send(()).unwrap();
                true
            })
        });
        started.recv_timeout(Duration::from_secs(2)).unwrap();
        stop.cancel();
        releases.push(tx);
        workers.push(worker);
    }
    for worker in workers {
        assert!(!worker.join().unwrap());
    }
    assert!(!bounded(&CancelToken::new(), 250, |_, _| panic!()));
    for tx in releases {
        tx.send(()).unwrap();
    }
    for _ in 0..2 {
        finished.recv_timeout(Duration::from_secs(2)).unwrap();
    }
}

#[test]
fn network_link_discards_association_changes_before_after_and_during_lan() {
    for change in 0..3 {
        let profile = Cell::new("A");
        let end = Instant::now() + Duration::from_millis(800);
        let state = sample(
            end,
            || Ok(Some(profile.get().into())),
            || {
                if change == 0 {
                    profile.set("B");
                }
                Ok(fixture())
            },
            |_, _, _| {
                if change == 1 {
                    profile.set("B");
                }
                change == 1
            },
            Some(&mut |_| {
                profile.set("B");
                true
            }),
        )
        .unwrap();
        assert_eq!(state, LinkState::default());
    }
    let state = sample(
        Instant::now(),
        || panic!(),
        || panic!(),
        |_, _, _| panic!(),
        None,
    )
    .unwrap();
    assert_eq!(state, LinkState::default());
}

#[test]
fn network_mixed_targets_reserve_half_for_lan_and_verify_gateways() {
    let mut attempts = 0;
    let state = sample(
        Instant::now() + Duration::from_millis(800),
        || Ok(Some("A".into())),
        || Ok(fixture()),
        |s, d, ms| {
            attempts += 1;
            assert!((1..=250).contains(&ms));
            s == addr("192.0.2.11") && d == addr("192.0.2.2")
        },
        None,
    )
    .unwrap();
    assert_eq!(attempts, 4);
    assert!(state.has_valid_ip && state.lan_reachable);
    let mut first = None;
    let state = sample(
        Instant::now() + Duration::from_millis(800),
        || Ok(Some("A".into())),
        || Ok(fixture()),
        |_, _, ms| {
            first.get_or_insert(ms);
            false
        },
        Some(&mut |ms| ms >= 400),
    )
    .unwrap();
    assert!(first.unwrap() <= 80);
    assert!(state.lan_reachable);
    let state = sample(
        Instant::now() + Duration::from_millis(800),
        || Ok(Some("A".into())),
        || Ok(fixture()),
        |_, _, _| false,
        None,
    )
    .unwrap();
    assert!(state.has_valid_ip && !state.lan_reachable);
}
