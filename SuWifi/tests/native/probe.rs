use std::{
    io,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use suwifi_core::{
    clock::CancelToken,
    error::CoreError,
    probe::{
        address::{private_ip, usable, Addresses, DnsRoute, Source},
        dns_wire::{tcp_query, Answer, Question},
        http::{head, StatusReader},
        transport::{Budget, ProbeTransport},
        Probe, ProbeMode,
    },
    settings::{AddressFamilyPolicy, ProbePreset, ProbeProtocol, ProbeTarget, Settings},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::{sleep, Instant},
};

fn ip(s: &str) -> IpAddr {
    s.parse().unwrap()
}
fn addr(s: &str) -> SocketAddr {
    SocketAddr::new(ip(s), 0)
}
fn addresses(src: &[&str], dns: &[&str]) -> Addresses {
    Addresses {
        sources: src
            .iter()
            .map(|s| Source {
                index: if ip(s).is_ipv4() { 7 } else { 11 },
                address: addr(s),
            })
            .collect(),
        dns: dns.iter().map(|s| addr(s)).collect(),
        gateways: vec![],
    }
}

fn answer(q: &[u8], ips: &[IpAddr]) -> Vec<u8> {
    let mut p = q.to_vec();
    p[2] = 0x81;
    p[3] = 0x80;
    p[7] = ips.len() as u8;
    for ip in ips {
        let (kind, data) = match ip {
            IpAddr::V4(v) => (1, v.octets().to_vec()),
            IpAddr::V6(v) => (28, v.octets().to_vec()),
        };
        p.extend([192, 12, 0, kind, 0, 1, 0, 0, 0, 60, 0, data.len() as u8]);
        p.extend(data);
    }
    p
}

#[test]
fn probe_usable_addresses_and_fake_ip_compatibility() {
    for s in [
        "0.1.2.3",
        "224.0.0.1",
        "255.255.255.255",
        "127.0.0.1",
        "169.254.0.1",
        "::",
        "::1",
        "::ffff:10.0.0.1",
        "fe80::1",
        "ff02::1",
    ] {
        assert!(!usable(ip(s), false));
    }
    for s in ["198.18.0.1", "198.19.255.254"] {
        assert!(usable(ip(s), false));
        assert!(!usable(ip(s), true));
        assert!(addresses(&[s], &[]).sources_for(true, false).is_empty());
    }
    for s in [
        "192.168.0.1",
        "10.1.1.1",
        "172.31.255.255",
        "fc00::1",
        "fdff::1",
    ] {
        assert!(private_ip(ip(s)));
    }
    for s in ["172.32.0.1", "198.20.0.1", "2001:db8::1"] {
        assert!(!private_ip(ip(s)) && usable(ip(s), true));
    }
}

#[test]
fn probe_dns_strict_echo_headers_lengths_and_pointers() {
    for dst in [ip("192.0.2.20"), ip("2001:db8::20")] {
        let q = Question::new("wlan.example", dst.is_ipv4()).unwrap();
        let len = q.bytes().len();
        let packet = answer(q.bytes(), &[dst]);
        assert_eq!(q.parse(&packet), Some(Answer::Addresses(vec![dst])));
        for i in 0..packet.len() {
            assert!(q.parse(&packet[..i]).is_none());
        }
        for (at, xor) in [
            (0, 1),
            (2, 128),
            (2, 8),
            (3, 1),
            (5, 1),
            (13, 1),
            (len - 3, 1),
            (len - 1, 1),
            (len + 11, 1),
        ] {
            let mut p = packet.clone();
            p[at] ^= xor;
            assert!(q.parse(&p).is_none());
        }
        for offset in [0, 11, 13, len as u8, 255] {
            let mut p = packet.clone();
            p[len + 1] = offset;
            assert!(q.parse(&p).is_none());
        }
        let mut p = packet.clone();
        p[2] |= 2;
        assert_eq!(q.parse(&p), Some(Answer::Truncated));
        p[13] ^= 1;
        assert!(q.parse(&p).is_none());
        let mut p = packet.clone();
        p[8] = 2;
        assert!(q.parse(&p).is_none());
        let mut p = packet;
        p.resize(65536, 0);
        assert!(q.parse(&p).is_none());
    }
}

#[test]
fn authority_names_are_valid_glue_pointers_but_glue_is_not_an_answer() {
    let q = Question::new("wlan.example", true).unwrap();
    let dst = ip("192.0.2.20");
    for kind in [2, 5, 6, 12, 15, 33, 39] {
        let mut packet = answer(q.bytes(), &[dst]);
        packet[9] = 1;
        packet[11] = 1;
        packet.extend([192, 17, 0, kind, 0, 1, 0, 0, 0, 60, 0, 0]);
        let start = packet.len();
        match kind {
            15 => packet.extend([0, 1]),
            33 => packet.extend([0, 1, 0, 2, 0, 3]),
            _ => {}
        }
        let name = packet.len();
        packet.extend(b"\x03ns1\x07example\0");
        if kind == 6 {
            packet.extend([192, name as u8]);
            packet.extend([0; 20]);
        }
        packet[start - 1] = (packet.len() - start) as u8;
        let glue = packet.len();
        packet.extend([
            192, name as u8, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 53,
        ]);
        assert_eq!(q.parse(&packet), Some(Answer::Addresses(vec![dst])));
        packet[glue + 1] += 1;
        assert_eq!(q.parse(&packet), None);
        packet[glue + 1] -= 1;
        packet[start - 1] -= 1;
        assert_eq!(q.parse(&packet), None);
    }
}

#[test]
fn probe_dns_accepts_only_final_cname_owner() {
    for dst in [ip("192.0.2.20"), ip("2001:db8::20")] {
        let q = Question::new("wlan.example", dst.is_ipv4()).unwrap();
        let len = q.bytes().len();
        let mut packet = answer(q.bytes(), &[]);
        packet[7] = 2;
        packet.extend([192, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, 4, 1, b'x', 192, 17]);
        let pos = packet.len();
        packet.extend_from_slice(&answer(q.bytes(), &[dst])[len..]);
        packet[pos + 1] = (len + 12) as u8;
        assert_eq!(q.parse(&packet), Some(Answer::Addresses(vec![dst])));
        packet[pos + 1] = 12;
        assert_eq!(q.parse(&packet), Some(Answer::Addresses(vec![])));
        packet[len + 11] = 3;
        assert!(q.parse(&packet).is_none());
    }
}

#[test]
fn probe_dns_bounds_cname_and_compression_hops() {
    let q = Question::new("a.example", true).unwrap();
    for chain in [false, true] {
        for count in [16, 17] {
            let mut p = answer(q.bytes(), &[]);
            p[7] = count + 1;
            let mut previous = 12u16;
            for i in 0..count {
                if chain {
                    p.extend([
                        1,
                        b'a' + i,
                        192,
                        14,
                        0,
                        5,
                        0,
                        1,
                        0,
                        0,
                        0,
                        0,
                        0,
                        4,
                        1,
                        b'b' + i,
                        192,
                        14,
                    ]);
                } else {
                    let offset = p.len() as u16;
                    p.extend((0xc000 | previous).to_be_bytes());
                    previous = offset;
                    p.extend([0, 16, 0, 1, 0, 0, 0, 0, 0, 0]);
                }
            }
            if chain {
                p.extend([1, b'a' + count, 192, 14]);
            } else {
                p.extend([192, 12]);
            }
            p.extend([0, 1, 0, 1, 0, 0, 0, 0, 0, 4, 192, 0, 2, 1]);
            assert_eq!(q.parse(&p).is_some(), count == 16);
        }
    }
}

#[tokio::test]
async fn probe_dns_tcp_frame_handles_single_byte_reads() {
    let (mut client, mut peer) = tokio::io::duplex(1);
    let q = Question::new("wlan.example", true).unwrap();
    let response = vec![42; 513];
    let server = async {
        let mut wire = vec![0; q.bytes().len() + 2];
        peer.read_exact(&mut wire).await.unwrap();
        assert_eq!(wire[..2], (q.bytes().len() as u16).to_be_bytes());
        assert_eq!(&wire[2..], q.bytes());
        peer.write_all(&[2, 1]).await.unwrap();
        peer.write_all(&response).await.unwrap();
    };
    let (result, ()) = tokio::join!(tcp_query(&mut client, q.bytes()), server);
    assert_eq!(result.unwrap(), response);
}

fn http_status(wire: &str) -> io::Result<Option<u32>> {
    let mut reader = StatusReader::default();
    for b in wire.bytes() {
        if let Some(status) = reader.feed(&[b])? {
            return Ok(Some(status));
        }
    }
    Ok(None)
}

#[test]
fn probe_n15_n16_n17_head_and_split_status() {
    let mut t = ProbeTarget::tls("192.0.2.21");
    t.change_protocol(ProbeProtocol::Https);
    t.sni_host = Some("Status.Example.".into());
    t.port = 8443;
    t.path = Some("/generate_204?x=1".into());
    assert_eq!(head(&t).unwrap(),b"HEAD /generate_204?x=1 HTTP/1.1\r\nHost: status.example:8443\r\nConnection: close\r\n\r\n");
    assert!(!t.accepts(http_status("HTTP/1.1 200 OK\r\n").unwrap().unwrap()));
    t.port = 443;
    t.path = Some("/generate_204".into());
    assert!(!String::from_utf8(head(&t).unwrap())
        .unwrap()
        .contains(":443"));
    let hints = "HTTP/1.1 103 Early Hints\r\nLink: </test>\r\n\r\n";
    let wire = hints.repeat(3) + "HTTP/1.0 204 No Content\r\n";
    assert!(t.accepts(http_status(&wire).unwrap().unwrap()));
    t.expected_status = 302;
    assert!(t.accepts(
        http_status("HTTP/1.1 302 Found\r\nLocation: /next\r\n\r\nHTTP/1.1 200 OK\r\n")
            .unwrap()
            .unwrap()
    ));
    assert!(!t.accepts(204));
    assert!(http_status(&(hints.to_owned() + &wire)).is_err());
    assert!(http_status(&"X".repeat(8192)).is_err());
    for bad in [
        "HTTP/1.1 200\n",
        "HTTP/1.1 2000\r\n",
        "HTTP/2 200 OK\r\n",
        "HTTP/1.1 +20\r\n",
        "HTTP/1.1 204\rx\r\n",
    ] {
        assert!(http_status(bad).is_err());
    }
    assert_eq!(http_status("HTTP/1.1 204\r").unwrap(), None);
}

#[derive(Default)]
struct Calls {
    queries: Vec<(DnsRoute, Vec<u8>, bool, u64)>,
    connects: Vec<(String, Source, IpAddr, u64, CancelToken)>,
    lookups: usize,
    released: bool,
}

#[derive(Clone)]
struct FakeTransport {
    data: Addresses,
    calls: Arc<(Mutex<Calls>, Condvar)>,
    start: Instant,
    hangs: usize,
    truncate: bool,
    dirty: bool,
    block_lookup: bool,
    addresses: Vec<IpAddr>,
    source_cost: u64,
    pending_v4: bool,
    connect_cost: u64,
    win: usize,
}
impl FakeTransport {
    fn new(data: Addresses) -> Self {
        Self {
            data,
            calls: Arc::default(),
            start: Instant::now(),
            hangs: 0,
            truncate: false,
            dirty: false,
            block_lookup: false,
            addresses: vec![],
            source_cost: 0,
            pending_v4: false,
            connect_cost: 0,
            win: 1,
        }
    }
    fn calls(&self) -> std::sync::MutexGuard<'_, Calls> {
        self.calls.0.lock().unwrap()
    }
    async fn check(&self, cfg: &Settings, ms: u32) -> bool {
        Probe::default()
            .check(cfg, ProbeMode::Normal, ms, self, &CancelToken::new())
            .await
            .unwrap()
            .online
    }
}

