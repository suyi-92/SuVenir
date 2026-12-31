use serde::Deserialize;
use std::collections::HashMap;
use suwifi_core::{
    clock::{ensure_active, CancelToken},
    error::CoreError,
    setup::Result,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Job {
    Config,
    Adapters,
    Profiles,
    Link,
    Connect,
    AddProfile,
    ForgetProfile,
    Probe,
    Scan,
    Status,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Ticket {
    pub job: Job,
    pub adapter_guid: Option<String>,
    pub generation: u64,
    pub seq: u64,
}

impl Ticket {
    pub fn adapter(&self) -> Result<Uuid> {
        self.adapter_guid
            .as_deref()
            .filter(|v| v.len() == 36)
            .and_then(|v| Uuid::parse_str(v).ok())
            .filter(|v| !v.is_nil())
            .ok_or_else(|| {
                CoreError::new("invalidAdapter", "请选择有效的无线网卡。").field("adapterGuid")
            })
    }
}

#[derive(Default)]
pub struct Jobs {
    pub lifetime: CancelToken,
    entries: HashMap<Job, (Ticket, CancelToken)>,
}

impl Jobs {
    pub fn begin(&mut self, job: Job, req: Ticket) -> Result<CancelToken> {
        ensure_active(&self.lifetime)?;
        if req.job != job {
            return Err(CoreError::new("invalidTicket", "请求类型与命令不匹配。"));
        }
        if req.adapter_guid.is_some() || !matches!(job, Job::Config | Job::Adapters | Job::Status) {
            req.adapter()?;
        }
        if let Some((previous, token)) = self.entries.get(&job) {
            if (req.generation, req.seq) <= (previous.generation, previous.seq) {
                return Err(CoreError::new("cancelled", "请求已过期。"));
            }
            token.cancel();
        }
        let token = self.lifetime.child_token();
        self.entries.insert(job, (req, token.clone()));
        Ok(token)
    }
    pub fn cancel(&mut self, req: Ticket) {
        if let Some((active, token)) = self.entries.get(&req.job) {
            if active == &req {
                token.cancel();
                return;
            }
            if (req.generation, req.seq) <= (active.generation, active.seq) {
                return;
            }
            token.cancel();
        }
        // An IPC cancellation may reach the executor before the corresponding command.
        let cancelled = CancelToken::new();
        cancelled.cancel();
        self.entries.insert(req.job, (req, cancelled));
    }
}

#[cfg(test)]
#[path = "../../tests/native/desktop_jobs.rs"]
mod tests;
