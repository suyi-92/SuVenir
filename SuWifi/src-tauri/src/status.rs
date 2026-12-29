use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    settings::{ProbeScope, Settings},
    setup::{Result, ServiceInfo},
    storage::status::{is_stale, parse_status, stale_threshold, StatusAge},
};
use suwifi_win32::{
    scm,
    storage::{self, Files},
};
use uuid::Uuid;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceSnapshot {
    installed: bool,
    running: bool,
    automatic: bool,
    validation: &'static str,
    target: &'static str,
    target_scope: Option<ProbeScope>,
    state_text: String,
    detail: String,
    stale: bool,
    stale_after_seconds: u64,
    has_log: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reported_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    age_seconds: Option<u64>,
}

fn recovering(state: &str) -> bool {
    matches!(
        state,
        "复查网络" | "等待重试" | "正在尝试" | "原地复测" | "回到局域网" | "等待设备或服务"
    ) || state
        .strip_prefix("第 ")
        .and_then(|s| s.strip_suffix(" 轮"))
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}
fn snapshot(
    scm: Option<&ServiceInfo>,
    deployed: Option<&Settings>,
    body: &str,
    age_ms: u64,
    has_log: bool,
    events: &str,
) -> ServiceSnapshot {
    let parsed = parse_status(body, events);
    let state = parsed.as_ref().map_or("", |p| p.state);
    let running = scm.is_some_and(|s| s.running);
    let stale = running
        && !body.lines().next().unwrap_or_default().is_empty()
        && is_stale(age_ms, deployed);
    let summary = parsed.as_ref().map_or("", |s| s.validation);
    let validation = if !running {
        "unknown"
    } else {
        match summary {
            "服务账户配置检查通过" => "passed",
            "服务账户配置待复核" => "review",
            _ => "pending",
        }
    };
    let target = if running && !stale {
        match state {
            "联网正常" => "reachable",
            "未通过检测" | "连接请求失败" | "无线射频已关闭，等待开启" => {
                "unreachable"
            }
            s if recovering(s) => "recovering",
            _ => "unknown",
        }
    } else {
        "unknown"
    };
    ServiceSnapshot {
        installed: scm.is_some(),
        running,
        automatic: scm.is_some_and(ServiceInfo::automatic),
        validation,
        target,
        target_scope: deployed
            .filter(|_| target != "unknown")
            .map(super::commands::scope),
        state_text: state.into(),
        detail: parsed.as_ref().map_or("", |p| p.detail).into(),
        stale,
        stale_after_seconds: stale_threshold(deployed),
        has_log,
        reported_at: parsed
            .as_ref()
            .map(|s| s.time.format("%Y-%m-%d %H:%M:%S").to_string()),
        age_seconds: (running && parsed.is_some()).then_some(age_ms / 1000),
    }
}
fn millis(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn read(
    age: Arc<Mutex<StatusAge>>,
    origin: Instant,
    cancel: &CancelToken,
) -> Result<ServiceSnapshot> {
    let service = scm::query()?;
    let files = Files::machine()?;
    let deployed = files.snapshot();
    let (body, modified) = files.status()?.unwrap_or((String::new(), UNIX_EPOCH));
    let has_log = files.has_events().unwrap_or(false);
    let events = if has_log && !body.contains('\n') {
        files.events().ok().flatten().unwrap_or_default()
    } else {
        String::new()
    };
    let running = service.as_ref().is_some_and(|s| s.running);
    let elapsed = {
        let mut age = age.lock().map_err(|_| crate::state::worker_error())?;
        ensure_active(cancel)?;
        age.observe(
            running,
            &body,
            millis(modified),
            millis(SystemTime::now()),
            origin.elapsed().as_millis() as u64,
        )
    };
    Ok(snapshot(
        service.as_ref(),
        deployed.settings.as_ref(),
        &body,
        elapsed,
        has_log,
        &events,
    ))
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    Status,
    Events,
    PreviousEvents,
    Setup,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DiagnosticsRequest {
    source: Source,
    transaction_id: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsSnapshot {
    source: Source,
    #[serde(skip_serializing_if = "Option::is_none")]
    transaction_id: Option<String>,
    text: String,
    truncated: bool,
}
fn transaction(text: &str) -> Result<Uuid> {
    Uuid::parse_str(text)
        .ok()
        .filter(|id| text.len() == 32 && !id.is_nil())
        .ok_or_else(|| CoreError::new("invalidTransaction", "无效的部署事务 ID。"))
}
impl DiagnosticsRequest {
    pub fn read(self) -> Result<DiagnosticsSnapshot> {
        let id = self
            .transaction_id
            .as_deref()
            .map(transaction)
            .transpose()?;
        let text = match self.source {
            Source::Status => Files::machine()?.status()?.map(|s| s.0),
            Source::Events => Files::machine()?.events()?,
            Source::PreviousEvents => Files::machine()?.previous_events()?,
            Source::Setup => match id {
                Some(id) => storage::setup_detail(id)?,
                None => Files::machine()?.setup_log()?,
            },
        }
        .unwrap_or_default();
        Ok(self.result(text))
    }
    fn result(self, mut text: String) -> DiagnosticsSnapshot {
        const LIMIT: usize = 256 * 1024;
        let truncated = text.len() > LIMIT;
        if truncated {
            let first = text.ceil_char_boundary(text.len() - LIMIT);
            let start = text[first..]
                .find('\n')
                .filter(|i| first + i + 1 < text.len())
                .map_or(first, |i| first + i + 1);
            text.drain(..start);
        }
        DiagnosticsSnapshot {
            source: self.source,
            transaction_id: self.transaction_id,
            text,
            truncated,
        }
    }
}
#[cfg(test)]
#[path = "../../tests/native/desktop_status.rs"]
mod tests;
