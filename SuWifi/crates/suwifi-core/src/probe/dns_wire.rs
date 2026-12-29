use crate::settings::domain_name;
use std::{
    collections::{HashMap, HashSet},
    io,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

#[derive(Debug, PartialEq, Eq)]
pub enum Answer {
    Truncated,
    Addresses(Vec<IpAddr>),
}

pub struct Question {
    wire: Vec<u8>,
    host: String,
    kind: u16,
}

impl Question {
    pub fn new(host: &str, ipv4: bool) -> Option<Self> {
        let host = domain_name(host)?.to_ascii_lowercase();
        let kind: u16 = if ipv4 { 1 } else { 28 };
        let mut wire = vec![0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        getrandom::fill(&mut wire[..2]).ok()?;
        for label in host.split('.') {
            wire.push(label.len() as u8);
            wire.extend(label.as_bytes());
        }
        wire.push(0);
        wire.extend(kind.to_be_bytes());
        wire.extend([0, 1]);
        Some(Self { wire, host, kind })
    }

    pub fn bytes(&self) -> &[u8] {
        &self.wire
    }

    pub fn parse(&self, packet: &[u8]) -> Option<Answer> {
        if packet.len() > 65535 || packet.get(..2)? != &self.wire[..2] {
            return None;
        }
        let mut p = Parser {
            packet,
            offset: 2,
            labels: HashSet::new(),
        };
        let flags = p.word()?;
        if flags & 0xf80f != 0x8000 || p.word()? != 1 {
            return None;
        }
        let answers = p.word()? as usize;
        let total = answers + p.word()? as usize + p.word()? as usize;
        if total > 512 || p.name()? != self.host || p.word()? != self.kind || p.word()? != 1 {
            return None;
        }
        if flags & 0x0200 != 0 {
            return Some(Answer::Truncated);
        }
        let mut aliases = HashMap::new();
        let mut records = Vec::new();
        for i in 0..total {
            let owner = p.name()?;
            let (kind, class) = (p.word()?, p.word()?);
            p.offset += 4;
            let len = p.word()? as usize;
            let end = p.offset + len;
            let data = packet.get(p.offset..end)?;
            if matches!(kind, 2 | 5 | 6 | 12 | 15 | 33 | 39) {
                p.offset += match kind {
                    15 => 2, // MX preference
                    33 => 6, // SRV priority, weight, port
                    _ => 0,
                };
                let alias = p.name()?;
                if kind == 6 {
                    p.name()?;
                    p.offset += 20; // SOA serial and four timers
                }
                if p.offset != end {
                    return None;
                }
                if i < answers && class == 1 && kind == 5 {
                    if alias.is_empty() || aliases.get(&owner).is_some_and(|old| old != &alias) {
                        return None;
                    }
                    aliases.insert(owner, alias);
                }
            } else if i < answers && class == 1 && kind == self.kind {
                let addr = if kind == 1 {
                    IpAddr::V4(Ipv4Addr::from(<[u8; 4]>::try_from(data).ok()?))
                } else {
                    IpAddr::V6(Ipv6Addr::from(<[u8; 16]>::try_from(data).ok()?))
                };
                records.push((owner, addr));
            }
            p.offset = end;
        }
        if p.offset != packet.len() {
            return None;
        }
        let mut host = &self.host;
        for _ in 0..16 {
            let Some(next) = aliases.get(host) else { break };
            host = next;
        }
        if aliases.contains_key(host) {
            return None;
        }
        Some(Answer::Addresses(
            records
                .into_iter()
                .filter_map(|(owner, ip)| (owner == *host).then_some(ip))
                .collect(),
        ))
    }
}

struct Parser<'a> {
    packet: &'a [u8],
    offset: usize,
    labels: HashSet<usize>,
}

impl Parser<'_> {
    fn word(&mut self) -> Option<u16> {
        let data = self.packet.get(self.offset..self.offset + 2)?;
        self.offset += 2;
        Some(u16::from_be_bytes([data[0], data[1]]))
    }

    fn name(&mut self) -> Option<String> {
        let mut pos = self.offset;
        let mut resume = None;
        let mut hops = 0;
        let mut name = String::new();
        loop {
            let len = *self.packet.get(pos)? as usize;
            self.labels.insert(pos);
            if len == 0 {
                self.offset = resume.unwrap_or(pos + 1);
                name.make_ascii_lowercase();
                return Some(name);
            }
            if len & 0xc0 == 0xc0 {
                let next = ((len & 63) << 8) | *self.packet.get(pos + 1)? as usize;
                hops += 1;
                if next >= pos || !self.labels.contains(&next) || hops > 16 {
                    return None;
                }
                resume.get_or_insert(pos + 2);
                pos = next;
                continue;
            }
            if len > 63 {
                return None;
            }
            pos += 1;
            let label = self.packet.get(pos..pos + len)?;
            if !label.iter().all(|b| b.is_ascii_graphic() && *b != b'.') {
                return None;
            }
            if !name.is_empty() {
                name.push('.');
            }
            name.push_str(std::str::from_utf8(label).ok()?);
            if name.len() > 253 {
                return None;
            }
            pos += len;
        }
    }
}

pub async fn tcp_query<S: AsyncRead + AsyncWrite + Unpin>(
    stream: &mut S,
    question: &[u8],
) -> io::Result<Vec<u8>> {
    let len = u16::try_from(question.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
    stream.write_u16(len).await?;
    stream.write_all(question).await?;
    let mut packet = vec![0; stream.read_u16().await? as usize];
    stream.read_exact(&mut packet).await?;
    Ok(packet)
}
