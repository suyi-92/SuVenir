use crate::settings::{ProbeProtocol, ProbeTarget};
use std::io;

pub fn head(target: &ProbeTarget) -> Option<Vec<u8>> {
    if target.protocol != ProbeProtocol::Https {
        return None;
    }
    let mut host = target.tls_name()?;
    if target.port != 443 {
        host.push_str(&format!(":{}", target.port));
    }
    let path = target.path.as_deref()?;
    if !path.starts_with('/') || !path.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    Some(format!("HEAD {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n").into_bytes())
}

#[derive(Default)]
pub struct StatusReader {
    line: Vec<u8>,
    used: usize,
    hints: u8,
    headers: bool,
}

impl StatusReader {
    pub fn feed(&mut self, chunk: &[u8]) -> io::Result<Option<u32>> {
        let invalid = io::ErrorKind::InvalidData;
        for &byte in chunk {
            self.used += 1;
            if self.used > 8192 {
                return Err(invalid.into());
            }
            if byte != b'\n' {
                if self.line.last() == Some(&b'\r') {
                    return Err(invalid.into());
                }
                self.line.push(byte);
                continue;
            }
            if self.line.pop() != Some(b'\r') {
                return Err(invalid.into());
            }
            if self.headers {
                self.headers = !self.line.is_empty();
            } else {
                let mut fields = self.line.split(|&c| c == b' ');
                if !matches!(fields.next(), Some(b"HTTP/1.0" | b"HTTP/1.1")) {
                    return Err(invalid.into());
                }
                let field = fields.next().ok_or(invalid)?;
                if field.len() != 3 || !field.iter().all(u8::is_ascii_digit) {
                    return Err(invalid.into());
                }
                let code = field.iter().fold(0, |n, b| n * 10 + u32::from(b - b'0'));
                if code < 100 {
                    return Err(invalid.into());
                }
                if code >= 200 {
                    return Ok(Some(code));
                }
                self.hints += 1;
                if self.hints > 3 {
                    return Err(invalid.into());
                }
                self.headers = true;
            }
            self.line.clear();
        }
        if self.used >= 8192 {
            return Err(invalid.into());
        }
        Ok(None)
    }
}
