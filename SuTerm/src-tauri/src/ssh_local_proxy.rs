use std::ffi::{c_void, OsStr, OsString};
use std::io::{self, Read, Write};
use std::mem::size_of;
use std::net::{IpAddr, Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::os::windows::io::AsRawSocket;
use std::path::Path;
use std::ptr::null_mut;
use std::time::Duration;

#[repr(C)]
struct TcpKeepalive {
    onoff: u32,
    keepalivetime: u32,
    keepaliveinterval: u32,
}

#[link(name = "ws2_32")]
extern "system" {
    fn setsockopt(socket: usize, level: i32, optname: i32, optval: *const c_void, optlen: i32) -> i32;
    fn WSAIoctl(
        socket: usize,
        code: u32,
        in_buffer: *const c_void,
        in_size: u32,
        out_buffer: *mut c_void,
        out_size: u32,
        bytes_returned: *mut u32,
        overlapped: *mut c_void,
        completion: *mut c_void,
    ) -> i32;
}

fn enable_tcp_keepalive(stream: &TcpStream) {
    const SOL_SOCKET: i32 = 0xffff;
    const SO_KEEPALIVE: i32 = 0x0008;
    const SIO_KEEPALIVE_VALS: u32 = 0x9800_0004;
    let socket = stream.as_raw_socket() as usize;
    let enabled: u32 = 1;
    let params = TcpKeepalive {
        onoff: 1,
        keepalivetime: 15_000,
        keepaliveinterval: 5_000,
    };
    let mut returned: u32 = 0;
    unsafe {
        let _ = setsockopt(
            socket,
            SOL_SOCKET,
            SO_KEEPALIVE,
            &enabled as *const _ as *const c_void,
            size_of::<u32>() as i32,
        );
        let _ = WSAIoctl(
            socket,
            SIO_KEEPALIVE_VALS,
            &params as *const _ as *const c_void,
            size_of::<TcpKeepalive>() as u32,
            null_mut(),
            0,
            &mut returned,
            null_mut(),
            null_mut(),
        );
    }
}

pub(crate) const ENDPOINT: SocketAddr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 7890);
const HELPER_MODE: &str = "--suterm-local-socks5";
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(12);

pub(crate) struct ProxyCommand {
    argument: OsString,
    _executable: crate::tool_jobs::process::PinnedExecutable,
}

impl ProxyCommand {
    pub(crate) fn prepare(enabled: bool) -> Result<Option<Self>, String> {
        if !enabled {
            return Ok(None);
        }
        let executable = std::env::current_exe()
            .map_err(|error| format!("无法找到 SuTerm 本地代理程序：{error}"))?;
        #[cfg(test)]
        let executable = std::env::var_os("SUTERM_NATIVE_HELPER")
            .map(std::path::PathBuf::from)
            .unwrap_or(executable);
        let argument = proxy_argument(&executable)?;
        let executable = crate::tool_jobs::process::PinnedExecutable::open(&executable)
            .map_err(|error| format!("无法锁定 SuTerm 本地代理程序：{error}"))?;
        Ok(Some(Self {
            argument,
            _executable: executable,
        }))
    }

    pub(crate) fn arguments(&self) -> [OsString; 4] {
        [
            "-o".into(),
            self.argument.clone(),
            "-o".into(),
            "ProxyUseFdpass=no".into(),
        ]
    }
}

fn proxy_argument(executable: &Path) -> Result<OsString, String> {
    let path = executable
        .to_str()
        .filter(|path| !path.contains('"') && !path.chars().any(char::is_control))
        .filter(|_| executable.is_absolute())
        .ok_or("SuTerm 本地代理程序路径无效")?;
    // The pinned Windows OpenSSH passes this to CreateProcessW without a shell.
    // Quote its fixed executable first. The helper validates the subsequent argv.
    let path = path.replace('%', "%%");
    Ok(format!("ProxyCommand=\"{path}\" {HELPER_MODE} \"%h\" %p").into())
}

pub fn helper_mode() -> Option<i32> {
    helper_mode_at(ENDPOINT)
}