impl ProbeTransport for FakeTransport {
    async fn sources(&self, _: &str, _: &Budget) -> Result<Addresses, CoreError> {
        if self.source_cost > 0 {
            sleep(Duration::from_millis(self.source_cost)).await;
        }
        Ok(self.data.clone())
    }

    async fn query_dns(
        &self,
        route: DnsRoute,
        q: &[u8],
        tcp: bool,
        budget: &Budget,
    ) -> io::Result<Vec<u8>> {
        let n = {
            let mut calls = self.calls();
            calls
                .queries
                .push((route, q.to_owned(), tcp, budget.remaining()));
            calls.queries.len()
        };
        if n <= self.hangs {
            std::future::pending::<()>().await;
        }
        let v4 = q[q.len() - 3] == 1;
        let ips = if self.dirty {
            vec![ip("198.18.1.2")]
        } else if !self.addresses.is_empty() {
            self.addresses.clone()
        } else if v4 {
            vec![ip("192.0.2.20")]
        } else {
            vec![ip("2001:db8::20")]
        };
        let mut p = answer(q, &ips);
        if self.truncate && !tcp {
            p[2] |= 2;
        }
        Ok(p)
    }

    fn system_lookup(&self, _: &str) -> io::Result<Vec<IpAddr>> {
        let mut c = self.calls();
        c.lookups += 1;
        if self.block_lookup {
            let _wait = self
                .calls
                .1
                .wait_timeout_while(c, Duration::from_secs(5), |c| !c.released)
                .unwrap();
        }
        Ok(self.addresses.clone())
    }

