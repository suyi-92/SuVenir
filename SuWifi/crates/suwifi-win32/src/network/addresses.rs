use crate::error::{check, NativeResult};
use std::{
    ffi::CStr,
    net::{Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV6},
    ptr::null,
};
use suwifi_core::probe::address::{scoped, Addresses, Source};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_NO_DATA},
    NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
    Networking::WinSock::*,
};

pub(crate) unsafe fn wide_string(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe {
        let mut len = 0;
        while *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16(std::slice::from_raw_parts(ptr, len)).unwrap_or_default()
    }
}

unsafe fn address(raw: SOCKET_ADDRESS, index: u32) -> Option<SocketAddr> {
    if raw.lpSockaddr.is_null() || raw.iSockaddrLength < 2 {
        return None;
    }
    let len = raw.iSockaddrLength as usize;
    unsafe {
        match (*raw.lpSockaddr).sa_family {
            AF_INET if len >= size_of::<SOCKADDR_IN>() => {
                let v4 = raw.lpSockaddr.cast::<SOCKADDR_IN>().read_unaligned();
                Some(SocketAddr::from((
                    Ipv4Addr::from(v4.sin_addr.S_un.S_addr.to_ne_bytes()),
                    0,
                )))
            }
            AF_INET6 if len >= size_of::<SOCKADDR_IN6>() => {
                let v6 = raw.lpSockaddr.cast::<SOCKADDR_IN6>().read_unaligned();
                scoped(
                    SocketAddr::V6(SocketAddrV6::new(
                        Ipv6Addr::from(v6.sin6_addr.u.Byte),
                        0,
                        0,
                        v6.Anonymous.sin6_scope_id,
                    )),
                    index,
                )
            }
            _ => None,
        }
    }
}

pub(super) unsafe fn collect(nic: &IP_ADAPTER_ADDRESSES_LH) -> Addresses {
    let mut data = Addresses::default();
    if nic.OperStatus != IfOperStatusUp {
        return data;
    }
    let v6 = nic.Ipv6IfIndex;
    unsafe {
        let mut unicast = nic.FirstUnicastAddress;
        while let Some(item) = unicast.as_ref() {
            if item.DadState == IpDadStatePreferred {
                if let Some(address) = address(item.Address, v6) {
                    let index = if address.is_ipv4() {
                        nic.Anonymous1.Anonymous.IfIndex
                    } else {
                        v6
                    };
                    if index != 0 {
                        data.sources.push(Source { index, address });
                    }
                }
            }
            unicast = item.Next;
        }
        let mut dns = nic.FirstDnsServerAddress;
        while let Some(item) = dns.as_ref() {
            if let Some(server) = address(item.Address, v6) {
                data.dns.push(server);
            }
            dns = item.Next;
        }
        let mut gateway = nic.FirstGatewayAddress;
        while let Some(item) = gateway.as_ref() {
            if let Some(ip) = address(item.Address, v6) {
                data.gateways.push(ip);
            }
            gateway = item.Next;
        }
    }
    data
}

pub(crate) struct Interface {
    pub id: Uuid,
    pub friendly: String,
    pub description: String,
    pub addresses: Addresses,
}

pub(crate) fn interfaces(selected: Option<Uuid>) -> NativeResult<Vec<Interface>> {
    let mut size = 15 * 1024u32;
    for _ in 0..3 {
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        let mut next = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST;
        let code =
            unsafe { GetAdaptersAddresses(AF_UNSPEC.into(), flags, null(), next, &mut size) };
        if code == ERROR_BUFFER_OVERFLOW {
            continue;
        }
        if code == ERROR_NO_DATA {
            return Ok(vec![]);
        }
        check(code)?;
        let mut result = Vec::new();
        // The adapter list and all nested pointers are owned by the aligned buffer.
        unsafe {
            while let Some(nic) = next.as_ref() {
                next = nic.Next;
                if nic.AdapterName.is_null() {
                    continue;
                }
                let name = CStr::from_ptr(nic.AdapterName.cast()).to_string_lossy();
                let Ok(id) = Uuid::parse_str(&name) else {
                    continue;
                };
                if selected.is_some_and(|wanted| wanted != id) {
                    continue;
                }
                result.push(Interface {
                    id,
                    friendly: wide_string(nic.FriendlyName),
                    description: wide_string(nic.Description),
                    addresses: if selected.is_some() {
                        collect(nic)
                    } else {
                        Addresses::default()
                    },
                });
            }
        }
        return Ok(result);
    }
    Err(ERROR_BUFFER_OVERFLOW)
}

pub fn read(id: Uuid) -> NativeResult<Addresses> {
    interfaces(Some(id))?
        .pop()
        .map(|nic| nic.addresses)
        .ok_or(1168)
}
