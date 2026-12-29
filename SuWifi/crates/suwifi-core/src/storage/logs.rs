use chrono::{DateTime, FixedOffset, SecondsFormat};
use uuid::Uuid;

pub const MAX_LOG: usize = 1_048_576;
pub const MAX_LINE: usize = 4096;

pub fn event_line(message: &str) -> String {
    let mut line = message.replace(['\r', '\n'], " ");
    line.truncate(line.floor_char_boundary(MAX_LINE - 2));
    line.push_str("\r\n");
    line
}

pub fn should_rotate(current_bytes: usize, next_bytes: usize) -> bool {
    current_bytes.saturating_add(next_bytes) > MAX_LOG
}

pub fn record_setup(previous: &str, id: Uuid, time: DateTime<FixedOffset>, detail: &str) -> String {
    let mut lines: Vec<_> = previous.lines().rev().take(15).collect();
    lines.reverse();
    let mut result: String = lines.into_iter().map(event_line).collect();
    let stamp = time.to_rfc3339_opts(SecondsFormat::AutoSi, false);
    result.push_str(&event_line(&format!("{} {stamp}  {detail}", id.simple())));
    result
}

pub fn setup_detail(log: &str, id: Uuid) -> Option<&str> {
    let prefix = format!("{} ", id.simple());
    log.lines().rev().find(|s| s.starts_with(&prefix))
}