    async fn connect_target(
        &self,
        target: &ProbeTarget,
        source: Source,
        dst: IpAddr,
        budget: &Budget,
    ) -> io::Result<u32> {
        let n = {
            let mut calls = self.calls();
            calls.connects.push((
                target.host.clone(),
                source,
                dst,
                self.start.elapsed().as_millis() as u64,
                budget.cancel.clone(),
            ));
            calls.connects.len()
        };
        if self.pending_v4 && dst.is_ipv4() {
            std::future::pending::<()>().await;
        }
        if self.connect_cost > 0 {
            sleep(Duration::from_millis(self.connect_cost)).await;
        }
        Ok(if n >= self.win || target.protocol == ProbeProtocol::Tcp {
            200
        } else {
            0
        })
    }
}

fn cfg() -> Settings {
    Settings {
        preset: ProbePreset::Custom,
        targets: vec![ProbeTarget::tls("wlan.example")],
        family: AddressFamilyPolicy::IPv4Only,
        ..Default::default()
    }
}

#[tokio::test(start_paused = true)]
async fn probe_n13_n14_mixed_lan_cannot_mask_failure() {
    let mut f = FakeTransport::new(addresses(&["192.0.2.1"], &["192.0.2.53"]));
    f.win = 99;
    let mut s = cfg();
    let mut lan = ProbeTarget::tls("10.1.2.3");
    lan.change_protocol(ProbeProtocol::Tcp);
    s.targets.push(lan);
    assert!(!f.check(&s, 4000).await);
    assert_eq!(f.calls().connects.len(), 1);
    assert!(
        Probe::default()
            .check(&s, ProbeMode::LanOnly, 800, &f, &CancelToken::new())
            .await
            .unwrap()
            .online
    );
    s.targets.remove(0);
    assert!(f.check(&s, 4000).await);
    s.targets[0].host = "lan.example".into();
    assert!(!f.check(&s, 4000).await);
    assert_eq!(f.calls().connects.len(), 3);
}