fn helper_mode_at(endpoint: SocketAddr) -> Option<i32> {
    let mut arguments = std::env::args_os().skip(1);
    if arguments.next().as_deref() != Some(OsStr::new(HELPER_MODE)) {
        return None;
    }
    let target = (arguments.next(), arguments.next(), arguments.next());
    // A keyboard-interactive prompt may be the same word. Askpass receives
    // one prompt argument, whereas this helper takes the destination as well.
    if target.0.is_none()
        && std::env::var_os("SUTERM_ASKPASS_MODE").as_deref() == Some(OsStr::new("1"))
    {
        return None;
    }
    crate::tool_jobs::process::disable_current_process_power_throttling();
    let result = match target {
        (Some(host), Some(port), None) => match (
            host.to_str(),
            port.to_str().and_then(|port| port.parse::<u16>().ok()),
        ) {
            (Some(host), Some(port)) => socks_connect(endpoint, host, port).and_then(relay_stdio),
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "SSH 目标地址或端口无效",
            )),
        },
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "SSH 目标参数无效",
        )),
    };
    match result {
        Ok(()) => Some(0),
        Err(error) => {
            let _ = writeln!(
                io::stderr().lock(),
                "SuTerm 本地 SOCKS5 代理 {endpoint}：{error}"
            );
            Some(1)
        }
    }
}

fn connect_request(host: &str, port: u16) -> io::Result<Vec<u8>> {
    if port == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "SSH 目标端口无效",
        ));
    }
    let mut request = vec![5, 1, 0];
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(address)) => {
            request.push(1);
            request.extend(address.octets());
        }
        Ok(IpAddr::V6(address)) => {
            request.push(4);
            request.extend(address.octets());
        }
        Err(_)
            if !host.is_empty()
                && host.len() <= 255
                && host.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_')
                }) =>
        {
            request.extend([3, host.len() as u8]);
            request.extend(host.as_bytes());
        }
        Err(_) => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "SOCKS5 目标主机名无效",
            ))
        }
    }
    request.extend(port.to_be_bytes());
    Ok(request)
}

fn socks_connect(endpoint: SocketAddr, host: &str, port: u16) -> io::Result<TcpStream> {
    let request = connect_request(host, port)?;
    let mut stream = TcpStream::connect_timeout(&endpoint, HANDSHAKE_TIMEOUT).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("无法连接代理，请确认代理已启动（{error}）"),
        )
    })?;
    let _ = stream.set_nodelay(true);
    enable_tcp_keepalive(&stream);
    stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;
    stream.write_all(&[5, 1, 0])?;
    let mut method = [0; 2];
    stream.read_exact(&mut method)?;
    if method != [5, 0] {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "代理未接受 SOCKS5 无认证连接",
        ));
    }
    stream.write_all(&request)?;
    let mut reply = [0; 4];
    stream.read_exact(&mut reply)?;
    if reply[0] != 5 || reply[2] != 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "SOCKS5 连接回执格式无效",
        ));
    }
    if reply[1] != 0 {
        let reason = match reply[1] {
            2 => "代理规则拒绝连接",
            3 => "目标网络不可达",
            4 => "目标主机不可达",
            5 => "目标拒绝连接",
            6 => "连接超时",
            7 => "代理不支持连接请求",
            8 => "代理不支持该地址类型",
            _ => "代理连接失败",
        };
        return Err(io::Error::other(format!(
            "{reason}（SOCKS5 状态码 {}）",
            reply[1]
        )));
    }
    let address_length = match reply[3] {
        1 => 4,
        3 => {
            let mut length = [0];
            stream.read_exact(&mut length)?;
            usize::from(length[0])
        }
        4 => 16,
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "SOCKS5 连接回执地址类型无效",
            ))
        }
    };
    let mut address_and_port = [0; 257];
    stream.read_exact(&mut address_and_port[..address_length + 2])?;
    stream.set_read_timeout(None)?;
    stream.set_write_timeout(None)?;
    Ok(stream)
}

