use crate::settings::Settings;
use chrono::NaiveDateTime;

pub const HEARTBEAT_SECONDS: u64 = 60;
const FORMAT: &str = "%Y-%m-%d %H:%M:%S";

pub fn stale_threshold(deployed: Option<&Settings>) -> u64 {
    let (interval, delay) = deployed.map_or((8, 15), |s| (s.interval, s.round_delay));
    HEARTBEAT_SECONDS
        .max(120)
        .max(interval.into())
        .max(delay.into())
        + 60
}

pub fn is_stale(age_ms: u64, deployed: Option<&Settings>) -> bool {
    age_ms > stale_threshold(deployed) * 1000
}

#[derive(Default)]
pub struct StatusAge {
    last: Option<(String, u64)>,
    initial_ms: u64,
    observed_ms: u64,
}

impl StatusAge {
    pub fn observe(
        &mut self,
        running: bool,
        text: &str,
        modified_ms: u64,
        utc_ms: u64,
        elapsed_ms: u64,
    ) -> u64 {
        if !running || text.is_empty() {
            self.last = None;
            return 0;
        }
        if !self
            .last
            .as_ref()
            .is_some_and(|(body, stamp)| body == text && *stamp == modified_ms)
        {
            self.initial_ms = if self.last.is_none() {
                utc_ms.saturating_sub(modified_ms)
            } else {
                0
            };
            self.observed_ms = elapsed_ms;
            self.last = Some((text.to_owned(), modified_ms));
        }
        self.initial_ms
            .saturating_add(elapsed_ms.saturating_sub(self.observed_ms))
    }
}

pub fn should_write(
    state: &str,
    log_event: bool,
    last_online_ms: Option<u64>,
    now_ms: u64,
) -> bool {
    log_event
        || state != "联网正常"
        || last_online_ms.is_none_or(|last| now_ms.saturating_sub(last) >= HEARTBEAT_SECONDS * 1000)
}

pub fn format_status(
    time: NaiveDateTime,
    state: &str,
    detail: &str,
    validation: Option<&str>,
) -> String {
    let clean = |s: &str| s.replace(['\r', '\n'], " ");
    let mut text = format!(
        "{}  {}  {}",
        time.format(FORMAT),
        clean(state),
        clean(detail)
    );
    if let Some(summary) = validation {
        text.push('\n');
        text.push_str(&clean(summary));
    }
    text
}

#[derive(Debug, PartialEq, Eq)]
pub struct Status<'a> {
    pub time: NaiveDateTime,
    pub state: &'a str,
    pub detail: &'a str,
    pub validation: &'a str,
}

fn columns(line: &str) -> Option<(NaiveDateTime, &str, &str)> {
    let mut parts = line.splitn(3, "  ");
    let stamp = parts.next()?;
    if stamp.len() != 19 {
        return None;
    }
    Some((
        NaiveDateTime::parse_from_str(stamp, FORMAT).ok()?,
        parts.next()?,
        parts.next()?,
    ))
}

pub fn legacy_validation(events: &str) -> &'static str {
    let mut summary = "等待服务账户校验";
    for line in events.lines().rev() {
        let Some((_, state, _)) = columns(line) else {
            continue;
        };
        match state {
            "已停止" => return "",
            "服务启动" => return summary,
            "配置检查通过" => summary = "服务账户配置检查通过",
            "启动检查" => summary = "服务账户配置待复核",
            _ => {}
        }
    }
    ""
}

pub fn parse_status<'a>(text: &'a str, events: &str) -> Option<Status<'a>> {
    let mut lines = text.split('\n');
    let (time, state, detail) = columns(lines.next()?.trim_end_matches('\r'))?;
    let validation = lines
        .next()
        .map(str::trim)
        .unwrap_or_else(|| legacy_validation(events));
    Some(Status {
        time,
        state,
        detail,
        validation,
    })
}
