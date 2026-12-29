use super::{
    address::{usable, Addresses, DnsRoute, Source},
    dns_wire::{Answer, Question},
    presets,
    transport::{lookup, Budget, ProbeTransport},
    Health, ProbeMode,
};
use crate::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    settings::{domain_name, AddressFamilyPolicy, ProbeProtocol, ProbeTarget, Settings},
};
use futures_util::{stream::FuturesUnordered, StreamExt};
use std::{
    future::Future,
    net::IpAddr,
    sync::atomic::{AtomicUsize, Ordering},
    time::Duration,
};
use tokio::time::{sleep, Instant};

#[derive(Default)]
pub struct Probe {
    rotation: AtomicUsize,
}

pub struct Winner {
    pub host: String,
    pub port: u32,
    pub protocol: ProbeProtocol,
    pub ipv4: bool,
}

fn route_budget(left: u64, remaining_routes: usize) -> u64 {
    let reserve = 150.min(left / 5);
    let share = (left - reserve) / remaining_routes as u64;
    left.min(share.clamp(50, 650))
}

async fn first<F: Future<Output = Option<Winner>>>(
    mut pending: FuturesUnordered<F>,
) -> Option<Winner> {
    while let Some(result) = pending.next().await {
        if result.is_some() {
            return result;
        }
    }
    None
}

async fn resolve<T: ProbeTransport>(
    transport: &T,
    host: &str,
    v4: bool,
    routes: &[DnsRoute],
    budget: &Budget,
) -> Option<Vec<IpAddr>> {
    for (i, &route) in routes.iter().enumerate() {
        let left = budget.remaining();
        if left == 0 || !budget.active() {
            break;
        }
        let slice = budget.slice(route_budget(left, routes.len() - i));
        let _guard = slice.cancel.clone().drop_guard();
        let q = Question::new(host, v4)?;
        let exchange = async {
            for tcp in [false, true] {
                if !slice.active() {
                    break;
                }
                let packet = transport
                    .query_dns(route, q.bytes(), tcp, &slice)
                    .await
                    .ok()?;
                match q.parse(&packet)? {
                    Answer::Truncated => continue,
                    Answer::Addresses(ips) => return Some(ips),
                }
            }
            None
        };
        if let Some(ips) = slice
            .run(exchange)
            .await
            .flatten()
            .filter(|ips| ips.iter().any(|&ip| usable(ip, true)))
        {
            return Some(ips);
        }
    }
    None
}

struct Check<'a, T> {
    transport: &'a T,
    families: Vec<Vec<Source>>,
    routes: Vec<DnsRoute>,
}

impl<T: ProbeTransport> Check<'_, T> {
    async fn family(
        &self,
        target: &ProbeTarget,
        sources: &[Source],
        lookup: Option<&[IpAddr]>,
        budget: &Budget,
    ) -> Option<Winner> {
        let v4 = sources[0].address.is_ipv4();
        let direct = target.host.parse::<IpAddr>().ok();
        let resolved;
        let ips = if let Some(ref ip) = direct {
            std::slice::from_ref(ip)
        } else if let Some(ips) = lookup {
            ips
        } else {
            resolved = resolve(
                self.transport,
                &domain_name(&target.host)?,
                v4,
                &self.routes,
                budget,
            )
            .await?;
            &resolved
        };
        let attempts = FuturesUnordered::new();
        let mut destinations = Vec::new();
        for &ip in ips {
            if ip.is_ipv4() != v4
                || !target.usable_destination(ip, direct.is_none())
                || destinations.contains(&ip)
            {
                continue;
            }
            destinations.push(ip);
            for &source in sources {
                let delay = 120 * attempts.len() as u64;
                attempts.push(async move {
                    if delay != 0 {
                        sleep(Duration::from_millis(delay)).await;
                    }
                    if !budget.active() {
                        return None;
                    }
                    let status = self
                        .transport
                        .connect_target(target, source, ip, budget)
                        .await
                        .ok()?;
                    (target.accepts(status) && budget.active()).then(|| Winner {
                        host: target.host.clone(),
                        port: target.port,
                        protocol: target.protocol,
                        ipv4: v4,
                    })
                });
            }
            if destinations.len() == 2 {
                break;
            }
        }
        first(attempts).await
    }

    async fn site(&self, target: &ProbeTarget, delay: u64, outer: &Budget) -> Option<Winner> {
        let budget = Budget {
            end: outer.end,
            cancel: outer.cancel.child_token(),
        };
        let _guard = budget.cancel.clone().drop_guard();
        if delay != 0 {
            sleep(Duration::from_millis(delay)).await;
        }
        if !budget.active() {
            return None;
        }
        let fallback = if self.routes.is_empty() && target.host.parse::<IpAddr>().is_err() {
            Some(lookup(self.transport, &domain_name(&target.host)?, &budget).await?)
        } else {
            None
        };
        let families = self
            .families
            .iter()
            .map(|sources| self.family(target, sources, fallback.as_deref(), &budget))
            .collect();
        let winner = first(families).await;
        budget.cancel.cancel();
        winner
    }
}

