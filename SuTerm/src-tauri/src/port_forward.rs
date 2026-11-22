use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ForwardKind { #[default] Local, Remote, Dynamic }
#[cfg(test)]
impl ForwardKind {
    pub fn name(self) -> &'static str { match self { Self::Local => "local", Self::Remote => "remote", Self::Dynamic => "dynamic" } }
    pub fn flag(self) -> &'static str { match self { Self::Local => "-L", Self::Remote => "-R", Self::Dynamic => "-D" } }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSpec {
    #[serde(default)]
    pub kind: ForwardKind,
    pub local_port: u16,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub target_port: u16,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardReady {
    pub kind: ForwardKind,
    pub listen_host: String,
    pub listen_port: u16,
    pub target: String,
    pub target_port: u16,
}
impl ForwardSpec {
    pub fn validate(&self) -> Result<(), String> {
        if self.local_port == 0 && self.kind != ForwardKind::Remote { return Err("本地监听端口应为 1–65535".into()); }
        if self.kind == ForwardKind::Dynamic {
            return if self.target.is_empty() && self.target_port == 0 { Ok(()) } else { Err("SOCKS 动态转发不能指定固定目标".into()) };
        }
        let host = &self.target;
        let address = host.parse::<std::net::IpAddr>().is_ok();
        let dns = !host.is_empty() && host.len() <= 253 && host.is_ascii()
            && host.strip_suffix('.').unwrap_or(host).split('.').all(|part| {
                !part.is_empty() && part.len() <= 63 && !part.starts_with('-') && !part.ends_with('-')
                    && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            });
        if self.target_port == 0 || !(address || dns) { return Err("目标端口应为 1–65535，地址应为 DNS 名称、IPv4 或 IPv6".into()); }
        Ok(())
    }
    pub fn reserves_local_port(&self) -> Option<u16> { (self.kind != ForwardKind::Remote).then_some(self.local_port) }
    #[cfg(test)]
    pub fn argument(&self) -> String {
        if self.kind == ForwardKind::Dynamic { format!("127.0.0.1:{}", self.local_port) }
        else { format!("127.0.0.1:{}:[{}]:{}", self.local_port, self.target, self.target_port) }
    }
    #[cfg(test)]
    fn ready_line(&self, nonce: &str, port: u16) -> Vec<u8> {
        format!("SUTERM_FORWARD_READY\t2\t{nonce}\t{}\t127.0.0.1\t{port}\t{}\t{}", self.kind.name(), if self.kind == ForwardKind::Dynamic { "-" } else { &self.target }, self.target_port).into_bytes()
    }
}

/// stdout belongs exclusively to the root -N client's nonce-bound protocol.
#[cfg(test)]
pub struct ReadyParser { spec: ForwardSpec, nonce: String, pending: Vec<u8>, complete: bool }
#[cfg(test)]
impl ReadyParser {
    pub fn new(spec: &ForwardSpec, nonce: &str) -> Self { Self { spec: spec.clone(), nonce: nonce.into(), pending: Vec::new(), complete: false } }
    pub fn feed(&mut self, bytes: &[u8]) -> Result<Option<ForwardReady>, String> {
        if self.complete || self.pending.len() + bytes.len() > 1024 { return Err("转发就绪协议重复或超过支持范围".into()); }
        self.pending.extend_from_slice(bytes);
        let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') else { return Ok(None); };
        let line = self.pending[..end].strip_suffix(b"\r").unwrap_or(&self.pending[..end]);
        let line = std::str::from_utf8(line).map_err(|_| "转发就绪协议编码无效")?;
        let fields: Vec<_> = line.split('\t').collect();
        if end + 1 != self.pending.len() || fields.len() != 8 || fields[0] != "SUTERM_FORWARD_READY" || fields[1] != "2"
            || fields[2] != self.nonce || fields[3] != self.spec.kind.name() || fields[4] != "127.0.0.1"
            || fields[6] != if self.spec.kind == ForwardKind::Dynamic { "-" } else { &self.spec.target }
            || fields[7] != self.spec.target_port.to_string() { return Err("转发就绪协议无效或不属于本次规则".into()); }
        let port: u16 = fields[5].parse().map_err(|_| "转发就绪端口无效")?;
        if port == 0 || (self.spec.local_port != 0 && port != self.spec.local_port) || fields[5] != port.to_string() { return Err("服务端确认的转发端口与请求不一致".into()); }
        self.complete = true;
        self.pending.clear();
        Ok(Some(ForwardReady { kind: self.spec.kind, listen_host: "127.0.0.1".into(), listen_port: port, target: self.spec.target.clone(), target_port: self.spec.target_port }))
    }
    pub fn finish(&self) -> Result<(), String> {
        if self.complete { Ok(()) } else { Err("尚未收到转发就绪确认，请展开连接诊断查看原因。".into()) }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn spec() -> ForwardSpec { ForwardSpec { kind: ForwardKind::Local, local_port: 15432, target: "::1".into(), target_port: 5432 } }
    #[test]
    fn ready_requires_complete_matching_once_only_message() {
        let mut parser = ReadyParser::new(&spec(), "nonce");
        let mut line = spec().ready_line("nonce", 15432); line.extend_from_slice(b"\r\n");
        for byte in &line[..line.len() - 1] { assert!(parser.feed(&[*byte]).unwrap().is_none()); }
        assert_eq!(parser.feed(b"\n").unwrap().unwrap().listen_port, 15432);
        assert!(parser.finish().is_ok()); assert!(parser.feed(b"again").is_err());
        assert!(ReadyParser::new(&spec(), "old").feed(&line).is_err());
        assert!(ReadyParser::new(&spec(), "nonce").finish().is_err());
        assert!(ReadyParser::new(&spec(), "nonce").feed(&[b'x';1025]).is_err());
    }
    #[test]
    fn remote_port_zero_accepts_only_the_actual_nonzero_server_port() {
        let mut remote=spec(); remote.kind=ForwardKind::Remote; remote.local_port=0;
        assert!(remote.validate().is_ok()); assert_eq!(remote.reserves_local_port(),None);
        for port in [1, 40001, 65535] {
            let mut line=remote.ready_line("nonce",port);line.push(b'\n');
            assert_eq!(ReadyParser::new(&remote,"nonce").feed(&line).unwrap().unwrap().listen_port,port);
        }
        let mut line=remote.ready_line("nonce",0);line.push(b'\n');assert!(ReadyParser::new(&remote,"nonce").feed(&line).is_err());
        let mut line=spec().ready_line("nonce",123);line.push(b'\n');assert!(ReadyParser::new(&spec(),"nonce").feed(&line).is_err());
    }
    #[test]
    fn dynamic_is_loopback_socks_without_fixed_destination() {
        let dynamic=ForwardSpec{kind:ForwardKind::Dynamic,local_port:1080,target:String::new(),target_port:0};
        assert!(dynamic.validate().is_ok());assert_eq!(dynamic.argument(),"127.0.0.1:1080");assert_eq!(dynamic.kind.flag(),"-D");
        let mut line=dynamic.ready_line("nonce",1080);line.push(b'\n');assert!(ReadyParser::new(&dynamic,"nonce").feed(&line).unwrap().is_some());
    }
    #[test]
    fn validates_tcp_destinations_without_shell_or_socket_syntax() {
        for host in ["db.internal","127.0.0.1","2001:db8::1","socks","db.example."] { let mut value=spec();value.target=host.into();assert!(value.validate().is_ok(),"{host}"); }
        for host in ["","-option","host:123","/tmp/socket","[::1]","db\nname","db;whoami","*.test","a..b"] { let mut value=spec();value.target=host.into();assert!(value.validate().is_err(),"{host}"); }
    }
}