#[tokio::test(start_paused = true)]
async fn probe_n18_cross_family_routes_both_directions() {
    for v4 in [true, false] {
        let mut s = cfg();
        if !v4 {
            s.family = AddressFamilyPolicy::IPv6Only;
        }
        let f = FakeTransport::new(addresses(
            &["192.0.2.1", "2001:db8::1"],
            &[if v4 { "2001:db8::53" } else { "192.0.2.53" }],
        ));
        assert!(f.check(&s, 4000).await);
        let c = f.calls();
        assert_eq!(c.queries.len(), 1);
        let (route, q, _, _) = &c.queries[0];
        assert_ne!(route.server.is_ipv4(), v4);
        assert_eq!(route.server.port(), 53);
        assert_eq!(q[q.len() - 3], if v4 { 1 } else { 28 });
        assert_eq!(c.connects[0].2.is_ipv4(), v4);
        assert_eq!(c.lookups, 0);
    }
}

#[tokio::test(start_paused = true)]
async fn probe_n19_n20_scoped_dns_only_on_same_link_local_interface() {
    let mut data = addresses(&["192.0.2.1", "fe80::25", "2001:db8::25"], &["fe80::53"]);
    data.dns.insert(0, "[fe80::53%12]:0".parse().unwrap());
    let f = FakeTransport::new(data.clone());
    assert!(f.check(&cfg(), 800).await);
    let route = f.calls().queries[0].0;
    assert_eq!(route.source.address, "[fe80::25%11]:0".parse().unwrap());
    assert_eq!(route.server, "[fe80::53%11]:53".parse().unwrap());
    data.sources[1].address = "[fe80::25%12]:0".parse().unwrap();
    assert_eq!(data.dns_routes().len(), 1);
    assert_eq!(data.dns_routes()[0].source.address, addr("2001:db8::25"));
    data.sources[1].address = "[fe80::25%11]:0".parse().unwrap();
    data.dns.pop();
    assert!(data.dns_routes().is_empty());
}