fn relay_stdio(mut stream: TcpStream) -> io::Result<()> {
    let mut upstream = stream.try_clone()?;
    std::thread::Builder::new()
        .name("suterm-local-socks5-stdin".into())
        .spawn(move || {
            let shutdown = if io::copy(&mut io::stdin().lock(), &mut upstream).is_ok() {
                Shutdown::Write
            } else {
                Shutdown::Both
            };
            let _ = upstream.shutdown(shutdown);
        })?;
    let mut output = io::stdout().lock();
    let mut buffer = [0; 16 * 1024];
    loop {
        let count = stream.read(&mut buffer)?;
        if count == 0 {
            return Ok(());
        }
        output.write_all(&buffer[..count])?;
        output.flush()?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn fixture() -> TcpListener {
        TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap()
    }

    #[test]
    fn preserves_fixed_executable_path_through_openssh_percent_expansion() {
        let path = Path::new(r"C:\SuTerm %h # 中文\Su Term.exe");
        assert_eq!(
            proxy_argument(path).unwrap(),
            r#"ProxyCommand="C:\SuTerm %%h # 中文\Su Term.exe" --suterm-local-socks5 "%h" %p"#
        );
        assert!(proxy_argument(Path::new("suterm.exe")).is_err());
    }

    #[test]
    fn encodes_ip_and_dns_destinations_without_local_resolution() {
        assert_eq!(
            connect_request("127.0.0.1", 22).unwrap(),
            [5, 1, 0, 1, 127, 0, 0, 1, 0, 22]
        );
        assert_eq!(
            connect_request("2001:db8::1", 0x1234).unwrap(),
            [5, 1, 0, 4, 0x20, 1, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x12, 0x34]
        );
        assert_eq!(
            connect_request("lab.invalid", 22).unwrap(),
            b"\x05\x01\x00\x03\x0blab.invalid\x00\x16"
        );
        assert!(connect_request("host\" 22", 22).is_err());
        assert!(connect_request("127.0.0.1", 0).is_err());
    }

    #[test]
    fn socks5_consumes_only_the_reply_and_passes_the_byte_stream() {
        let listener = fixture();
        let endpoint = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut hello = [0; 3];
            stream.read_exact(&mut hello).unwrap();
            assert_eq!(hello, [5, 1, 0]);
            stream.write_all(&[5, 0]).unwrap();
            let mut request = [0; 18];
            stream.read_exact(&mut request).unwrap();
            assert_eq!(&request, b"\x05\x01\x00\x03\x0blab.invalid\x08\xae");
            stream
                .write_all(b"\x05\x00\x00\x03\x03bnd\x00\x00\x00\x80\xff")
                .unwrap();
            let mut data = [0; 2];
            stream.read_exact(&mut data).unwrap();
            assert_eq!(data, [0xff, 0]);
        });
        let mut stream = socks_connect(endpoint, "lab.invalid", 2222).unwrap();
        assert_eq!(stream.read_timeout().unwrap(), None);
        assert!(stream.nodelay().unwrap());
        let mut data = [0; 3];
        stream.read_exact(&mut data).unwrap();
        assert_eq!(data, [0, 0x80, 0xff]);
        stream.write_all(&[0xff, 0]).unwrap();
        server.join().unwrap();
    }

    #[test]
    fn socks5_rejection_never_connects_directly_to_the_target() {
        let target = fixture();
        target.set_nonblocking(true).unwrap();
        let port = target.local_addr().unwrap().port();
        let listener = fixture();
        let endpoint = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut greeting = [0; 3];
            stream.read_exact(&mut greeting).unwrap();
            assert_eq!(greeting, [5, 1, 0]);
            stream.write_all(&[5, 0]).unwrap();
            let mut request = [0; 10];
            stream.read_exact(&mut request).unwrap();
            assert_eq!(&request[..8], &[5, 1, 0, 1, 127, 0, 0, 1]);
            assert_eq!(&request[8..], &port.to_be_bytes());
            stream.write_all(&[5, 2, 0, 1]).unwrap();
        });
        let error = socks_connect(endpoint, "127.0.0.1", port).unwrap_err();
        assert!(error.to_string().contains("SOCKS5 状态码 2"));
        assert_eq!(
            target.accept().unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        server.join().unwrap();
    }
}
