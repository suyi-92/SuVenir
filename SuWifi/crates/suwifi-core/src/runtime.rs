use crate::{
    clock::{ensure_active, CancelToken, Clock},
    error::CoreError,
    identity::Profile,
    plan::{make_plan, Plan, ScanResult},
    policy::authorized,
    probe::{Health, ProbeMode},
    settings::Settings,
};

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct LinkState {
    pub connected_profile: Option<String>,
    pub has_valid_ip: bool,
    pub lan_reachable: bool,
    pub radio_off: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkMode {
    AssociationOnly,
    Full,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    pub state: String,
    pub detail: String,
    pub log: bool,
}

pub trait KeeperRuntime: Clock {
    fn check(
        &mut self,
        mode: ProbeMode,
        budget_ms: u32,
        cancel: &CancelToken,
    ) -> Result<Health, CoreError>;
    fn observe_link(
        &mut self,
        mode: LinkMode,
        budget_ms: u32,
        cancel: &CancelToken,
    ) -> Result<LinkState, CoreError>;
    fn profiles(&mut self, cancel: &CancelToken) -> Result<Vec<Profile>, CoreError>;
    fn scan(&mut self, cancel: &CancelToken) -> Result<ScanResult, CoreError>;
    fn make_plan(&mut self, settings: &Settings, cancel: &CancelToken) -> Result<Plan, CoreError> {
        let profiles = self.profiles(cancel)?;
        ensure_active(cancel)?;
        let signals = if settings.by_signal && profiles.iter().any(|p| authorized(settings, p)) {
            Some(self.scan(cancel)?)
        } else {
            None
        };
        ensure_active(cancel)?;
        Ok(make_plan(settings, &profiles, signals))
    }
    /// Re-read the named profile and check authorization on the same handle before each request.
    fn connect(&mut self, candidate: &Profile, cancel: &CancelToken) -> Result<u32, CoreError>;
    fn report(&mut self, report: Report);
}
