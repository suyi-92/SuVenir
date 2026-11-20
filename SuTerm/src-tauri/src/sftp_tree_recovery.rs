//! Sealed directory plans and bounded, read-only verification before every resume.
use super::*;

#[derive(Clone, Copy)]
pub(super) enum CheckTarget {
    Source,
    Destination,
    Seed,
}
pub(super) struct Check {
    pub index: usize,
    pub target: CheckTarget,
}
pub(super) struct Verification {
    check: Check,
    file: Option<File>,
    handle: Option<Handle>,
    hash: Sha256,
    position: u64,
    total: u64,
    expected: Option<String>,
    local: Option<(Arc<Grant>, String, Stamp)>,
    prefix: bool,
}
fn recovery_error(error: impl std::fmt::Display) -> String {
    format!("SFTP 可靠记录不可用（目录恢复）：{error}")
}
impl Batch {
    fn verification_progress(&mut self, verification: &Verification, force: bool) {
        if !force && self.progress_clock.elapsed() < Duration::from_millis(100) {
            return;
        }
        let stage = if self.shared.lock().unwrap().view.phase == "preflight" {
            "preflight"
        } else {
            "baseline"
        };
        let role = match verification.check.target {
            CheckTarget::Source => "source",
            CheckTarget::Destination => "completedTarget",
            CheckTarget::Seed => "oldPrefix",
        };
        let path = if let Some((grant, relative, _)) = &verification.local {
            Some(grant.label.join(relative).display().to_string())
        } else if matches!(verification.check.target, CheckTarget::Seed) {
            self.session.as_ref().and_then(|s| {
                s.lock()
                    .ok()?
                    .checkpoint
                    .as_ref()?
                    .seed()
                    .map(|seed| seed.temporary)
            })
        } else {
            Some(self.nodes[verification.check.index].remote.clone())
        };
        let mut progress = PhaseProgress::new(
            stage,
            role,
            path,
            verification.position,
            Some(verification.total),
        );
        if stage == "preflight" {
            progress.checks_done = Some(self.checks_done);
            progress.checks_total = Some(self.checks_total);
        }
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.phase_progress = Some(progress);
        snapshot.view.version += 1;
        self.progress_clock = Instant::now();
    }
    fn verification_wait(&mut self) {
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.phase_progress =
            Some(PhaseProgress::new("saving", "metadata", None, 0, None));
        snapshot.view.version += 1;
    }
    fn metadata_checked(&mut self, path: String) {
        self.checks_done += 1;
        let mut progress = PhaseProgress::new("preflight", "metadata", Some(path), 0, None);
        progress.checks_done = Some(self.checks_done);
        progress.checks_total = Some(self.checks_total);
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.phase_progress = Some(progress);
        snapshot.view.version += 1;
    }
    pub(super) fn pending_intent_target(&self) -> Option<String> {
        let session = self.session.as_ref()?.lock().ok()?;
        if !matches!(session.record.phase.as_str(), "publishing" | "mkdirIntent") {
            return None;
        }
        Some(self.target_path(session.checkpoint.as_ref()?.index))
    }
    pub(super) fn needs_cancel_finish(&self, control: &Control) -> bool {
        control.batch_cancelled.load(Ordering::Acquire)
            && control.alive.load(Ordering::Acquire)
            && self
                .session
                .as_ref()
                .is_some_and(|session| session.lock().is_ok_and(|s| !s.record.terminal()))
    }
    pub(super) fn target_path(&self, index: usize) -> String {
        let node = &self.nodes[index];
        if self.upload {
            node.remote.clone()
        } else {
            self.roots[node.root]
                .grant
                .label
                .join(&node.relative)
                .display()
                .to_string()
        }
    }
    pub(super) fn bind_control(&mut self, control: &Control) -> Result<(), String> {
        let cancellation =
            saved::Cancellation::new(control.alive.clone(), self.cancel_token.clone());
        self.writer_cancellation = Some(cancellation.clone());
        if let Some(session) = &self.session {
            session
                .lock()
                .map_err(recovery_error)?
                .set_cancellation(cancellation);
        }
        Ok(())
    }
    pub(super) fn enable_recovery(&mut self, enabled: bool) {
        self.recoverable = enabled;
        self.shared.lock().unwrap().view.recoverable = enabled;
    }
    fn plan(&self, with_nodes: bool) -> Result<saved::Plan, String> {
        let roots = self
            .roots
            .iter()
            .map(|root| {
                Ok(saved::RootSpec {
                    id: root.id.clone(),
                    local: root.grant.label.display().to_string(),
                    remote: root.remote.clone(),
                    relative: root.relative.clone(),
                    identity: root.grant.identity().map_err(|e| e.to_string())?,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let snapshot = self.shared.lock().unwrap();
        let nodes = if with_nodes {
            self.nodes
                .iter()
                .enumerate()
                .map(|(index, node)| {
                    let entry = &snapshot.entries[index];
                    let (size, modified) = match &node.source {
                        Source::Local(stamp) => (Some(stamp.size()), None),
                        Source::Remote { size, modified } => (*size, *modified),
                        _ => (None, None),
                    };
                    saved::NodeSpec {
                        root: node.root,
                        remote: node.remote.clone(),
                        relative: node.relative.clone(),
                        kind: node.kind.clone(),
                        parent: node.parent,
                        depth: node.depth,
                        stamp: node.local_stamp.clone(),
                        size,
                        modified,
                        sha256: self.sha256[index].clone(),
                        initial: saved::Progress {
                            state: entry.state.clone(),
                            bytes: entry.bytes,
                            message: entry.message.clone(),
                            residual: entry.residual.clone(),
                            identity: None,
                        },
                    }
                })
                .collect()
        } else {
            Vec::new()
        };
        Ok(saved::Plan {
            upload: self.upload,
            roots,
            nodes,
        })
    }
    pub(super) fn initialize_recovery(
        &mut self,
        context: &crate::sftp_journal::Context,
    ) -> Result<(), String> {
        if !self.recoverable || self.session.is_some() {
            return Ok(());
        }
        let name = self.shared.lock().unwrap().view.name.clone();
        let session = context.store.tree_recovery()?.create_controlled(
            context,
            name,
            self.plan(false)?,
            self.writer_cancellation.clone(),
        )?;
        self.shared.lock().unwrap().view.recovery_id = Some(session.record.id.clone());
        self.session = Some(Arc::new(Mutex::new(session)));
        Ok(())
    }
    pub(super) fn save_state(&mut self) {
        if let Some(session) = &self.session {
            let view = self.shared.lock().unwrap().view.clone();
            let result = session.lock().map_err(recovery_error).and_then(|mut s| {
                if s.record.terminal() {
                    Ok(())
                } else {
                    if view.state == "uncertain" {
                        s.record.uncertain_path = s
                            .record
                            .uncertain_path
                            .clone()
                            .or_else(|| view.uncertain_path.clone());
                    }
                    s.state(&view.state, &view.phase, &view.message)
                }
            });
            if let Err(error) = result {
                if !saved::wait_cancelled(&error) {
                    self.journal_error = Some(error);
                }
            }
        }
    }
    pub(super) fn directory_intent(&self, index: usize) -> Result<(), String> {
        if let Some(session) = &self.session {
            session
                .lock()
                .map_err(recovery_error)?
                .checkpoint(saved::Checkpoint {
                    index,
                    temporary: None,
                    offset: 0,
                    prefix_sha256: None,
                    sha256: None,
                    total: None,
                    phase: "mkdirIntent".into(),
                    seed: None,
                })?;
        }
        Ok(())
    }
    pub(super) fn prepare_task(&self, task: &mut Task, index: usize) -> Result<(), String> {
        let Some(session) = &self.session else {
            return Ok(());
        };
        let mut locked = session.lock().map_err(recovery_error)?;
        let node = &locked.plan.nodes[index];
        let mut checkpoint = locked
            .checkpoint
            .clone()
            .filter(|c| c.index == index)
            .unwrap_or(saved::Checkpoint {
                index,
                temporary: None,
                offset: 0,
                prefix_sha256: None,
                sha256: node.sha256.clone(),
                total: node.size,
                phase: "accepted".into(),
                seed: None,
            });
        checkpoint.seed = checkpoint.seed();
        if !self.upload {
            if let Some(seed) = checkpoint.seed.as_ref() {
                let relative = self.temporary_relative(index, &seed.temporary)?;
                let grant = &self.roots[self.nodes[index].root].grant;
                let stamp = Stamp::of(&grant.metadata(&relative).map_err(|e| e.to_string())?);
                task.seed_file = Some(grant.file(&relative, &stamp).map_err(|e| e.to_string())?);
            }
        }
        checkpoint.phase = "accepted".into();
        locked.checkpoint(checkpoint)?;
        drop(locked);
        task.tree_recovery = Some(session.clone());
        Ok(())
    }
    fn temporary_relative(&self, index: usize, temporary: &str) -> Result<String, String> {
        let filename = std::path::Path::new(temporary)
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("旧临时对象名称不可用")?;
        if !filename.starts_with(".suterm-download-") || !filename.ends_with(".part") {
            return Err("旧临时对象名称不符合目录检查点".into());
        }
        windows_name(filename)?;
        let parent = self.nodes[index]
            .relative
            .rsplit_once('/')
            .map(|(p, _)| p)
            .unwrap_or("");
        Ok(relative_join(parent, filename))
    }
    fn start_verification(
        &self,
        protocol: &mut Protocol<File, File>,
        check: Check,
        baseline: bool,
    ) -> Result<Verification, String> {
        let node = &self.nodes[check.index];
        let root = &self.roots[node.root];
        let mut expected = if baseline {
            None
        } else {
            self.sha256[check.index].clone()
        };
        let mut prefix = false;
        let (remote_path, local_relative, required_size) = match check.target {
            CheckTarget::Source => match &node.source {
                Source::Local(stamp) => (
                    None,
                    Some((node.relative.clone(), stamp.clone())),
                    stamp.size(),
                ),
                Source::Remote { size, .. } => (
                    Some(node.remote.clone()),
                    None,
                    size.ok_or("远端源未提供大小，不能建立安全恢复基线")?,
                ),
                _ => return Err("原清单源不是普通文件".into()),
            },
            CheckTarget::Destination => {
                let total = self.shared.lock().unwrap().entries[check.index]
                    .total
                    .ok_or("原清单大小缺失")?;
                if self.upload {
                    (Some(node.remote.clone()), None, total)
                } else {
                    let stamp = Stamp::of(
                        &root
                            .grant
                            .metadata(&node.relative)
                            .map_err(|e| e.to_string())?,
                    );
                    (None, Some((node.relative.clone(), stamp)), total)
                }
            }
            CheckTarget::Seed => {
                let session = self
                    .session
                    .as_ref()
                    .ok_or("目录恢复资料缺失")?
                    .lock()
                    .map_err(recovery_error)?;
                let seed = session
                    .checkpoint
                    .as_ref()
                    .and_then(|c| c.seed())
                    .ok_or("旧临时对象检查点缺失")?;
                expected = Some(seed.prefix_sha256.clone());
                prefix = true;
                if self.upload {
                    if protocol::parent(&seed.temporary) != protocol::parent(&node.remote)
                        || !protocol::filename(&seed.temporary).starts_with(".suterm-upload-")
                    {
                        return Err("旧临时对象不在原项目父目录内".into());
                    }
                    (Some(seed.temporary), None, seed.offset)
                } else {
                    let relative = self.temporary_relative(check.index, &seed.temporary)?;
                    let stamp =
                        Stamp::of(&root.grant.metadata(&relative).map_err(|e| e.to_string())?);
                    (None, Some((relative, stamp)), seed.offset)
                }
            }
        };
        if let Some((relative, stamp)) = local_relative {
            let file = root
                .grant
                .file(&relative, &stamp)
                .map_err(|e| e.to_string())?;
            if if prefix {
                stamp.size() < required_size
            } else {
                stamp.size() != required_size
            } {
                return Err("本地源、目标或旧临时对象大小不匹配".into());
            }
            Ok(Verification {
                check,
                file: Some(file),
                handle: None,
                hash: Sha256::new(),
                position: 0,
                total: required_size,
                expected,
                local: Some((root.grant.clone(), relative, stamp)),
                prefix,
            })
        } else {
            let path = remote_path.ok_or("远端路径缺失")?;
            remote_parents(protocol, &path)?;
            let attrs = protocol.lstat(&path)?;
            if protocol::kind(&attrs) != "file" {
                return Err("原清单源、完成目标或旧临时对象不是普通文件".into());
            }
            let handle = protocol.open(&path, false)?;
            let validated = protocol.fstat(&handle).and_then(|attrs| {
                if protocol::kind(&attrs) != "file"
                    || attrs.get_size().is_none_or(|n| {
                        if prefix {
                            n < required_size
                        } else {
                            n != required_size
                        }
                    })
                {
                    return Err("远端句柄大小或类型不匹配".into());
                }
                Ok(())
            });
            if let Err(error) = validated {
                if !protocol.broken {
                    close_handle(protocol, handle)?;
                }
                return Err(error);
            }
            Ok(Verification {
                check,
                file: None,
                handle: Some(handle),
                hash: Sha256::new(),
                position: 0,
                total: required_size,
                expected,
                local: None,
                prefix,
            })
        }
    }
    /// Process at most one bounded window on the current file before returning to the actor.
    fn verification_step(
        &mut self,
        protocol: &mut Protocol<File, File>,
        may_continue: impl Fn() -> bool,
    ) -> Result<Option<(Check, String)>, String> {
        let mut verification = self.verification.take().ok_or("校验阶段缺失")?;
        let result = (|| -> Result<bool, String> {
            if !may_continue() {
                return Ok(false);
            }
            if verification.position < verification.total {
                let remaining = (verification.total - verification.position)
                    .min(protocol::PIPELINE_BYTES as u64) as usize;
                let bytes = if let Some(handle) = &verification.handle {
                    protocol.read_window(handle, verification.position, remaining, may_continue)?
                } else {
                    let mut bytes = vec![0; remaining];
                    let file = verification.file.as_mut().ok_or("本地校验句柄缺失")?;
                    file.read_exact(&mut bytes)
                        .map_err(|e| format!("读取完整内容或可信前缀失败：{e}"))?;
                    bytes
                };
                verification.hash.update(&bytes);
                verification.position += bytes.len() as u64;
                return Ok(false);
            }
            if let Some((grant, relative, stamp)) = &verification.local {
                grant
                    .file_unchanged(relative, stamp)
                    .map_err(|e| e.to_string())?;
            }
            if let Some(handle) = &verification.handle {
                let attrs = protocol.fstat(handle)?;
                if protocol::kind(&attrs) != "file"
                    || attrs.get_size().is_none_or(|n| {
                        if verification.prefix {
                            n < verification.total
                        } else {
                            n != verification.total
                        }
                    })
                {
                    return Err("远端对象在完整校验时改变".into());
                }
            }
            let digest = crate::sftp_resume::hex(&verification.hash);
            if verification
                .expected
                .as_ref()
                .is_some_and(|expected| expected != &digest)
            {
                return Err("完整内容 SHA-256 与原清单基线或可信前缀不一致".into());
            }
            Ok(true)
        })();
        match result {
            Ok(false) => {
                self.verification_progress(&verification, false);
                self.verification = Some(verification);
                Ok(None)
            }
            result => {
                if let Some(handle) = verification.handle.take() {
                    if !protocol.broken {
                        close_handle(protocol, handle)?;
                    }
                }
                verification.file.take();
                if self.shared.lock().unwrap().view.phase == "preflight" {
                    self.checks_done += 1;
                }
                self.verification_progress(&verification, true);
                result?;
                Ok(Some((
                    verification.check,
                    crate::sftp_resume::hex(&verification.hash),
                )))
            }
        }
    }
    pub(super) fn close_verification(
        &mut self,
        protocol: &mut Protocol<File, File>,
    ) -> Result<(), String> {
        if let Some(mut verification) = self.verification.take() {
            verification.file.take();
            if let Some(handle) = verification.handle.take() {
                if !protocol.broken {
                    close_handle(protocol, handle)?;
                }
            }
        }
        Ok(())
    }
    pub(super) fn baseline_step(
        &mut self,
        protocol: &mut Protocol<File, File>,
        may_continue: impl Fn() -> bool,
    ) -> Result<(), String> {
        if self.verification.is_some() {
            let index = self.verification.as_ref().unwrap().check.index;
            match self.verification_step(protocol, may_continue) {
                Ok(Some((check, digest))) => self.sha256[check.index] = Some(digest),
                Ok(None) => {}
                Err(error) => {
                    if protocol.broken || security(&error) {
                        return Err(error);
                    }
                    self.result(
                        index,
                        "failed",
                        format!("无法建立完整源基线，本项不具恢复资格：{error}"),
                        0,
                        None,
                    );
                    self.record_detail(index, "failed", &error, None);
                }
            }
            return Ok(());
        }
        while self.baseline_next < self.nodes.len() {
            let index = self.baseline_next;
            self.baseline_next += 1;
            let mut entry = self.shared.lock().unwrap().entries[index].clone();
            if entry.state == "scanned"
                && self.nodes[index].parent.is_some_and(|parent| {
                    matches!(
                        self.shared.lock().unwrap().entries[parent].state.as_str(),
                        "failed" | "skipped"
                    )
                })
            {
                self.result(
                    index,
                    "skipped",
                    "父目录未成功，本项不纳入可执行清单".into(),
                    0,
                    None,
                );
                entry.state = "skipped".into();
            }
            if self.nodes[index].kind != "file" || entry.state != "scanned" {
                continue;
            }
            self.shared.lock().unwrap().view.current_path = Some(self.nodes[index].remote.clone());
            match self.start_verification(
                protocol,
                Check {
                    index,
                    target: CheckTarget::Source,
                },
                true,
            ) {
                Ok(verification) => {
                    self.verification_progress(&verification, true);
                    self.verification = Some(verification);
                }
                Err(error) => {
                    if protocol.broken || security(&error) {
                        return Err(error);
                    }
                    self.result(
                        index,
                        "failed",
                        format!("无法建立完整源基线：{error}"),
                        0,
                        None,
                    );
                    self.record_detail(index, "failed", &error, None);
                }
            }
            return Ok(());
        }
        let plan = self.plan(true)?;
        self.verification_wait();
        {
            let mut session = self
                .session
                .as_ref()
                .ok_or("目录恢复资料缺失")?
                .lock()
                .map_err(recovery_error)?;
            session.seal(plan)?;
            if self.reconnecting {
                session.adopt(
                    &self
                        .context
                        .as_ref()
                        .ok_or("recovery context missing")?
                        .job_id,
                )?;
                self.reconnecting = false;
            }
        }
        let recovery_id = self
            .session
            .as_ref()
            .unwrap()
            .lock()
            .map_err(recovery_error)?
            .record
            .id
            .clone();
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.recovery_id = Some(recovery_id);
        snapshot.view.sealed = true;
        snapshot.view.phase = "transferring".into();
        snapshot.view.phase_progress = None;
        snapshot.view.state = "queued".into();
        snapshot.view.current_path = None;
        snapshot.view.message = "原清单全部可执行源 SHA-256 已可靠封存，开始按原计划传输".into();
        snapshot.view.version += 1;
        drop(snapshot);
        self.save_state();
        Ok(())
    }
    pub(super) fn pause_live(&mut self, actor: &mut Actor<'_>) -> Result<(), String> {
        self.resume_phase = self.shared.lock().unwrap().view.phase.clone();
        let mut retained_progress = self.shared.lock().unwrap().view.phase_progress.clone();
        self.verification_wait();
        if let Some(mut active) = actor.active.take() {
            if active.task.batch.is_some() {
                // Even a checkpoint failure must leave the owned Active available
                // for the connection-stop preservation path, never its Drop cleanup.
                let result = actor.checkpoint_active(&mut active);
                if result.is_ok() {
                    // The last shared observation may still be a completed save.
                    // Freeze the actor's current stage, rather than that stale wait.
                    retained_progress = active.task.view.phase_progress.clone();
                    active.task.view.state = "paused".into();
                    update(actor.job, &active.task);
                }
                actor.active = Some(active);
                result?;
            } else {
                actor.active = Some(active);
            }
        }
        if !self.differences.is_empty() {
            self.session
                .as_ref()
                .ok_or("directory recovery missing")?
                .lock()
                .map_err(recovery_error)?
                .set_differences(self.differences.clone())?;
        }
        let message = "目录批次已安全暂停，连接、当前句柄、授权和批次槽保留";
        if let Some(session) = &self.session {
            session
                .lock()
                .map_err(recovery_error)?
                .state("paused", &self.resume_phase, message)?;
        }
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.pause_state = "paused".into();
        snapshot.view.state = "paused".into();
        snapshot.view.phase_progress = retained_progress;
        snapshot.view.message = message.into();
        snapshot.view.version += 1;
        drop(snapshot);
        Ok(())
    }
    pub(super) fn continue_live(&mut self, actor: &mut Actor<'_>) -> Result<(), String> {
        if self.recoverable && self.shared.lock().unwrap().view.sealed {
            if let Some(mut active) = actor.active.take() {
                if active.task.batch.is_some() {
                    let result = actor.preserve(
                        &mut active,
                        "paused",
                        "旧临时文件已保留，正在准备整批只读预检",
                    );
                    self.finish(active.task);
                    result?;
                    if actor.protocol.broken || actor.job.cancelled() {
                        return Err("当前句柄未确认关闭，连接已停止；旧临时对象保留".into());
                    }
                } else {
                    actor.active = Some(active);
                }
            }
            self.close_verification(&mut actor.protocol)?;
            self.start_preflight()?;
        } else {
            let mut snapshot = self.shared.lock().unwrap();
            snapshot.view.state = if self.resume_phase == "scanning" {
                "scanning"
            } else {
                "queued"
            }
            .into();
            snapshot.view.phase = self.resume_phase.clone();
            snapshot.view.pause_state = "running".into();
            snapshot.view.version += 1;
        }
        Ok(())
    }
    fn start_preflight(&mut self) -> Result<(), String> {
        self.checks.clear();
        self.checks_done = 0;
        self.checks_total = 0;
        self.differences.clear();
        for index in 0..self.nodes.len() {
            if self.sha256[index].is_some() {
                self.checks.push_back(Check {
                    index,
                    target: CheckTarget::Source,
                });
            }
            if self.shared.lock().unwrap().entries[index].state == "completed"
                && self.nodes[index].kind == "file"
            {
                self.checks.push_back(Check {
                    index,
                    target: CheckTarget::Destination,
                });
            }
        }
        if let Some(session) = &self.session {
            let mut session = session.lock().map_err(recovery_error)?;
            session.set_differences(Vec::new())?;
            if let Some(checkpoint) = &session.checkpoint {
                if checkpoint.seed().is_some()
                    && session.progress[checkpoint.index].state != "completed"
                {
                    self.checks.push_back(Check {
                        index: checkpoint.index,
                        target: CheckTarget::Seed,
                    });
                }
            }
            self.checks_total = session
                .plan
                .nodes
                .iter()
                .enumerate()
                .filter(|(_, node)| {
                    node.kind == "directory"
                        && !matches!(
                            node.initial.state.as_str(),
                            "failed" | "skipped" | "cancelled"
                        )
                })
                .map(|(index, _)| 1 + usize::from(session.progress[index].state == "completed"))
                .sum();
        }
        self.checks_total += self.checks.len();
        self.baseline_next = 0;
        let mut snapshot = self.shared.lock().unwrap();
        snapshot.view.state = "queued".into();
        snapshot.view.phase = "preflight".into();
        let mut progress = PhaseProgress::new("preflight", "metadata", None, 0, None);
        progress.checks_done = Some(0);
        progress.checks_total = Some(self.checks_total);
        snapshot.view.phase_progress = Some(progress);
        snapshot.view.pause_state = "running".into();
        snapshot.view.message =
            "正在只读核实全部原源、完成目标及旧前缀；全部通过前不创建目录或临时文件".into();
        snapshot.view.version += 1;
        drop(snapshot);
        self.save_state();
        Ok(())
    }
    fn difference(
        &mut self,
        index: usize,
        target: CheckTarget,
        message: String,
    ) -> Result<(), String> {
        let node = &self.nodes[index];
        // Store the plan reference once rather than repeating a 64 KiB local
        // root label for every difference. Pages resolve exact display paths.
        let (role, path) = match target {
            CheckTarget::Source => ("source", node.remote.clone()),
            CheckTarget::Destination => ("completed target", node.remote.clone()),
            CheckTarget::Seed => (
                "old confirmed prefix",
                self.session
                    .as_ref()
                    .and_then(|s| {
                        s.lock()
                            .ok()?
                            .checkpoint
                            .as_ref()?
                            .seed()
                            .map(|seed| seed.temporary)
                    })
                    .unwrap_or_else(|| node.remote.clone()),
            ),
        };
        self.differences.push(saved::Difference {
            index,
            path,
            message: format!("{role}: {}", brief(message)),
        });
        Ok(())
    }
    pub(super) fn preflight_step(
        &mut self,
        protocol: &mut Protocol<File, File>,
        may_continue: impl Fn() -> bool,
    ) -> Result<(), String> {
        if self.verification.is_some() {
            let index = self.verification.as_ref().unwrap().check.index;
            let target = self.verification.as_ref().unwrap().check.target;
            match self.verification_step(protocol, may_continue) {
                Ok(_) => {}
                Err(error) => {
                    if protocol.broken {
                        return Err(error);
                    }
                    self.difference(index, target, error)?;
                }
            }
            return Ok(());
        }
        // Directory types and stable local identities are checked before file reads.
        if self.baseline_next < self.nodes.len() {
            let index = self.baseline_next;
            self.baseline_next += 1;
            let node = &self.nodes[index];
            if node.kind == "directory"
                && !matches!(
                    self.session
                        .as_ref()
                        .ok_or("directory recovery missing")?
                        .lock()
                        .map_err(recovery_error)?
                        .plan
                        .nodes[index]
                        .initial
                        .state
                        .as_str(),
                    "failed" | "skipped" | "cancelled"
                )
            {
                let progress = self
                    .session
                    .as_ref()
                    .ok_or("目录恢复资料缺失")?
                    .lock()
                    .map_err(recovery_error)?
                    .progress[index]
                    .clone();
                let source = if self.upload {
                    self.roots[node.root]
                        .grant
                        .verify_directory(
                            &node.relative,
                            node.local_stamp.as_ref().map(Stamp::identity),
                        )
                        .map_err(|e| e.to_string())
                } else {
                    remote_parents(protocol, &node.remote)
                        .and_then(|_| protocol.lstat(&node.remote))
                        .and_then(|attrs| {
                            if protocol::kind(&attrs) == "directory" {
                                Ok(())
                            } else {
                                Err("原源目录类型已改变".into())
                            }
                        })
                };
                let source_path = if self.upload {
                    Some(
                        self.roots[node.root]
                            .grant
                            .label
                            .join(&node.relative)
                            .display()
                            .to_string(),
                    )
                } else {
                    Some(node.remote.clone())
                };
                if let Err(error) = source {
                    if protocol.broken {
                        return Err(error);
                    }
                    self.difference(index, CheckTarget::Source, error)?;
                }
                self.metadata_checked(source_path.unwrap());
                if progress.state == "completed" {
                    let node = &self.nodes[index];
                    let target = if self.upload {
                        remote_parents(protocol, &node.remote)
                            .and_then(|_| protocol.lstat(&node.remote))
                            .and_then(|attrs| {
                                if protocol::kind(&attrs) == "directory" {
                                    Ok(())
                                } else {
                                    Err("已完成目标目录类型已改变".into())
                                }
                            })
                    } else {
                        self.roots[node.root]
                            .grant
                            .verify_directory(&node.relative, progress.identity)
                            .map_err(|e| e.to_string())
                    };
                    if let Err(error) = target {
                        if protocol.broken {
                            return Err(error);
                        }
                        self.difference(index, CheckTarget::Destination, error)?;
                    }
                    self.metadata_checked(self.target_path(index));
                }
            }
            return Ok(());
        }
        if let Some(check) = self.checks.pop_front() {
            let index = check.index;
            self.shared.lock().unwrap().view.current_path = Some(self.nodes[index].remote.clone());
            let target = check.target;
            match self.start_verification(protocol, check, false) {
                Ok(verification) => {
                    self.verification_progress(&verification, true);
                    self.verification = Some(verification);
                }
                Err(error) => {
                    if protocol.broken {
                        return Err(error);
                    }
                    self.difference(index, target, error)?;
                    self.metadata_checked(self.nodes[index].remote.clone());
                }
            }
            return Ok(());
        }
        self.verification_wait();
        let session = self.session.as_ref().ok_or("目录恢复资料缺失")?.clone();
        let mut session = session.lock().map_err(recovery_error)?;
        session.set_differences(self.differences.clone())?;
        if !session.differences.is_empty() {
            session.state(
                "blocked",
                "blocked",
                "原清单存在差异或无法核实项目；整批尚未进行任何新修改",
            )?;
            let mut snapshot = self.shared.lock().unwrap();
            snapshot.view.state = if self.reconnecting {
                "failed"
            } else {
                "paused"
            }
            .into();
            snapshot.view.phase = "blocked".into();
            snapshot.view.phase_progress = None;
            snapshot.view.pause_state = if self.reconnecting {
                "running"
            } else {
                "paused"
            }
            .into();
            snapshot.view.current_path = None;
            snapshot.view.message = format!(
                "发现 {} 项差异或无法核实范围；整批未恢复，请查看目录恢复差异",
                session.differences.len()
            );
            snapshot.view.version += 1;
            return Ok(());
        }
        session.adopt(&self.context.as_ref().ok_or("可靠记录缺失")?.job_id)?;
        let mut snapshot = self.shared.lock().unwrap();
        for entry in &mut snapshot.entries {
            if !matches!(
                entry.state.as_str(),
                "completed" | "failed" | "skipped" | "cancelled"
            ) {
                entry.state = "scanned".into();
            }
        }
        snapshot.view.recovery_id = Some(session.record.id.clone());
        snapshot.view.state = "queued".into();
        snapshot.view.phase = "transferring".into();
        snapshot.view.phase_progress = None;
        snapshot.view.pause_state = "running".into();
        snapshot.view.current_path = None;
        snapshot.view.message =
            "全部原清单只读核实通过；完成项跳过，当前项在新独占临时文件中复用可信前缀".into();
        snapshot.view.version += 1;
        self.next = 0;
        self.waiting = None;
        self.reconnecting = false;
        drop(snapshot);
        drop(session);
        self.save_state();
        Ok(())
    }
    fn restore(session: saved::Session, roots: Vec<Root>) -> Result<Self, String> {
        let plan = session.plan.clone();
        let mut batch = Batch::new(roots, plan.upload);
        batch.recoverable = true;
        if session.record.sealed {
            batch.nodes = plan
                .nodes
                .iter()
                .map(|node| {
                    Ok(Node {
                        root: node.root,
                        remote: node.remote.clone(),
                        relative: node.relative.clone(),
                        kind: node.kind.clone(),
                        parent: node.parent,
                        depth: node.depth,
                        source: if node.kind == "file" {
                            if plan.upload {
                                match node.stamp.clone() {
                                    Some(stamp) => Source::Local(stamp),
                                    None if matches!(
                                        node.initial.state.as_str(),
                                        "failed" | "skipped" | "cancelled"
                                    ) =>
                                    {
                                        Source::Other
                                    }
                                    None => {
                                        return Err(
                                            "sealed upload source identity missing".to_string()
                                        )
                                    }
                                }
                            } else {
                                Source::Remote {
                                    size: node.size,
                                    modified: node.modified,
                                }
                            }
                        } else if node.kind == "directory" {
                            Source::Directory
                        } else {
                            Source::Other
                        },
                        local_stamp: node.stamp.clone(),
                    })
                })
                .collect::<Result<Vec<_>, String>>()?;
            batch.sha256 = plan.nodes.iter().map(|node| node.sha256.clone()).collect();
            let mut snapshot = batch.shared.lock().unwrap();
            snapshot.entries = plan
                .nodes
                .iter()
                .zip(&session.progress)
                .enumerate()
                .map(|(index, (node, progress))| Detail {
                    index,
                    path: node.remote.clone(),
                    kind: node.kind.clone(),
                    state: progress.state.clone(),
                    bytes: progress.bytes,
                    total: node.size,
                    message: progress.message.clone(),
                    residual: progress.residual.clone(),
                })
                .collect();
            snapshot.view.total_items = snapshot.entries.len();
            snapshot.view.total_bytes = Some(snapshot.entries.iter().filter_map(|e| e.total).sum());
            snapshot.view.completed = snapshot
                .entries
                .iter()
                .filter(|e| e.state == "completed")
                .count();
            snapshot.view.failed = snapshot
                .entries
                .iter()
                .filter(|e| e.state == "failed")
                .count();
            snapshot.view.skipped = snapshot
                .entries
                .iter()
                .filter(|e| e.state == "skipped")
                .count();
            snapshot.view.bytes = snapshot.entries.iter().map(|e| e.bytes).sum();
            snapshot.view.sealed = true;
        }
        {
            let mut snapshot = batch.shared.lock().unwrap();
            snapshot.view.recoverable = true;
            snapshot.view.recovery_id = Some(session.record.id.clone());
        }
        batch.session = Some(Arc::new(Mutex::new(session)));
        batch.reconnecting = true;
        Ok(batch)
    }
}

#[tauri::command]
pub fn sftp_pause_batch(
    state: State<'_, ToolJobs>,
    job_id: String,
    batch_id: String,
    paused: bool,
) -> Result<(), String> {
    let control = state.sftp_control(&job_id)?;
    control.pause_batch(&batch_id, paused)
}
impl Control {
    #[cfg(test)]
    pub(crate) fn continue_tree_between_steps(&self) {
        if self.tree_continue_gap.load(Ordering::Acquire) != 1
            || self.batch_pause.load(Ordering::Acquire) != 2
        {
            return;
        }
        let id = self
            .batch
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .lock()
            .unwrap()
            .view
            .id
            .clone();
        self.pause_batch(&id, false).unwrap();
        self.tree_continue_gap.store(2, Ordering::Release);
    }
    fn pause_batch(&self, batch_id: &str, paused: bool) -> Result<(), String> {
        let _guard = self.submission.lock().map_err(|_| "批次状态不可用")?;
        self.check()?;
        let slot = self.batch.lock().map_err(|_| "批次状态不可用")?;
        let mut snapshot = slot
            .as_ref()
            .ok_or("目录批次不存在")?
            .lock()
            .map_err(|_| "批次状态不可用")?;
        if snapshot.view.id != batch_id || !retained(&snapshot.view) {
            return Err("目录批次已变化或结束".into());
        }
        if !snapshot.view.recoverable {
            return Err("仅本次传输模式不支持安全暂停恢复，请取消或断开此批次".into());
        }
        if self.batch_pause.load(Ordering::Acquire) == 1 {
            return Err("正在等待响应并保存目录检查点，请稍候".into());
        }
        self.batch_pause
            .store(if paused { 1 } else { 0 }, Ordering::Release);
        snapshot.view.pause_state = if paused { "pausing" } else { "running" }.into();
        snapshot.view.version += 1;
        Ok(())
    }
}

#[tauri::command]
pub fn sftp_tree_recoveries(
    state: State<'_, ToolJobs>,
    cursor: Option<usize>,
) -> Result<saved::Page, crate::sftp_recovery_read::RecoveryReadError> {
    (|| state.journal()?.tree_recovery()?.page(cursor.unwrap_or(0)))()
        .map_err(crate::sftp_recovery_read::read_error)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryPage {
    recovery_id: String,
    entries: Vec<Detail>,
    next: Option<usize>,
}
#[tauri::command]
pub fn sftp_tree_recovery_entries(
    state: State<'_, ToolJobs>,
    recovery_id: String,
    cursor: usize,
    differences: bool,
) -> Result<RecoveryPage, crate::sftp_recovery_read::RecoveryReadError> {
    recovery_entries(&state, recovery_id, cursor, differences)
        .map_err(crate::sftp_recovery_read::read_error)
}
fn recovery_entries(
    state: &ToolJobs,
    recovery_id: String,
    cursor: usize,
    differences: bool,
) -> Result<RecoveryPage, String> {
    let snapshot = state.journal()?.tree_recovery()?.read(&recovery_id)?;
    let total = if differences {
        snapshot.differences.len()
    } else {
        snapshot.plan.nodes.len()
    };
    if cursor > total {
        return Err(crate::sftp_recovery_read::READ_RECORD_CHANGED.into());
    }
    let mut entries = Vec::new();
    let mut bytes = 0;
    for index in cursor..total.min(cursor + 64) {
        let entry = if differences {
            let difference = &snapshot.differences[index];
            Detail {
                index,
                path: if (snapshot.plan.upload && difference.message.starts_with("source:"))
                    || (!snapshot.plan.upload
                        && difference.message.starts_with("completed target:"))
                {
                    let node = &snapshot.plan.nodes[difference.index];
                    std::path::Path::new(&snapshot.plan.roots[node.root].local)
                        .join(&node.relative)
                        .display()
                        .to_string()
                } else {
                    difference.path.clone()
                },
                kind: "difference".into(),
                state: "failed".into(),
                bytes: 0,
                total: None,
                message: difference.message.clone(),
                residual: None,
            }
        } else {
            let node = &snapshot.plan.nodes[index];
            let progress = &snapshot.progress[index];
            Detail {
                index,
                path: node.remote.clone(),
                kind: node.kind.clone(),
                state: progress.state.clone(),
                bytes: progress.bytes,
                total: node.size,
                message: progress.message.clone(),
                residual: progress.residual.clone(),
            }
        };
        let cost = serde_json::to_vec(&entry).map_err(|e| e.to_string())?.len();
        if !entries.is_empty() && bytes + cost > 64 * 1024 {
            break;
        }
        bytes += cost;
        entries.push(entry);
    }
    let next = (cursor + entries.len() < total).then_some(cursor + entries.len());
    Ok(RecoveryPage {
        recovery_id,
        entries,
        next,
    })
}
#[tauri::command]
pub fn sftp_tree_recovery_abandon(
    state: State<'_, ToolJobs>,
    recovery_id: String,
) -> Result<(), String> {
    state
        .journal()?
        .tree_recovery()?
        .claim(&recovery_id, true)?
        .abandon()
}
#[tauri::command]
pub async fn sftp_recover_batch(
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    recovery_id: String,
) -> Result<(), String> {
    let control = state.sftp_control(&job_id)?;
    let selecting = Selecting::new(control.clone())?;
    let context = control.journal()?;
    let session = context.store.tree_recovery()?.claim(&recovery_id, false)?;
    validate_recovery_connection(&control, &context, &session)?;
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let mut grants = Vec::new();
        if session.plan.upload {
            let Some(paths) = dialog.clone()
                .set_title("重新授权原上传根目录（支持多选）")
                .pick_folders()
            else {
                return Ok(());
            };
            for path in paths {
                grants.push(Arc::new(Grant::open(path).map_err(|e| e.to_string())?));
            }
            if grants.len() != session.plan.roots.len() {
                return Err("请重新选择原批次全部上传根目录；选择顺序可以不同".into());
            }
        } else {
            let Some(path) = dialog.clone()
                .set_title("重新授权原下载目标父目录")
                .pick_folder()
            else {
                return Ok(());
            };
            grants.push(Arc::new(Grant::open(path).map_err(|e| e.to_string())?));
        }
        let roots = authorized_roots(&session.plan, &grants)?;
        selecting.0.check()?;
        let mut batch = Batch::restore(session, roots)?;
        batch.context = Some(context.clone());
        batch.bind_control(&selecting.0)?;
        if batch.shared.lock().unwrap().view.sealed {
            batch.start_preflight()?;
        }
        // Submission persists a fresh audit intent; the recovery attempt is adopted only after all checks pass.
        selecting.0.submit_batch(batch)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn authorized_roots(plan: &saved::Plan, grants: &[Arc<Grant>]) -> Result<Vec<Root>, String> {
    let mut roots = Vec::new();
    for root in &plan.roots {
        let grant = grants
            .iter()
            .find(|grant| {
                grant.identity().ok() == Some(root.identity)
                    && grant.label.display().to_string() == root.local
            })
            .ok_or("原目录根身份或位置不匹配，不能恢复")?
            .clone();
        roots.push(Root {
            id: root.id.clone(),
            grant,
            remote: root.remote.clone(),
            relative: root.relative.clone(),
        });
    }
    Ok(roots)
}
#[cfg(test)]
#[path = "sftp_tree_resume_native.rs"]
mod native;

fn validate_recovery_connection(
    control: &Control,
    context: &crate::sftp_journal::Context,
    session: &saved::Session,
) -> Result<(), String> {
    if !session.record.same_target(&context.target) {
        return Err("当前连接与原目录批次主机身份不匹配".into());
    }
    if session.plan.upload
        && session.checkpoint.as_ref().and_then(|c| c.seed()).is_some()
        && !control.copy_data.load(Ordering::Acquire)
    {
        return Err("服务器不支持 copy-data，未自动从头传输或删除旧对象".into());
    }
    Ok(())
}
