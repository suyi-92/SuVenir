use super::address::{Addresses, DnsRoute, Source};
use crate::{clock::CancelToken, error::CoreError, settings::ProbeTarget};
use std::{future::Future, io, net::IpAddr, time::Duration};
use tokio::{
    sync::Semaphore,
    time::{sleep_until, Instant},
};

#[derive(Clone)]
pub struct Budget {
    pub end: Instant,
    pub cancel: CancelToken,
}

impl Budget {
    pub fn remaining(&self) -> u64 {
        self.end
            .saturating_duration_since(Instant::now())
            .as_millis() as u64
    }

    pub fn active(&self) -> bool {
        !self.cancel.is_cancelled() && Instant::now() < self.end
    }

    pub async fn run<F: Future>(&self, operation: F) -> Option<F::Output> {
        if !self.active() {
            return None;
        }
        let result = tokio::select! {
            biased;
            _ = self.cancel.cancelled() => return None,
            _ = sleep_until(self.end) => return None,
            result = operation => result,
        };
        self.active().then_some(result)
    }

    pub(super) fn slice(&self, ms: u64) -> Self {
        Self {
            end: self.end.min(Instant::now() + Duration::from_millis(ms)),
            cancel: self.cancel.child_token(),
        }
    }
}

pub trait ProbeTransport: Clone + Send + Sync + 'static {
    fn sources(
        &self,
        adapter: &str,
        budget: &Budget,
    ) -> impl Future<Output = Result<Addresses, CoreError>> + Send;
    fn query_dns(
        &self,
        route: DnsRoute,
        question: &[u8],
        tcp: bool,
        budget: &Budget,
    ) -> impl Future<Output = io::Result<Vec<u8>>> + Send;
    fn system_lookup(&self, host: &str) -> io::Result<Vec<IpAddr>>;
    fn connect_target(
        &self,
        target: &ProbeTarget,
        source: Source,
        destination: IpAddr,
        budget: &Budget,
    ) -> impl Future<Output = io::Result<u32>> + Send;
}

static LOOKUPS: Semaphore = Semaphore::const_new(4);

pub(super) async fn lookup<T: ProbeTransport>(
    transport: &T,
    host: &str,
    budget: &Budget,
) -> Option<Vec<IpAddr>> {
    let slot = budget.run(LOOKUPS.acquire()).await?.ok()?;
    let transport = transport.clone();
    let host = host.to_owned();
    let worker_budget = budget.clone();
    let task = tokio::task::spawn_blocking(move || {
        // A timed-out caller must not release a slot still owned by the system resolver.
        let _slot = slot;
        if !worker_budget.active() {
            return None;
        }
        transport.system_lookup(&host).ok()
    });
    budget.run(task).await?.ok()?
}
