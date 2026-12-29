use super::{
    rollback::{Deployment, Undo},
    FileId, ProfileAuthority, Recovery, Result, ScmOps, SetupFs,
};
use crate::{
    error::CoreError,
    policy::deployment_profiles,
    storage::{
        baseline::{check_baseline, ConfigBaseline, ConfigSnapshot},
        xml::{decode_settings, encode_settings, DecodeMode, EncodeMode},
    },
};
use uuid::Uuid;

pub enum Operation<'a> {
    Apply {
        submission: &'a str,
        binary: &'a [u8],
        verify: bool,
    },
    Remove {
        expected: Option<&'a ConfigBaseline>,
        keep_binary: bool,
    },
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub generation: Option<String>,
    pub warnings: Vec<String>,
}

pub fn execute(
    fs: &mut dyn SetupFs,
    scm: &mut dyn ScmOps,
    authority: &mut dyn ProfileAuthority,
    id: Uuid,
    op: Operation<'_>,
) -> Result<Outcome> {
    super::check_id(id)?;
    let guard = fs.lock()?;
    let mut result = deploy(fs, scm, authority, id, op);
    let mut details = Vec::new();
    if guard.abandoned() {
        details.push("上次部署异常退出，本次已重新预检。".to_owned());
    }
    match &mut result {
        Ok(outcome) => details.extend(outcome.warnings.iter().cloned()),
        Err(e) => {
            e.transaction_id = Some(id.simple().to_string());
            details.push(e.message.clone());
        }
    }
    if !details.is_empty() {
        if let Err(log) = fs.diagnostic(id, &details.join("；")) {
            let warning = format!("无法写入部署诊断，{log}");
            match &mut result {
                Ok(outcome) => outcome.warnings.push(warning),
                Err(e) => e.message.push_str(&format!("；{warning}")),
            }
        }
    }
    result
}

fn deploy(
    fs: &mut dyn SetupFs,
    scm: &mut dyn ScmOps,
    authority: &mut dyn ProfileAuthority,
    id: Uuid,
    op: Operation<'_>,
) -> Result<Outcome> {
    let (image, before) = match op {
        Operation::Remove { .. } => {
            let Some(info) = scm.query()? else {
                return Ok(Outcome::default());
            };
            (fs.preflight()?, Some(info))
        }
        Operation::Apply { .. } => (fs.preflight()?, scm.query()?),
    };
    if let Some(info) = &before {
        info.validate(&image)?;
    }
    let config = fs.read(FileId::Settings).into_bytes()?;
    let binary = fs.read(FileId::Binary).into_bytes()?;
    let current = ConfigSnapshot::from_read(Ok(config.as_deref()));
    let mut tx = Deployment::new(fs, scm, id, image, before, config, binary);
    let mut outcome = Outcome::default();
    let changes = match op {
        Operation::Apply {
            submission,
            binary,
            verify,
        } => {
            if binary.is_empty() {
                return Err(CoreError::new("invalidImage", "待部署的服务程序为空。"));
            }
            let request = decode_settings(
                submission,
                DecodeMode::Submission(current.settings.as_ref()),
            )?;
            check_baseline(&request.baseline, &current)?;
            if tx.before.is_none()
                && tx.original(FileId::Binary).is_some()
                && tx.original(FileId::Settings).is_none()
            {
                return Err(CoreError::new(
                    "imageConflict",
                    "安装目录有同名程序，请先核对文件。",
                ));
            }
            let properties = if tx.before.is_some() {
                Some(tx.scm.properties()?)
            } else {
                None
            };
            let profiles = authority.profiles(&request.settings)?;
            let settings =
                deployment_profiles(&request.settings, current.settings.as_ref(), &profiles)?;
            let generation = Uuid::new_v4();
            let xml = encode_settings(&settings, EncodeMode::Deployed(generation))?;
            let generation = generation.simple().to_string();
            tx.fs.protect()?;
            let result = tx.apply(binary, xml.as_bytes(), properties, &generation, verify);
            outcome.generation = Some(generation);
            result
        }
        Operation::Remove {
            expected,
            keep_binary,
        } => {
            if let Some(expected) = expected {
                check_baseline(expected, &current)?;
            }
            tx.remove(keep_binary)
        }
    };
    if let Err(primary) = changes {
        return Err(tx.rollback(primary));
    }
    outcome.warnings = tx.cleanup();
    Ok(outcome)
}

impl Deployment<'_> {
    fn apply(
        &mut self,
        binary: &[u8],
        config: &[u8],
        properties: Option<super::Properties>,
        generation: &str,
        verify: bool,
    ) -> Result<()> {
        if self.before.is_some() {
            self.stop_confirmed()?;
        }
        if self.original(FileId::Binary) != Some(binary) {
            self.change(FileId::Binary, Some(binary))?;
        }
        self.change(FileId::Settings, Some(config))?;
        if let Some(info) = &self.before {
            if !info.automatic() {
                self.scm.set_start(2)?;
                self.undo.push(Undo::Start(info.start_type));
            }
        } else {
            self.scm.register(&self.image)?;
            self.undo.push(Undo::Registration);
        }
        self.scm.set_recovery(&Recovery::keeper())?;
        if let Some(p) = &properties {
            self.undo.push(Undo::Recovery(p.recovery.clone()));
        }
        self.scm
            .describe("通过指定 WLAN 检测目标可达性，持续离线时依次尝试选定的无线配置。")?;
        if let Some(p) = properties {
            self.undo.push(Undo::Description(p.description));
        }
        if self.service()?.running {
            return Err(CoreError::new(
                "unexpectedStart",
                "服务已意外启动，无法确认新配置生效。",
            ));
        }
        self.scm.start(Some(generation), verify)?;
        let loaded = self.service()?;
        if !loaded.running || !loaded.automatic() {
            return Err(CoreError::new("startFailed", "服务未进入自动运行状态。"));
        }
        Ok(())
    }

    fn remove(&mut self, keep_binary: bool) -> Result<()> {
        self.stop_confirmed()?;
        if !keep_binary && self.original(FileId::Binary).is_some() {
            self.change(FileId::Binary, None)?;
        }
        self.scm.delete()?;
        self.fs.report_removed();
        Ok(())
    }
}
