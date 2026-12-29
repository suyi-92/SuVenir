use std::net::{IpAddr, SocketAddr};

pub fn private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_private(),
        IpAddr::V6(v) => v.is_unique_local(),
    }
}

pub fn usable(ip: IpAddr, filter_fake_ip: bool) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, _, _] = v.octets();
            (1..224).contains(&a)
                && !v.is_loopback()
                && !v.is_link_local()
                && !(filter_fake_ip && a == 198 && matches!(b, 18 | 19))
        }
        IpAddr::V6(v) => {
            !v.is_unspecified()
                && !v.is_loopback()
                && !v.is_multicast()
                && !v.is_unicast_link_local()
                && v.to_ipv4_mapped().is_none()
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Source {
    pub index: u32,
    pub address: SocketAddr,
}

#[derive(Clone, Debug, Default)]
pub struct Addresses {
    pub sources: Vec<Source>,
    pub dns: Vec<SocketAddr>,
    pub gateways: Vec<SocketAddr>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DnsRoute {
    pub source: Source,
    pub server: SocketAddr,
}

pub fn link_local(addr: SocketAddr) -> bool {
    matches!(addr.ip(), IpAddr::V6(v) if v.is_unicast_link_local())
}

pub fn scoped(mut addr: SocketAddr, index: u32) -> Option<SocketAddr> {
    if let SocketAddr::V6(v6) = &mut addr {
        if index == 0 || (v6.scope_id() != 0 && v6.scope_id() != index) {
            return None;
        }
        if v6.ip().is_unicast_link_local() {
            v6.set_scope_id(index);
        }
    }
    Some(addr)
}

impl Addresses {
    pub fn sources_for(&self, ipv4: bool, local: bool) -> Vec<Source> {
        self.matching_sources(ipv4, local, None)
    }

    fn matching_sources(&self, ipv4: bool, local: bool, server: Option<SocketAddr>) -> Vec<Source> {
        let mut sources = Vec::new();
        for &Source { index, address } in &self.sources {
            if index == 0
                || server.is_some_and(|addr| scoped(addr, index).is_none())
                || address.is_ipv4() != ipv4
                || link_local(address) != local
                || (!local && !usable(address.ip(), true))
            {
                continue;
            }
            let Some(mut address) = scoped(address, index) else {
                continue;
            };
            address.set_port(0);
            if !sources
                .iter()
                .any(|s: &Source| s.address.ip() == address.ip())
            {
                sources.push(Source { index, address });
                if sources.len() == 2 {
                    break;
                }
            }
        }
        sources
    }

    pub fn dns_routes(&self) -> Vec<DnsRoute> {
        let paths = |v4: bool| {
            let mut routes = Vec::new();
            let mut servers = Vec::new();
            for &addr in &self.dns {
                if addr.is_ipv4() != v4 || !(usable(addr.ip(), true) || link_local(addr)) {
                    continue;
                }
                let mut candidates = Vec::new();
                if link_local(addr) {
                    candidates = self.matching_sources(false, true, Some(addr));
                }
                if candidates.len() < 2 {
                    candidates.extend(self.matching_sources(v4, false, Some(addr)));
                }
                for source in candidates.into_iter().take(2) {
                    let Some(mut server) = scoped(addr, source.index) else {
                        continue;
                    };
                    server.set_port(53);
                    if !servers.contains(&server) {
                        if servers.len() == 2 {
                            continue;
                        }
                        servers.push(server);
                    }
                    let route = DnsRoute { source, server };
                    if !routes.contains(&route) {
                        routes.push(route);
                    }
                }
            }
            routes
        };
        let (v4, v6) = (paths(true), paths(false));
        (0..v4.len().max(v6.len()))
            .flat_map(|i| [v4.get(i), v6.get(i)])
            .flatten()
            .copied()
            .collect()
    }
}
