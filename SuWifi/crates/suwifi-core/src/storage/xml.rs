use super::baseline::ConfigBaseline;
use crate::{error::CoreError, identity::normalize, settings::*};
use quick_xml::{
    escape::{partial_escape, unescape},
    events::{BytesStart, Event},
    Reader, XmlVersion,
};
use std::{
    collections::HashMap,
    fmt::{Debug, Write},
};
use uuid::Uuid;

pub const XML_LIMIT: usize = 100_000;

#[derive(Clone, Copy)]
pub enum EncodeMode<'a> {
    Submission(&'a ConfigBaseline),
    Deployed(Uuid),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum DecodeMode<'a> {
    Submission(Option<&'a Settings>),
    Deployed,
}

#[derive(Debug)]
pub struct DecodedSettings {
    pub baseline: ConfigBaseline,
    pub settings: Settings,
}

fn invalid() -> CoreError {
    CoreError::new("invalidXml", "配置 XML 无效。")
}

fn attribute(xml: &mut String, key: &str, value: &str) {
    write!(
        xml,
        " {key}=\"{}\"",
        partial_escape(value).replace('"', "&quot;")
    )
    .unwrap();
}

fn check_size(xml: &str) -> Result<(), CoreError> {
    if xml.encode_utf16().count() > XML_LIMIT {
        return Err(CoreError::new("xmlTooLarge", "配置文件过大。"));
    }
    Ok(())
}

pub fn encode_settings(s: &Settings, mode: EncodeMode<'_>) -> Result<String, CoreError> {
    s.validate()?;
    let mut xml = String::from("<SuWifi");
    match mode {
        EncodeMode::Deployed(id) => attribute(&mut xml, "generation", &id.simple().to_string()),
        EncodeMode::Submission(baseline) => match baseline {
            ConfigBaseline::Missing => attribute(&mut xml, "create", "true"),
            ConfigBaseline::Corrupt => attribute(&mut xml, "repair", "true"),
            ConfigBaseline::Valid { generation } => attribute(&mut xml, "generation", generation),
            ConfigBaseline::Unreadable { .. } => {
                return Err(CoreError::new(
                    "unreadable",
                    "配置暂时无法读取，请刷新后重试。",
                ))
            }
        },
    }
    write!(
        xml,
        " adapter=\"{}\" bySignal=\"{}\" interval=\"{}\" failures=\"{}\" \
         joinSeconds=\"{}\" roundDelay=\"{}\" preset=\"{:?}\" family=\"{:?}\">",
        s.adapter,
        s.by_signal,
        s.interval,
        s.failures,
        s.join_seconds,
        s.round_delay,
        s.preset,
        s.family
    )
    .unwrap();
    for t in &s.targets {
        write!(xml, "\r\n  <target protocol=\"{:?}\"", t.protocol).unwrap();
        attribute(&mut xml, "host", &t.host);
        write!(xml, " port=\"{}\"", t.port).unwrap();
        if let Some(scope) = t.explicit_scope {
            write!(xml, " scope=\"{scope:?}\"").unwrap();
        }
        if t.expected_status != 0 {
            write!(xml, " expectedStatus=\"{}\"", t.expected_status).unwrap();
        }
        if t.protocol != ProbeProtocol::Tcp {
            if let Some(name) = t.sni_host.as_deref().filter(|s| !s.is_empty()) {
                attribute(&mut xml, "sni", name);
            }
        }
        if t.protocol == ProbeProtocol::Https {
            attribute(&mut xml, "path", t.path.as_deref().unwrap_or("/"));
        }
        xml.push_str(" />");
    }
    for p in &s.profiles {
        xml.push_str("\r\n  <profile");
        if p.allow_open {
            attribute(&mut xml, "allowOpen", "true");
        }
        for (key, value) in [("ssid", &p.ssid_hex), ("auth", &p.auth_tag)] {
            let normalized = normalize(value.as_deref());
            if !normalized.is_empty() {
                attribute(&mut xml, key, &normalized);
            }
        }
        write!(xml, ">{}</profile>", partial_escape(&p.name)).unwrap();
    }
    xml.push_str("\r\n</SuWifi>");
    if matches!(mode, EncodeMode::Deployed(_)) {
        check_size(&xml)?;
    }
    Ok(xml)
}

struct Attributes(HashMap<String, String>);

impl Attributes {
    fn read(tag: &BytesStart<'_>) -> Result<Self, CoreError> {
        let mut fields = HashMap::new();
        for item in tag.attributes() {
            let attr = item.map_err(|_| invalid())?;
            if attr.value.contains('<') {
                return Err(invalid());
            }
            let value = attr
                .normalized_value(XmlVersion::Implicit1_0)
                .map_err(|_| invalid())?;
            fields.insert(attr.key.0.to_owned(), value.into_owned());
        }
        Ok(Self(fields))
    }

    fn take(&mut self, field: &str) -> Option<String> {
        self.0.remove(field)
    }

    fn number(&mut self, key: &'static str, default: u32) -> Result<u32, CoreError> {
        match self.take(key) {
            Some(s) => s.trim().parse().map_err(|_| invalid().field(key)),
            None => Ok(default),
        }
    }

    fn boolean(&mut self, key: &'static str) -> Result<Option<bool>, CoreError> {
        match self.take(key).as_deref().map(str::trim) {
            Some("true" | "1") => Ok(Some(true)),
            Some("false" | "0") => Ok(Some(false)),
            None => Ok(None),
            _ => Err(invalid().field(key)),
        }
    }

    fn choice<T: Copy + Debug>(
        &mut self,
        key: &'static str,
        choices: &[T],
    ) -> Result<Option<T>, CoreError> {
        let Some(value) = self.take(key) else {
            return Ok(None);
        };
        choices
            .iter()
            .copied()
            .find(|item| format!("{item:?}").eq_ignore_ascii_case(value.trim()))
            .map(Some)
            .ok_or_else(|| invalid().field(key))
    }

    fn finish(self) -> Result<(), CoreError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}

fn root(mut a: Attributes, mode: DecodeMode<'_>) -> Result<DecodedSettings, CoreError> {
    let create = a.boolean("create")?;
    let repair = a.boolean("repair")?;
    let generation = a.take("generation");
    let baseline = match (mode, create, repair, generation) {
        (DecodeMode::Submission(_), Some(true), None, None) => ConfigBaseline::Missing,
        (DecodeMode::Submission(_), None, Some(true), None) => ConfigBaseline::Corrupt,
        (_, None, None, generation) => ConfigBaseline::Valid {
            generation: generation.unwrap_or_default(),
        },
        _ => return Err(invalid()),
    };
    let defaults = Settings::default();
    let adapter = Uuid::parse_str(&a.take("adapter").ok_or_else(invalid)?)
        .map_err(|_| invalid().field("adapter"))?;
    let settings = Settings {
        adapter: adapter.to_string(),
        by_signal: a.boolean("bySignal")?.unwrap_or(false),
        interval: a.number("interval", defaults.interval)?,
        failures: a.number("failures", defaults.failures)?,
        join_seconds: a.number("joinSeconds", defaults.join_seconds)?,
        round_delay: a.number("roundDelay", defaults.round_delay)?,
        preset: a
            .choice(
                "preset",
                &[ProbePreset::China, ProbePreset::Global, ProbePreset::Custom],
            )?
            .unwrap_or(defaults.preset),
        family: a
            .choice(
                "family",
                &[
                    AddressFamilyPolicy::Any,
                    AddressFamilyPolicy::IPv4Only,
                    AddressFamilyPolicy::IPv6Only,
                ],
            )?
            .unwrap_or(defaults.family),
        ..defaults
    };
    a.finish()?;
    Ok(DecodedSettings { baseline, settings })
}

fn target(mut a: Attributes) -> Result<ProbeTarget, CoreError> {
    let protocol = a
        .choice(
            "protocol",
            &[ProbeProtocol::Tls, ProbeProtocol::Https, ProbeProtocol::Tcp],
        )?
        .unwrap_or(ProbeProtocol::Tls);
    let mut t = ProbeTarget {
        protocol,
        host: a.take("host").ok_or_else(invalid)?,
        port: a.number("port", 443)?,
        sni_host: a.take("sni"),
        path: a.take("path"),
        original_path: None,
        expected_status: a.number("expectedStatus", 0)?,
        explicit_scope: a.choice("scope", &[ProbeScope::Internet, ProbeScope::Lan])?,
    };
    if protocol == ProbeProtocol::Https {
        t.path.get_or_insert_with(|| "/".into());
    } else {
        t.path = None;
    }
    if protocol == ProbeProtocol::Tcp {
        t.sni_host = None;
    }
    a.finish()?;
    Ok(t)
}

fn candidate(mut a: Attributes) -> Result<Candidate, CoreError> {
    let mut fingerprint = |key| {
        let value = normalize(a.take(key).as_deref());
        (!value.is_empty()).then_some(value)
    };
    let p = Candidate {
        name: String::new(),
        ssid_hex: fingerprint("ssid"),
        auth_tag: fingerprint("auth"),
        allow_open: a.boolean("allowOpen")?.unwrap_or(false),
    };
    a.finish()?;
    Ok(p)
}

pub fn decode_settings(xml: &str, mode: DecodeMode<'_>) -> Result<DecodedSettings, CoreError> {
    check_size(xml)?;
    if xml.chars().any(|c| {
        matches!(c, '\u{fffe}' | '\u{ffff}') || (c < ' ' && !matches!(c, '\n' | '\r' | '\t'))
    }) {
        return Err(invalid());
    }
    let mut reader = Reader::from_str(xml.trim_start_matches('\u{feff}'));
    reader.config_mut().expand_empty_elements = true;
    reader.config_mut().check_comments = true;
    let mut decoded: Option<DecodedSettings> = None;
    let mut depth = 0;
    let mut profile: Option<Candidate> = None;
    let mut first = true;
    loop {
        match reader.read_event().map_err(|_| invalid())? {
            Event::Decl(d) if first => {
                if d.version().map_err(|_| invalid())? != "1.0"
                    || d.encoding()
                        .transpose()
                        .map_err(|_| invalid())?
                        .is_some_and(|s| !s.eq_ignore_ascii_case("utf-8"))
                {
                    return Err(invalid());
                }
            }
            Event::Start(tag) => {
                let attrs = Attributes::read(&tag)?;
                match (depth, tag.name().0) {
                    (0, "SuWifi") if decoded.is_none() => decoded = Some(root(attrs, mode)?),
                    (1, "target") => decoded
                        .as_mut()
                        .ok_or_else(invalid)?
                        .settings
                        .targets
                        .push(target(attrs)?),
                    (1, "profile") => profile = Some(candidate(attrs)?),
                    _ => return Err(invalid()),
                }
                depth += 1;
            }
            Event::Text(t) => {
                if t.contains("]]>") {
                    return Err(invalid());
                }
                if let Some(p) = &mut profile {
                    p.name.push_str(&t);
                } else if !t.trim().is_empty() {
                    return Err(invalid());
                }
            }
            Event::CData(t) => profile.as_mut().ok_or_else(invalid)?.name.push_str(&t),
            Event::GeneralRef(r) => {
                let value = format!("&{};", &*r);
                profile
                    .as_mut()
                    .ok_or_else(invalid)?
                    .name
                    .push_str(&unescape(&value).map_err(|_| invalid())?);
            }
            Event::End(_) => {
                if let Some(p) = profile.take() {
                    decoded
                        .as_mut()
                        .ok_or_else(invalid)?
                        .settings
                        .profiles
                        .push(p);
                }
                depth -= 1;
            }
            Event::Comment(_) => {}
            Event::Eof if depth == 0 => break,
            _ => return Err(invalid()),
        }
        first = false;
    }
    let mut result = decoded.ok_or_else(invalid)?;
    match mode {
        DecodeMode::Deployed => {
            for target in &mut result.settings.targets {
                if target.path.as_ref().is_some_and(|path| path.len() > 256) {
                    target.original_path.clone_from(&target.path);
                }
            }
        }
        DecodeMode::Submission(Some(previous)) => result.settings.restore_legacy_paths(previous),
        DecodeMode::Submission(None) => {}
    }
    result.settings.validate()?;
    Ok(result)
}
