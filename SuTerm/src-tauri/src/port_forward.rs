use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSpec {
    pub local_port: u16,
    pub target: String,
    pub target_port: u16,
}

impl ForwardSpec {
    pub fn validate(&self) -> Result<(), String> {
        let host = &self.target;
        let address = host.parse::<std::net::IpAddr>().is_ok();
        let dns = !host.is_empty()
            && host.len() <= 253
            && host.is_ascii()
            && host
                .strip_suffix('.')
                .unwrap_or(host)
                .split('.')
                .all(|part| {
                    !part.is_empty()
                        && part.len() <= 63
                        && !part.starts_with('-')
                        && !part.ends_with('-')
                        && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                });
        if self.local_port == 0 || self.target_port == 0 || !(address || dns) {
            return Err("端口应为 1–65535，目标应为 DNS 名称、IPv4 或 IPv6 地址".into());
        }
        Ok(())
    }

    pub fn argument(&self) -> String {
        format!(
            "127.0.0.1:{}:[{}]:{}",
            self.local_port, self.target, self.target_port
        )
    }
    pub fn ready_line(&self, nonce: &str) -> Vec<u8> {
        format!(
            "SUTERM_FORWARD_READY\t1\t{nonce}\t127.0.0.1\t{}\t{}\t{}",
            self.local_port, self.target, self.target_port
        )
        .into_bytes()
    }
}

/// stdout belongs exclusively to the local -N client's bounded control protocol.
pub struct ReadyParser {
    expected: Vec<u8>,
    pending: Vec<u8>,
    complete: bool,
}
impl ReadyParser {
    pub fn new(spec: &ForwardSpec, nonce: &str) -> Self {
        Self {
            expected: spec.ready_line(nonce),
            pending: Vec::new(),
            complete: false,
        }
    }
    pub fn feed(&mut self, bytes: &[u8]) -> Result<bool, String> {
        if self.complete || self.pending.len() + bytes.len() > 1024 {
            return Err("转发就绪协议重复或超过支持范围".into());
        }
        self.pending.extend_from_slice(bytes);
        let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') else {
            return Ok(false);
        };
        let line = self.pending[..end]
            .strip_suffix(b"\r")
            .unwrap_or(&self.pending[..end]);
        if end + 1 != self.pending.len() || line != self.expected {
            return Err("转发就绪协议无效或不属于本次规则".into());
        }
        self.complete = true;
        self.pending.clear();
        Ok(true)
    }
    pub fn finish(&self) -> Result<(), String> {
        if self.complete {
            Ok(())
        } else {
            Err("本地转发未能开始监听，请展开连接诊断查看原因。".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> ForwardSpec {
        ForwardSpec {
            local_port: 15432,
            target: "::1".into(),
            target_port: 5432,
        }
    }
    #[test]
    fn ready_requires_complete_matching_once_only_message() {
        let mut parser = ReadyParser::new(&spec(), "nonce");
        let mut line = spec().ready_line("nonce");
        line.extend_from_slice(b"\r\n");
        for byte in &line[..line.len() - 1] {
            assert!(!parser.feed(&[*byte]).unwrap());
        }
        assert!(parser.feed(b"\n").unwrap());
        assert!(parser.finish().is_ok());
        assert!(parser.feed(b"again").is_err());
        assert!(ReadyParser::new(&spec(), "old").feed(&line).is_err());
        assert!(ReadyParser::new(&spec(), "nonce").finish().is_err());
        assert!(ReadyParser::new(&spec(), "nonce")
            .feed(&[b'x'; 1025])
            .is_err());
    }
    #[test]
    fn validates_tcp_destinations_without_shell_or_socket_syntax() {
        for host in [
            "db.internal",
            "127.0.0.1",
            "2001:db8::1",
            "socks",
            "db.example.",
        ] {
            let mut value = spec();
            value.target = host.into();
            assert!(value.validate().is_ok(), "{host}");
        }
        for host in [
            "",
            "-option",
            "host:123",
            "/tmp/socket",
            "[::1]",
            "db\nname",
            "db;whoami",
            "*.test",
            "a..b",
        ] {
            let mut value = spec();
            value.target = host.into();
            assert!(value.validate().is_err(), "{host}");
        }
    }
}
