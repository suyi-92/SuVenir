use crate::{
    clock::{ensure_active, CancelToken, ResumeSignal},
    error::CoreError,
    identity::Profile,
    policy::authorized,
    probe::ProbeMode,
    runtime::{KeeperRuntime, LinkMode, LinkState, Report},
    settings::Settings,
};

type Result<T> = std::result::Result<T, CoreError>;

pub fn backoff_seconds(base: u32, round: u32) -> u32 {
    base.max(120)
        .min(base.saturating_mul(1 << round.saturating_sub(1).min(8)))
}

struct Engine<'a, R> {
    cfg: &'a Settings,
    rt: &'a mut R,
    cycle: CancelToken,
    failures: u32,
    last_online: bool,
    last_log: u64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Attempt {
    Normal,
    Return,
    Reconnect,
}

fn local(link: &LinkState, candidate: &Profile) -> bool {
    link.connected_profile.as_deref() == Some(&candidate.name)
        && link.has_valid_ip
        && link.lan_reachable
}

impl<R: KeeperRuntime> Engine<'_, R> {
    fn report(&mut self, state: impl Into<String>, detail: impl Into<String>, log: bool) {
        self.rt.report(Report {
            state: state.into(),
            detail: detail.into(),
            log,
        });
    }

    fn wait(&mut self, ms: u64) -> Result<()> {
        ensure_active(&self.cycle)?;
        if ms > 0 {
            self.rt.wait_ms(ms, &self.cycle)?;
        }
        ensure_active(&self.cycle)
    }

    fn left(&self, end: u64) -> u64 {
        end.saturating_sub(self.rt.now_ms())
    }

    fn link(&mut self, end: u64, mode: LinkMode) -> Result<Option<LinkState>> {
        ensure_active(&self.cycle)?;
        let budget = self.left(end).min(800) as u32;
        if budget == 0 {
            return Ok(None);
        }
        let link = self.rt.observe_link(mode, budget, &self.cycle)?;
        ensure_active(&self.cycle)?;
        if self.left(end) == 0 {
            return Ok(None);
        }
        if link.radio_off {
            for poll in 0u64.. {
                if poll % 4 == 0 {
                    self.report("无线射频已关闭，等待开启", "每 15 秒检查一次", poll == 0);
                }
                self.wait(15000)?;
                let status = self.rt.observe_link(LinkMode::Full, 800, &self.cycle)?;
                ensure_active(&self.cycle)?;
                if !status.radio_off {
                    self.cycle.cancel();
                    break;
                }
            }
            ensure_active(&self.cycle)?;
        }
        Ok(Some(link))
    }

    fn online(&mut self, end: u64, before: Option<LinkState>) -> Result<bool> {
        let mut previous = before;
        for attempt in 0..2 {
            ensure_active(&self.cycle)?;
            let budget = self.left(end).min(4000) as u32;
            if budget == 0 {
                return Ok(false);
            }
            let health = self.rt.check(ProbeMode::Normal, budget, &self.cycle)?;
            ensure_active(&self.cycle)?;
            if !health.online || self.rt.now_ms() > end {
                return Ok(false);
            }
            if let Some(link) = previous {
                let Some(after) = self.link(end, LinkMode::AssociationOnly)? else {
                    return Ok(false);
                };
                if link.connected_profile != after.connected_profile {
                    if attempt == 1 {
                        return Ok(false);
                    }
                    previous = Some(after);
                    continue;
                }
            }
            let now = self.rt.now_ms();
            let log = !self.last_online || self.failures != 0 || now - self.last_log >= 1_800_000;
            let prefix = if self.failures != 0 {
                "网络已恢复，停止轮询。"
            } else {
                ""
            };
            self.report("联网正常", format!("{prefix}{}", health.detail), log);
            if log {
                self.last_log = now;
            }
            self.last_online = true;
            self.failures = 0;
            return Ok(true);
        }
        Ok(false)
    }

    fn recheck(&mut self) -> Result<bool> {
        let before = self.link(u64::MAX, LinkMode::AssociationOnly)?;
        self.online(u64::MAX, before)
    }

    fn try_candidate(
        &mut self,
        p: &Profile,
        fallback: &mut Option<Profile>,
        attempt: Attempt,
    ) -> Result<bool> {
        if self.recheck()? {
            return Ok(true);
        }
        let link = self.link(u64::MAX, LinkMode::Full)?.unwrap_or_default();
        let returning = attempt == Attempt::Return;
        let in_place = attempt != Attempt::Reconnect && local(&link, p);
        if in_place {
            if returning {
                return Ok(false);
            }
            fallback.get_or_insert_with(|| p.clone());
        } else {
            ensure_active(&self.cycle)?;
            let code = if authorized(self.cfg, p) {
                self.rt.connect(p, &self.cycle)?
            } else {
                5
            };
            ensure_active(&self.cycle)?;
            if code != 0 {
                self.report(
                    "连接请求失败",
                    format!("{}，Windows 错误 {code}", p.name),
                    true,
                );
                self.wait(1000)?;
                return Ok(false);
            }
        }
        let end = self.rt.now_ms() + u64::from(self.cfg.join_seconds) * 1000;
        let state = if returning {
            "回到局域网"
        } else if in_place {
            "原地复测"
        } else {
            "正在尝试"
        };
        self.report(
            state,
            format!("{}，等待获取地址并验证探测目标", p.name),
            true,
        );
        while self.left(end) > 0 {
            self.wait(self.left(end).min(2000))?;
            let Some(link) = self.link(end, LinkMode::Full)? else {
                break;
            };
            if local(&link, p) {
                if returning {
                    return Ok(false);
                }
                fallback.get_or_insert_with(|| p.clone());
            }
            if self.online(end, Some(link))? {
                return Ok(true);
            }
        }
        self.report("未通过检测", format!("{} 仍无法访问探测目标", p.name), true);
        Ok(false)
    }

    fn backoff(&mut self, round: u32) -> Result<bool> {
        let delay = backoff_seconds(self.cfg.round_delay, round);
        let end = self.rt.now_ms() + u64::from(delay) * 1000;
        self.report(
            "等待重试",
            format!("{delay} 秒后重新轮询，期间继续检测"),
            true,
        );
        while self.left(end) > 0 {
            let left = self.left(end);
            self.wait(if left > 5000 { 5000 } else { left / 2 })?;
            let Some(link) = self.link(end, LinkMode::Full)? else {
                break;
            };
            if self.online(end, Some(link))? {
                return Ok(true);
            }
            if left <= 5000 {
                self.wait(self.left(end))?;
                break;
            }
        }
        Ok(false)
    }

    fn sample<'a>(
        &self,
        available: &'a [Profile],
        fallback: &str,
        cursor: &mut usize,
    ) -> Vec<&'a Profile> {
        let mut batch = Vec::new();
        // Scans can reorder the plan each round. Only the configured order has a stable cursor.
        for _ in 0..self.cfg.profiles.len() {
            let name = &self.cfg.profiles[*cursor].name;
            *cursor = (*cursor + 1) % self.cfg.profiles.len();
            if name != fallback {
                if let Some(p) = available.iter().find(|p| p.name == *name) {
                    batch.push(p);
                }
                if batch.len() == 2 {
                    break;
                }
            }
        }
        batch
    }

    fn recover(&mut self) -> Result<()> {
        let mut fallback_name = None;
        let mut cursor = 0;
        let mut reconnected = false;
        let mut round = 1u32;
        loop {
            ensure_active(&self.cycle)?;
            if round > 1 && self.recheck()? {
                return Ok(());
            }
            let plan = self.rt.make_plan(self.cfg, &self.cycle)?;
            ensure_active(&self.cycle)?;
            let mut fallback = plan
                .items
                .iter()
                .find(|p| Some(&p.name) == fallback_name.as_ref())
                .cloned();
            if let Some(p) = &fallback {
                if !local(&self.link(u64::MAX, LinkMode::Full)?.unwrap_or_default(), p) {
                    fallback = None;
                }
            }
            let mut notice = plan.notice;
            let candidates = if let Some(p) = &fallback {
                notice.push_str(&format!("。保留局域网 {}，轮换抽检", p.name));
                self.sample(&plan.items, &p.name, &mut cursor)
            } else {
                plan.items.iter().collect()
            };
            let queue = candidates
                .iter()
                .map(|p| {
                    plan.signals
                        .as_ref()
                        .and_then(|s| s.quality.get(&p.name))
                        .map_or_else(|| p.name.clone(), |q| format!("{} ({q}%)", p.name))
                })
                .collect::<Vec<_>>()
                .join(" → ");
            notice.push('。');
            notice.push_str(if queue.is_empty() {
                "暂无其他可用配置"
            } else {
                &queue
            });
            self.report(format!("第 {round} 轮"), notice, true);
            for p in &candidates {
                if self.try_candidate(p, &mut fallback, Attempt::Normal)? {
                    return Ok(());
                }
            }
            if let Some(p) = fallback.clone() {
                if !candidates.is_empty() {
                    if self.try_candidate(&p, &mut fallback, Attempt::Return)? {
                        return Ok(());
                    }
                } else if !reconnected {
                    reconnected = true;
                    if self.try_candidate(&p, &mut fallback, Attempt::Reconnect)? {
                        return Ok(());
                    }
                }
            }
            fallback_name = fallback.map(|p| p.name);
            if self.backoff(round)? {
                return Ok(());
            }
            round = round.saturating_add(1);
        }
    }

    fn tick(&mut self) -> Result<()> {
        if !self.online(u64::MAX, None)? {
            self.link(u64::MAX, LinkMode::Full)?;
            self.failures += 1;
            self.last_online = false;
            self.report(
                "复查网络",
                format!("目标检测失败 {}/{}", self.failures, self.cfg.failures),
                true,
            );
            if self.failures < self.cfg.failures {
                return self.wait(3000);
            }
            self.recover()?;
        }
        self.wait(u64::from(self.cfg.interval) * 1000)
    }

    fn run(&mut self, resumed: bool) -> Result<()> {
        self.report(
            if resumed {
                "系统唤醒，等待无线重连"
            } else {
                "启动缓冲"
            },
            "等待 Windows 自动连接，20 秒后开始监测",
            true,
        );
        self.wait(20000)?;
        loop {
            ensure_active(&self.cycle)?;
            if let Err(e) = self.tick() {
                ensure_active(&self.cycle)?;
                self.failures = 0;
                self.last_online = false;
                self.report(
                    "等待设备或服务",
                    format!("{}，15 秒后重试", e.message),
                    true,
                );
                self.wait(15000)?;
            }
        }
    }
}

pub fn run_engine<R: KeeperRuntime>(
    settings: &Settings,
    runtime: &mut R,
    stop: &CancelToken,
    resume: &ResumeSignal,
) -> Result<()> {
    settings.validate()?;
    let mut resumed = false;
    while !stop.is_cancelled() {
        let cycle = resume.start_cycle(stop);
        let mut engine = Engine {
            cfg: settings,
            rt: runtime,
            cycle,
            failures: 0,
            last_online: false,
            last_log: 0,
        };
        let result = engine.run(resumed);
        if !engine.cycle.is_cancelled() {
            return result;
        }
        resumed = true;
    }
    Ok(())
}
