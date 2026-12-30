use std::{collections::HashMap, sync::Arc};
use suwifi_core::{
    clock::{CancelToken, Clock, ResumeSignal},
    engine::{backoff_seconds, run_engine},
    error::CoreError,
    identity::Profile,
    plan::{ScanResult, ScanState},
    probe::{Health, ProbeMode},
    runtime::{KeeperRuntime, LinkMode, LinkState, Report},
    settings::{Candidate, Settings},
};

fn cfg(order: &str) -> Settings {
    Settings {
        adapter: "10000000-0000-0000-0000-000000000001".into(),
        profiles: order
            .chars()
            .map(|name| Candidate {
                name: name.to_string(),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    }
}

fn profile(name: &str) -> Profile {
    Profile::from_metadata(name,0,0x20021,0,"<WLANProfile><SSID><hex>41</hex></SSID><authEncryption><authentication>OWE</authentication><encryption>AES</encryption></authEncryption></WLANProfile>")
}

struct Fake {
    time: u64,
    until: u64,
    stop: CancelToken,
    resume: Arc<ResumeSignal>,
    profiles: Vec<Profile>,
    signals: HashMap<String, u8>,
    scans: usize,
    plans: Vec<u64>,
    attempts: Vec<(usize, u64, String)>,
    checks: Vec<(u64, u32)>,
    links: Vec<(u64, u32)>,
    backoffs: Vec<u64>,
    reports: Vec<Report>,
    check_cost: u32,
    link_cost: u32,
    scan_cost: u32,
    code: u32,
    drifts: usize,
    health: fn(&mut Fake) -> Result<bool, CoreError>,
    link: fn(&Fake) -> LinkState,
    on_wait: fn(&mut Fake),
    on_scan: fn(&mut Fake),
}

impl Fake {
    fn new(cfg: &Settings, seconds: u64) -> Self {
        Self {
            time: 0,
            until: seconds * 1000,
            stop: CancelToken::new(),
            resume: Arc::default(),
            profiles: cfg.profiles.iter().map(|c| profile(&c.name)).collect(),
            signals: HashMap::new(),
            scans: 0,
            plans: vec![],
            attempts: vec![],
            checks: vec![],
            links: vec![],
            backoffs: vec![],
            reports: vec![],
            check_cost: 0,
            link_cost: 0,
            scan_cost: 0,
            code: 0,
            drifts: 0,
            health: |_| Ok(false),
            link: |_| LinkState::default(),
            on_wait: |_| (),
            on_scan: |_| (),
        }
    }
    fn run(&mut self, cfg: &Settings) {
        let stop = self.stop.clone();
        let resume = self.resume.clone();
        run_engine(cfg, self, &stop, &resume).unwrap();
        assert!(stop.is_cancelled());
    }
    fn requests(&self, round: usize) -> String {
        self.attempts
            .iter()
            .filter(|(r, _, _)| *r == round)
            .map(|(_, _, n)| n.as_str())
            .collect()
    }
    fn last(&self) -> Option<&str> {
        self.attempts.last().map(|(_, _, n)| n.as_str())
    }
    fn event(&self, state: &str) -> bool {
        self.reports.iter().any(|r| r.state == state)
    }
}
impl Clock for Fake {
    fn now_ms(&self) -> u64 {
        self.time
    }
    fn wait_ms(&mut self, ms: u64, cancel: &CancelToken) -> Result<(), CoreError> {
        (self.on_wait)(self);
        if !cancel.is_cancelled() {
            self.time += ms;
            if self.time >= self.until {
                self.stop.cancel();
            }
        }
        Ok(())
    }
}
impl KeeperRuntime for Fake {
    fn check(
        &mut self,
        mode: ProbeMode,
        budget: u32,
        _: &CancelToken,
    ) -> Result<Health, CoreError> {
        assert_eq!(mode, ProbeMode::Normal);
        assert!((1..=4000).contains(&budget));
        self.checks.push((self.time, budget));
        self.time += u64::from(self.check_cost.min(budget));
        Ok(Health {
            online: self.check_cost <= budget && (self.health)(self)?,
            detail: "模拟".into(),
        })
    }
    fn observe_link(
        &mut self,
        mode: LinkMode,
        budget: u32,
        _: &CancelToken,
    ) -> Result<LinkState, CoreError> {
        assert!((1..=800).contains(&budget));
        if mode == LinkMode::Full {
            self.links.push((self.time, budget));
            self.time += u64::from(self.link_cost.min(budget));
            Ok((self.link)(self))
        } else {
            Ok(LinkState {
                connected_profile: (self.link)(self).connected_profile,
                ..Default::default()
            })
        }
    }
    fn profiles(&mut self, _: &CancelToken) -> Result<Vec<Profile>, CoreError> {
        self.plans.push(self.time);
        Ok(self.profiles.clone())
    }
    fn scan(&mut self, _: &CancelToken) -> Result<ScanResult, CoreError> {
        self.scans += 1;
        self.time += u64::from(self.scan_cost);
        (self.on_scan)(self);
        Ok(ScanResult {
            quality: self.signals.clone(),
            nearby: Vec::new(),
            state: ScanState::Fresh,
        })
    }
    fn connect(&mut self, p: &Profile, _: &CancelToken) -> Result<u32, CoreError> {
        self.attempts
            .push((self.plans.len(), self.time, p.name.clone()));
        Ok(self.code)
    }
    fn report(&mut self, report: Report) {
        if report.state == "等待重试" {
            self.backoffs.push(self.time);
        }
        self.reports.push(report);
    }
}

#[test]
fn denied_association_metadata_does_not_reset_probe_failures() {
    let mut s = cfg("A");
    s.failures = 3;
    s.interval = 3;
    let mut f = Fake::new(&s, 30);
    // The Win32 adapter supplies no profile on ERROR_ACCESS_DENIED, but IP data is available.
    f.link = |_| LinkState {
        connected_profile: None,
        has_valid_ip: true,
        ..Default::default()
    };
    f.run(&s);
    assert_eq!(f.plans.first(), Some(&26_000));
    assert_eq!(f.requests(1), "A");
    assert!(!f.event("等待设备或服务"));
}

#[test]
fn plan_filters_before_scan_and_stably_ranks_zero_above_missing() {
    let mut s = cfg("ABCDE");
    let mut f = Fake::new(&s, 0);
    f.profiles.reverse();
    f.signals = HashMap::from([("D".into(), 80), ("B".into(), 80), ("E".into(), 0)]);
    let token = CancelToken::new();
    let plan = |f: &mut Fake, s: &Settings| {
        f.make_plan(s, &token)
            .unwrap()
            .items
            .into_iter()
            .map(|p| p.name)
            .collect::<String>()
    };
    assert_eq!(plan(&mut f, &s), "ABCDE");
    assert_eq!(f.scans, 0);
    s.by_signal = true;
    assert_eq!(plan(&mut f, &s), "BDEAC");
    f.profiles[1].ssid_hex = "FF".into();
    s.profiles[3].ssid_hex = Some("41".into());
    assert_eq!(plan(&mut f, &s), "BEAC");
    for p in &mut f.profiles {
        p.metadata_error = 170;
    }
    assert_eq!(plan(&mut f, &s), "");
    assert_eq!(f.scans, 2);
}

#[test]
fn steady_online_events_are_throttled_for_thirty_minutes() {
    let s = cfg("A");
    let mut f = Fake::new(&s, 1821);
    f.health = |_| Ok(true);
    f.run(&s);
    let online: Vec<_> = f.reports.iter().filter(|r| r.state == "联网正常").collect();
    assert_eq!(online.len(), f.checks.len());
    let events: Vec<_> = online
        .iter()
        .zip(&f.checks)
        .filter(|(r, _)| r.log)
        .map(|(_, check)| check.0)
        .collect();
    assert_eq!(events, [20_000, 1_820_000]);
}

#[test]
fn engine_online_never_scans_or_switches_and_failure_count_resets_on_error() {
    let s = cfg("A");
    let mut f = Fake::new(&s, 49);
    f.health = |f| match f.checks.len() {
        1 | 2 => Ok(true),
        4 => Err(CoreError::new("api", "模拟")),
        _ => Ok(false),
    };
    f.run(&s);
    assert_eq!(
        f.checks.iter().map(|p| p.0).collect::<Vec<_>>(),
        [20000, 28000, 36000, 39000]
    );
    assert!(f.event("等待设备或服务"));
    assert!(f.plans.is_empty() && f.attempts.is_empty());
    assert_eq!(
        f.reports
            .iter()
            .filter(|r| r.state == "联网正常" && r.log)
            .count(),
        1
    );
    let mut f = Fake::new(&s, 44);
    f.health = |f| {
        if f.checks.len() == 2 {
            Err(CoreError::new("api", "模拟"))
        } else {
            Ok(false)
        }
    };
    f.run(&s);
    assert_eq!(
        f.checks.iter().map(|p| p.0).collect::<Vec<_>>(),
        [20000, 23000, 38000, 41000]
    );
    assert!(f.plans.is_empty());
}

#[test]
fn engine_radio_off_polls_and_restarts_grace() {
    let s = cfg("AB");
    let mut f = Fake::new(&s, 90);
    f.link = |f| LinkState {
        radio_off: f.time < 50000,
        ..Default::default()
    };
    f.health = |f| Ok(f.time >= 70000);
    f.run(&s);
    assert_eq!(f.links, [(20000, 800), (35000, 800), (50000, 800)]);
    assert_eq!(f.checks[1].0, 70000);
    assert!(f.plans.is_empty());
    let mut f = Fake::new(&s, 100);
    f.link = |_| LinkState {
        radio_off: true,
        ..Default::default()
    };
    f.run(&s);
    assert_eq!(f.checks.len(), 1);
    assert_eq!(
        f.reports
            .iter()
            .filter(|r| r.state.contains("射频"))
            .map(|r| r.log)
            .collect::<Vec<_>>(),
        [true, false]
    );
}

#[test]
fn engine_rechecks_before_switch_and_waits_one_second_after_refusal() {
    let s = cfg("AB");
    let mut f = Fake::new(&s, 35);
    f.health = |f| Ok(!f.plans.is_empty());
    f.run(&s);
    assert!(f.event("联网正常") && f.attempts.is_empty());
    let mut f = Fake::new(&s, 35);
    f.code = 5;
    f.run(&s);
    assert_eq!(f.attempts, [(1, 26000, "A".into()), (1, 27000, "B".into())]);
    assert_eq!(f.backoffs, [28000]);
}

fn drift(stable: bool) -> Fake {
    let s = cfg("AB");
    let mut f = Fake::new(&s, 70);
    f.link = |f| LinkState {
        connected_profile: Some(format!("AP-{}", f.drifts)),
        has_valid_ip: true,
        ..Default::default()
    };
    f.health = if stable {
        |f| {
            if f.attempts.len() == 1 {
                f.drifts = 1;
            }
            Ok(!f.attempts.is_empty())
        }
    } else {
        |f| {
            if f.attempts.len() == 1 {
                f.drifts += 1;
            }
            Ok(f.attempts.len() >= 2 || (1..=2).contains(&f.drifts))
        }
    };
    f.run(&s);
    assert_eq!(f.checks[4], f.checks[5]);
    assert_eq!(f.reports.last().unwrap().state, "联网正常");
    f
}

#[test]
fn engine_n24_one_drift_immediately_rechecks() {
    assert_eq!(drift(true).requests(1), "A");
}
#[test]
fn engine_n25_two_drifts_discard_both_successes() {
    assert_eq!(drift(false).requests(1), "AB");
}

#[test]
fn engine_n26_empty_plan_exact_backoff() {
    let s = cfg("A");
    let mut f = Fake::new(&s, 400);
    f.profiles.clear();
    f.run(&s);
    assert!(f.attempts.is_empty());
    assert_eq!(f.plans, [26000, 41000, 71000, 131000, 251000, 371000]);
    for base in [5, 6, 7] {
        assert_eq!(
            [1, 2, 3, 4, 5, 6, 1000].map(|r| backoff_seconds(base, r)),
            [base, base * 2, base * 4, base * 8, base * 16, 120, 120]
        );
    }
}

#[test]
fn engine_n27_delay_above_cap() {
    let mut s = cfg("A");
    s.round_delay = 300;
    let mut f = Fake::new(&s, 650);
    f.profiles.clear();
    f.run(&s);
    assert_eq!(f.plans, [26000, 326000, 626000]);
}

#[test]
fn engine_n28_last_link_has_200ms_no_late_probe_or_radio_poll() {
    let mut s = cfg("A");
    s.join_seconds = 12;
    let mut f = Fake::new(&s, 75);
    f.link_cost = 450;
    f.link = |f| LinkState {
        radio_off: f.links.last().is_some_and(|p| p.1 == 200),
        ..Default::default()
    };
    f.run(&s);
    let end = f.attempts[0].1 + 12000;
    assert_eq!(f.links.iter().rfind(|p| p.0 < end), Some(&(end - 200, 200)));
    assert_eq!(f.backoffs[0], end);
    assert!(!f.checks.iter().any(|p| p.0 == end));
    assert_eq!(f.plans[1], end + 15000);
}

#[test]
fn engine_slow_scan_and_check_consume_join_and_backoff_budgets() {
    let mut s = cfg("A");
    s.join_seconds = 8;
    s.by_signal = true;
    let mut f = Fake::new(&s, 80);
    f.check_cost = 3000;
    f.scan_cost = 2800;
    f.run(&s);
    assert_eq!(f.attempts[0].1 - f.plans[0], 5800);
    assert_eq!(f.backoffs[0] - f.attempts[0].1, 8000);
    assert_eq!(f.plans[1] - f.backoffs[0], 18000);
    for budget in [1000, 2000] {
        assert!(f.checks.iter().any(|p| p.1 == budget));
    }
    let mut f = Fake::new(&s, 70);
    f.profiles.clear();
    f.health = |f| Ok(f.time >= 41000);
    f.run(&s);
    assert_eq!(f.plans.len(), 1);
    assert!(f.event("联网正常"));
}

#[test]
fn engine_n29_sole_lan_candidate_gets_one_reconnect() {
    let mut s = cfg("A");
    s.join_seconds = 8;
    let mut f = Fake::new(&s, 300);
    f.link = |_| LinkState {
        connected_profile: Some("A".into()),
        has_valid_ip: true,
        lan_reachable: true,
        radio_off: false,
    };
    f.run(&s);
    assert!(f.plans.len() > 2 && f.event("原地复测"));
    assert_eq!(f.attempts.len(), 1);
    assert_eq!(f.requests(2), "A");
}

fn lan(f: &Fake) -> LinkState {
    LinkState {
        connected_profile: f.last().map(String::from),
        has_valid_ip: true,
        lan_reachable: f.last() == Some("A"),
        radio_off: false,
    }
}

#[test]
fn engine_n30_lan_rotation_ignores_new_signal_order() {
    let mut s = cfg("ACDEFB");
    s.join_seconds = 8;
    s.by_signal = true;
    let mut f = Fake::new(&s, 500);
    f.link = lan;
    f.health =
        |f| Ok(f.last() == Some("B") && f.attempts.iter().filter(|p| p.2 == "B").count() == 2);
    f.on_scan = |f| {
        if f.scans > 1 {
            f.signals.insert("B".into(), 100);
        }
    };
    f.run(&s);
    assert_eq!(f.plans.len(), 4);
    assert_eq!(
        [1, 2, 3, 4].map(|round| f.requests(round)),
        ["ACDEFBA", "CDA", "EFA", "B"]
    );
    assert_eq!(f.reports.last().unwrap().state, "联网正常");
}

#[test]
fn engine_lost_lan_restores_full_search() {
    let mut s = cfg("ACDEFB");
    s.join_seconds = 8;
    let mut f = Fake::new(&s, 140);
    f.link = |f| LinkState {
        lan_reachable: f.plans.len() == 1 && f.last() == Some("A"),
        ..lan(f)
    };
    f.run(&s);
    assert_eq!(f.requests(2), "ACDEFB");
}

#[test]
fn engine_n31_resume_interrupts_join_and_resets_failures() {
    let s = cfg("AB");
    let mut f = Fake::new(&s, 49);
    f.on_wait = |f| {
        if !f.attempts.is_empty() {
            f.on_wait = |_| ();
            f.resume.notify();
        }
    };
    f.run(&s);
    assert_eq!(f.attempts.len(), 1);
    assert_eq!(f.checks.last().unwrap().0 - f.attempts[0].1, 20000);
    assert!(f.reports.last().unwrap().detail.ends_with("1/3"));
    assert!(f.event("系统唤醒，等待无线重连"));
}

#[test]
fn engine_n31_resume_discards_success_and_interrupts_scan_and_backoff() {
    let mut s = cfg("A");
    s.by_signal = true;
    let mut f = Fake::new(&s, 43);
    f.health = |f| {
        if f.checks.len() == 2 {
            f.resume.notify();
        }
        Ok(f.checks.len() == 2)
    };
    f.run(&s);
    assert!(!f.event("联网正常"));
    assert!(f.reports.last().unwrap().state.starts_with("系统唤醒"));
    let mut f = Fake::new(&s, 45);
    f.on_scan = |f| f.resume.notify();
    f.run(&s);
    assert_eq!(f.scans, 1);
    assert!(f.attempts.is_empty() && f.reports.last().unwrap().state.starts_with("系统唤醒"));
    let mut f = Fake::new(&s, 46);
    f.profiles.clear();
    f.on_wait = |f| {
        if !f.backoffs.is_empty() {
            f.on_wait = |_| ();
            f.resume.notify();
        }
    };
    f.run(&s);
    assert_eq!(f.plans.len(), 1);
    assert!(f.reports.last().unwrap().state.starts_with("系统唤醒"));
}
