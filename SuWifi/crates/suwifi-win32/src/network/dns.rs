use super::{addresses, bound_socket, schannel};
use crate::error::native_error;
use std::{
    io,
    net::{IpAddr, SocketAddr, ToSocketAddrs},
};
use suwifi_core::{
    error::CoreError,
    probe::{
        address::{Addresses, DnsRoute, Source},
        dns_wire::tcp_query,
        transport::{Budget, ProbeTransport},
    },
    settings::{ProbeProtocol, ProbeTarget},
};
use tokio::sync::Semaphore;
use uuid::Uuid;

static READS: Semaphore = Semaphore::const_new(4);

#[derive(Clone, Copy, Default)]
pub struct NetworkTransport;

impl ProbeTransport for NetworkTransport {
    async fn sources(&self, adapter: &str, budget: &Budget) -> Result<Addresses, CoreError> {
        let id = Uuid::parse_str(adapter).map_err(|_| native_error(87))?;
        let read = async move {
            let permit = READS.acquire().await.unwrap();
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                addresses::read(id)
            })
            .await
        };
        budget
            .run(read)
            .await
            .ok_or_else(|| native_error(1460))?
            .map_err(|_| native_error(13))?
            .map_err(native_error)
    }

    async fn query_dns(
        &self,
        route: DnsRoute,
        question: &[u8],
        tcp: bool,
        budget: &Budget,
    ) -> io::Result<Vec<u8>> {
        budget
            .run(async {
                if tcp {
                    let mut stream = bound_socket::tcp(route.source, route.server).await?;
                    tcp_query(&mut stream, question).await
                } else {
                    let socket = bound_socket::udp(route.source, route.server).await?;
                    socket.send(question).await?;
                    let mut packet = vec![0; 65535];
                    let len = socket.recv(&mut packet).await?;
                    packet.truncate(len);
                    Ok(packet)
                }
            })
            .await
            .ok_or(io::ErrorKind::TimedOut)?
    }

    fn system_lookup(&self, host: &str) -> io::Result<Vec<IpAddr>> {
        Ok((host, 0).to_socket_addrs()?.map(|addr| addr.ip()).collect())
    }

    async fn connect_target(
        &self,
        target: &ProbeTarget,
        source: Source,
        destination: IpAddr,
        budget: &Budget,
    ) -> io::Result<u32> {
        if !target.usable_destination(destination, target.host.parse::<IpAddr>().is_err()) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        budget
            .run(async {
                let peer = SocketAddr::new(
                    destination,
                    u16::try_from(target.port).map_err(|_| io::ErrorKind::InvalidInput)?,
                );
                let stream = bound_socket::tcp(source, peer).await?;
                if target.protocol == ProbeProtocol::Tcp {
                    return Ok(200);
                }
                schannel::probe(stream, target).await
            })
            .await
            .ok_or(io::ErrorKind::TimedOut)?
    }
}