impl Probe {
    pub async fn check<T: ProbeTransport>(
        &self,
        settings: &Settings,
        mode: ProbeMode,
        outer_remaining: u32,
        transport: &T,
        cancel: &CancelToken,
    ) -> Result<Health, CoreError> {
        self.measure(settings, mode, outer_remaining, transport, cancel)
            .await
            .map(|(health, _)| health)
    }

    pub async fn measure<T: ProbeTransport>(
        &self,
        settings: &Settings,
        mode: ProbeMode,
        outer_remaining: u32,
        transport: &T,
        cancel: &CancelToken,
    ) -> Result<(Health, Option<Winner>), CoreError> {
        let ms = u64::from(outer_remaining.min(4000));
        let budget = Budget {
            end: Instant::now() + Duration::from_millis(ms),
            cancel: cancel.child_token(),
        };
        let _guard = budget.cancel.clone().drop_guard();
        ensure_active(cancel)?;
        settings.validate_probe()?;
        let run = async {
            let addresses: Addresses = transport.sources(&settings.adapter, &budget).await?;
            let routes = addresses.dns_routes();
            let families: Vec<_> = [true, false]
                .into_iter()
                .filter(|&v4| {
                    settings.family == AddressFamilyPolicy::Any
                        || v4 == (settings.family == AddressFamilyPolicy::IPv4Only)
                })
                .map(|v4| addresses.sources_for(v4, false))
                .filter(|v| !v.is_empty())
                .collect();
            if families.is_empty() {
                return Ok((
                    Health {
                        online: false,
                        detail: "所选网卡没有符合地址族策略的有效 IP".into(),
                    },
                    None,
                ));
            }
            let check = Check {
                transport,
                routes,
                families,
            };
            let mut targets = presets::targets(settings, mode);
            if targets.is_empty() {
                return Ok((
                    Health {
                        online: false,
                        detail: "没有适用的探测目标".into(),
                    },
                    None,
                ));
            }
            let offset = self.rotation.fetch_add(1, Ordering::Relaxed) % targets.len();
            targets.rotate_left(offset);
            let sites = targets
                .iter()
                .enumerate()
                .map(|(i, t)| check.site(t, if i == 0 { 0 } else { 500.min(ms / 4) }, &budget))
                .collect();
            let winner = first(sites).await;
            let scope = if settings.has_internet() && mode == ProbeMode::Normal {
                "公网"
            } else {
                "局域网"
            };
            let detail = match &winner {
                Some(w) => format!(
                    "{scope} · {} · {:?} · {}",
                    w.host,
                    w.protocol,
                    if w.ipv4 { "IPv4" } else { "IPv6" }
                ),
                None => format!("{scope} · 目标未通过检测"),
            };
            Ok((
                Health {
                    online: winner.is_some(),
                    detail,
                },
                winner,
            ))
        };
        let result = budget.run(run).await;
        ensure_active(cancel)?;
        result.unwrap_or_else(|| {
            Ok((
                Health {
                    online: false,
                    detail: "探测超时".into(),
                },
                None,
            ))
        })
    }
}