#[test]
fn link_local_dns_prefers_local_then_two_at_most_on_the_same_interface() {
    let mut data = addresses(
        &[
            "2001:db8::1",
            "2001:db8::2",
            "fe80::1",
            "2001:db8::3",
            "2001:db8::4",
        ],
        &[],
    );
    data.dns.push("[fe80::53%11]:0".parse().unwrap());
    data.sources[0].index = 12;
    data.sources[1].index = 12;
    let ips = |a: &Addresses| {
        a.dns_routes()
            .into_iter()
            .map(|r| r.source.address.ip())
            .collect::<Vec<_>>()
    };
    assert_eq!(ips(&data), [ip("fe80::1"), ip("2001:db8::3")]);
    assert!(data
        .sources_for(false, false)
        .iter()
        .all(|s| usable(s.address.ip(), true)));
    data.sources.remove(2);
    assert_eq!(ips(&data), [ip("2001:db8::3"), ip("2001:db8::4")]);
}

fn eight() -> FakeTransport {
    FakeTransport::new(addresses(
        &["192.0.2.1", "192.0.2.2", "2001:db8::1", "2001:db8::2"],
        &["192.0.2.53", "192.0.2.54", "2001:db8::53", "2001:db8::54"],
    ))
}

#[tokio::test(start_paused = true)]
async fn probe_n21_eighth_route_wins_inside_800ms() {
    let mut f = eight();
    f.hangs = 7;
    assert!(f.check(&cfg(), 800).await);
    let calls = f.calls();
    assert_eq!(calls.queries.len(), 8);
    for (i, (route, _, _, _)) in calls.queries.iter().enumerate() {
        assert_eq!(route.server.is_ipv4(), i % 2 == 0);
    }
    assert_eq!(
        calls.queries.iter().map(|q| q.3).collect::<Vec<_>>(),
        [81, 82, 85, 88, 93, 99, 109, 131]
    );
    assert_eq!(calls.connects[0].3, 637);
}

#[tokio::test(start_paused = true)]
async fn probe_n22_bound_failures_and_dirty_dns_never_use_system() {
    for timeout in [true, false] {
        let mut f = eight();
        f.hangs = if timeout { 8 } else { 0 };
        f.dirty = true;
        assert!(!f.check(&cfg(), 800).await);
        let calls = f.calls();
        assert_eq!(calls.queries.len(), 8);
        assert_eq!(calls.lookups, 0);
        assert!(calls.connects.is_empty());
    }
}

