use socket2::{Domain, Protocol, Socket, Type};
use std::{io, net::SocketAddr, os::windows::io::AsRawSocket};
use suwifi_core::probe::address::Source;
use tokio::net::{TcpSocket, TcpStream, UdpSocket};
use windows_sys::Win32::Networking::WinSock::{
    setsockopt, WSAGetLastError, IPPROTO_IP, IPPROTO_IPV6, IPV6_UNICAST_IF, IP_UNICAST_IF,
};

pub(crate) fn option(v4: bool, index: u32) -> (i32, i32, [u8; 4]) {
    if v4 {
        (IPPROTO_IP, IP_UNICAST_IF, index.to_be_bytes())
    } else {
        (IPPROTO_IPV6, IPV6_UNICAST_IF, index.to_ne_bytes())
    }
}

fn bound(source: Source, tcp: bool) -> io::Result<Socket> {
    if source.index == 0 || source.address.port() != 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (kind, protocol) = if tcp {
        (Type::STREAM, Protocol::TCP)
    } else {
        (Type::DGRAM, Protocol::UDP)
    };
    let socket = Socket::new(Domain::for_address(source.address), kind, Some(protocol))?;
    socket.set_nonblocking(true)?;
    let (level, key, value) = option(source.address.is_ipv4(), source.index);
    if unsafe {
        setsockopt(
            socket.as_raw_socket() as usize,
            level,
            key,
            value.as_ptr(),
            4,
        )
    } != 0
    {
        return Err(io::Error::from_raw_os_error(unsafe { WSAGetLastError() }));
    }
    socket.bind(&source.address.into())?;
    Ok(socket)
}

pub(super) async fn tcp(source: Source, peer: SocketAddr) -> io::Result<TcpStream> {
    TcpSocket::from_std_stream(bound(source, true)?.into())
        .connect(peer)
        .await
}

pub(super) async fn udp(source: Source, peer: SocketAddr) -> io::Result<UdpSocket> {
    let socket = UdpSocket::from_std(bound(source, false)?.into())?;
    socket.connect(peer).await?;
    Ok(socket)
}
