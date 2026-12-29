use std::{
    net::{Ipv4Addr, SocketAddr, SocketAddrV6},
    ptr::{null, null_mut},
    sync::mpsc,
    time::{Duration, Instant},
};
use suwifi_core::{
    clock::CancelToken,
    probe::address::{link_local, scoped, usable, Addresses},
};
use tokio::sync::Semaphore;
use windows_sys::Win32::{
    Foundation::{HANDLE, INVALID_HANDLE_VALUE},
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{AF_INET6, SOCKADDR_IN6},
};

pub(crate) fn pairs(addresses: &Addresses) -> Vec<(SocketAddr, SocketAddr)> {
    let mut pairs = Vec::new();
    for v4 in [true, false] {
        let sources = addresses.sources_for(v4, false);
        let Some(first) = sources.first() else {
            continue;
        };
        let mut seen = Vec::new();
        for &addr in &addresses.gateways {
            if addr.is_ipv4() != v4
                || !(usable(addr.ip(), true) || link_local(addr))
                || addresses
                    .sources
                    .iter()
                    .any(|s| s.address.ip() == addr.ip())
            {
                continue;
            }
            let Some(gateway) = scoped(addr, first.index) else {
                continue;
            };
            if seen.contains(&gateway.ip()) {
                continue;
            }
            seen.push(gateway.ip());
            for source in &sources {
                pairs.push((source.address, gateway));
            }
            if seen.len() == 2 {
                break;
            }
        }
    }
    pairs
}

fn v4(ip: &Ipv4Addr) -> u32 {
    u32::from_ne_bytes(ip.octets())
}

fn v6(addr: SocketAddrV6) -> SOCKADDR_IN6 {
    let mut raw = SOCKADDR_IN6 {
        sin6_family: AF_INET6,
        ..Default::default()
    };
    raw.sin6_addr.u.Byte = addr.ip().octets();
    raw.Anonymous.sin6_scope_id = addr.scope_id();
    raw
}

struct Icmp(HANDLE);
impl Drop for Icmp {
    fn drop(&mut self) {
        unsafe {
            IcmpCloseHandle(self.0);
        }
    }
}

fn echo(source: SocketAddr, gateway: SocketAddr, timeout: u32) -> bool {
    let raw = unsafe {
        if source.is_ipv4() {
            IcmpCreateFile()
        } else {
            Icmp6CreateFile()
        }
    };
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return false;
    }
    let handle = Icmp(raw);
    let request = [0u8];
    let mut reply = [0u64; 16];
    let output = reply.as_mut_ptr().cast();
    let data = request.as_ptr().cast();
    let count = unsafe {
        match (source, gateway) {
            (SocketAddr::V4(s), SocketAddr::V4(g)) => IcmpSendEcho2Ex(
                handle.0,
                null_mut(),
                None,
                null(),
                v4(s.ip()),
                v4(g.ip()),
                data,
                1,
                null(),
                output,
                128,
                timeout,
            ),
            (SocketAddr::V6(s), SocketAddr::V6(g)) => Icmp6SendEcho2(
                handle.0,
                null_mut(),
                None,
                null(),
                &v6(s),
                &v6(g),
                data,
                1,
                null(),
                output,
                128,
                timeout,
            ),
            _ => return false,
        }
    };
    count > 0 && echo_success(&reply, source.is_ipv4())
}

pub(crate) fn echo_success(reply: &[u64; 16], v4: bool) -> bool {
    let status = if v4 {
        std::mem::offset_of!(ICMP_ECHO_REPLY, Status)
    } else {
        std::mem::offset_of!(ICMPV6_ECHO_REPLY_LH, Status)
    };
    unsafe {
        reply
            .as_ptr()
            .byte_add(status)
            .cast::<u32>()
            .read_unaligned()
            == 0
    }
}

pub(crate) fn probe_gateway(
    source: SocketAddr,
    gateway: SocketAddr,
    arp: impl FnOnce(u32, u32, &mut [u8; 8], &mut u32) -> u32,
    echo: impl FnOnce(SocketAddr, SocketAddr) -> bool,
) -> bool {
    if let (SocketAddr::V4(s), SocketAddr::V4(g)) = (source, gateway) {
        let mut mac = [0; 8];
        let mut size = 8;
        if arp(v4(g.ip()), v4(s.ip()), &mut mac, &mut size) == 0
            && (6..=8).contains(&size)
            && mac[..size as usize].iter().any(|&b| b != 0)
        {
            return true;
        }
    }
    echo(source, gateway)
}

static SLOTS: Semaphore = Semaphore::const_new(2);

pub(crate) fn bounded(
    cancel: &CancelToken,
    ms: u32,
    operation: impl FnOnce(Instant, &CancelToken) -> bool + Send + 'static,
) -> bool {
    if cancel.is_cancelled() || ms == 0 {
        return false;
    }
    let Ok(slot) = SLOTS.try_acquire() else {
        return false;
    };
    let end = Instant::now() + Duration::from_millis(ms.min(250).into());
    let token = cancel.clone();
    let (tx, rx) = mpsc::channel();
    // SendARP has no timeout. Both its buffers and the permit stay on this worker.
    let worker = std::thread::Builder::new().spawn(move || {
        let result = !token.is_cancelled() && Instant::now() < end && operation(end, &token);
        drop(slot);
        let _ = tx.send(result);
    });
    if worker.is_err() {
        return false;
    }
    while !cancel.is_cancelled() && Instant::now() < end {
        match rx.recv_timeout(
            (end.saturating_duration_since(Instant::now())).min(Duration::from_millis(10)),
        ) {
            Ok(result) => return result && !cancel.is_cancelled() && Instant::now() < end,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => (),
        }
    }
    false
}

pub fn reachable(source: SocketAddr, gateway: SocketAddr, ms: u32, cancel: &CancelToken) -> bool {
    bounded(cancel, ms, move |end, token| {
        probe_gateway(
            source,
            gateway,
            |dst, src, mac, size| unsafe { SendARP(dst, src, mac.as_mut_ptr().cast(), size) },
            |s, g| {
                let ms = end.saturating_duration_since(Instant::now()).as_millis() as u32;
                ms > 0 && !token.is_cancelled() && echo(s, g, ms)
            },
        )
    })
}