#[tokio::test]
async fn probe_n23_blocked_resolvers_keep_permits_until_actual_return() {
    let mut f = FakeTransport::new(addresses(&["192.0.2.1", "2001:db8::1"], &[]));
    f.block_lookup = true;
    f.addresses = vec![ip("198.18.0.1"), ip("192.0.2.20")];
    let stop = CancelToken::new();
    let mut jobs = Vec::new();
    for _ in 0..6 {
        let transport = f.clone();
        let token = stop.clone();
        jobs.push(tokio::spawn(async move {
            Probe::default()
                .check(&cfg(), ProbeMode::Normal, 4000, &transport, &token)
                .await
        }));
    }
    tokio::time::timeout(Duration::from_secs(2), async {
        while f.calls().lookups < 4 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    stop.cancel();
    for job in jobs {
        assert_eq!(job.await.unwrap().unwrap_err().kind, "cancelled");
    }
    assert!(!f.check(&cfg(), 20).await);
    {
        let mut c = f.calls();
        c.released = true;
        f.calls.1.notify_all();
        assert_eq!(c.lookups, 4);
        assert!(c.connects.is_empty());
    }
    let mut s = cfg();
    s.family = AddressFamilyPolicy::Any;
    assert!(f.check(&s, 2000).await);
    let c = f.calls();
    assert_eq!(c.lookups, 5);
    assert_eq!(c.connects.len(), 1);
    assert_eq!(c.connects[0].2, ip("192.0.2.20"));
}

#[tokio::test(start_paused = true)]
async fn probe_tc_reuses_question_route_and_deadline() {
    let mut f = eight();
    f.truncate = true;
    assert!(f.check(&cfg(), 800).await);
    let c = f.calls();
    assert_eq!(c.queries.len(), 2);
    let (route, wire, tcp, ms) = &c.queries[0];
    assert!(!tcp);
    assert_eq!(c.queries[1], (*route, wire.clone(), true, *ms));
}

#[tokio::test(start_paused = true)]
async fn probe_dual_stack_child_cancellation_keeps_winner_and_caller() {
    let mut f = eight();
    f.pending_v4 = true;
    let mut s = cfg();
    s.family = AddressFamilyPolicy::Any;
    let outer = CancelToken::new();
    let result = Probe::default()
        .check(&s, ProbeMode::Normal, 4000, &f, &outer)
        .await
        .unwrap();
    assert!(result.online && result.detail.contains("IPv6"));
    assert!(!outer.is_cancelled());
    let c = f.calls();
    assert_eq!(c.connects.len(), 2);
    assert!(c.connects[0].4.is_cancelled());
}

#[tokio::test(start_paused = true)]
async fn probe_two_by_two_and_site_stagger_and_rotation() {
    let mut f = FakeTransport::new(addresses(
        &["192.0.2.1", "192.0.2.1", "192.0.2.2", "192.0.2.3"],
        &["192.0.2.53"],
    ));
    f.addresses = ["192.0.2.10", "192.0.2.10", "192.0.2.11", "192.0.2.12"]
        .map(ip)
        .into();
    f.win = 5;
    assert!(!f.check(&cfg(), 4000).await);
    {
        let c = f.calls();
        assert_eq!(
            c.connects.iter().map(|p| p.3).collect::<Vec<_>>(),
            [0, 120, 240, 360]
        );
        assert_eq!(c.connects[3].1.address, addr("192.0.2.2"));
        assert_eq!(c.connects[3].2, ip("192.0.2.11"));
    }
    let mut s = cfg();
    s.targets.push(ProbeTarget::tls("second.example"));
    let p = Probe::default();
    for ms in [800, 4000] {
        let mut f = FakeTransport::new(addresses(&["192.0.2.1"], &["192.0.2.53"]));
        f.win = 2;
        assert!(
            p.check(&s, ProbeMode::Normal, ms, &f, &CancelToken::new())
                .await
                .unwrap()
                .online
        );
        let c = f.calls();
        assert_eq!(
            c.connects[0].0,
            if ms == 800 {
                "wlan.example"
            } else {
                "second.example"
            }
        );
        assert_eq!(c.connects[1].3, if ms == 800 { 200 } else { 500 });
    }
}

#[tokio::test(start_paused = true)]
async fn probe_total_deadline_includes_sources_connect_and_direct_skips_dns() {
    let mut f = eight();
    f.source_cost = 5000;
    assert!(!f.check(&cfg(), 6000).await);
    assert_eq!(f.start.elapsed().as_millis(), 4000);
    assert!(f.calls().queries.is_empty());
    f.source_cost = 100;
    f.connect_cost = 801;
    let mut s = cfg();
    s.targets[0].host = "198.18.0.1".into();
    s.targets[0].sni_host = Some("status.example".into());
    assert!(!f.check(&s, 800).await);
    assert_eq!(f.start.elapsed().as_millis(), 4800);
    f.connect_cost = 10;
    assert!(f.check(&s, 800).await);
    assert!(f.calls().queries.is_empty());
    assert_eq!(f.calls().lookups, 0);
}
