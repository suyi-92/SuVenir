use super::{FileId, Recovery, Result, ScmOps, ServiceInfo, SetupFs};
use crate::error::CoreError;
use uuid::Uuid;

pub(super) enum Undo {
    File(FileId),
    Registration,
    Start(u32),
    Recovery(Recovery),
    Description(String),
}

pub(super) struct Deployment<'a> {
    pub fs: &'a mut dyn SetupFs,
    pub scm: &'a mut dyn ScmOps,
    pub image: String,
    pub before: Option<ServiceInfo>,
    pub undo: Vec<Undo>,
    id: Uuid,
    config: Option<Vec<u8>>,
    binary: Option<Vec<u8>>,
    backups: Vec<(FileId, String)>,
}

impl<'a> Deployment<'a> {
    pub fn new(
        fs: &'a mut dyn SetupFs,
        scm: &'a mut dyn ScmOps,
        id: Uuid,
        image: String,
        before: Option<ServiceInfo>,
        config: Option<Vec<u8>>,
        binary: Option<Vec<u8>>,
    ) -> Self {
        Self {
            fs,
            scm,
            image,
            before,
            undo: Vec::new(),
            id,
            config,
            binary,
            backups: Vec::new(),
        }
    }

    pub fn original(&self, file: FileId) -> Option<&[u8]> {
        match file {
            FileId::Settings => self.config.as_deref(),
            FileId::Binary => self.binary.as_deref(),
        }
    }

    pub fn service(&mut self) -> Result<ServiceInfo> {
        let info = self
            .scm
            .query()?
            .ok_or_else(|| CoreError::new("serviceMissing", "服务注册项缺失。"))?;
        info.validate(&self.image)?;
        Ok(info)
    }

    pub fn stop_confirmed(&mut self) -> Result<()> {
        if self.service()?.running {
            self.scm.stop()?;
        }
        if self.service()?.running {
            return Err(CoreError::new("stillRunning", "无法确认服务已停止。"));
        }
        Ok(())
    }

    pub fn change(&mut self, file: FileId, next: Option<&[u8]>) -> Result<()> {
        let original = match file {
            FileId::Settings => &self.config,
            FileId::Binary => &self.binary,
        };
        if let Some(bytes) = original {
            let path = self.fs.backup(file, self.id, bytes)?;
            self.backups.push((file, path));
        }
        if let Some(bytes) = next {
            self.fs.replace(file, bytes)?;
        } else {
            retry(self.fs, 10, 300, |fs| fs.delete(file))?;
        }
        self.undo.push(Undo::File(file));
        verify(self.fs, file, next)
    }

    pub fn cleanup(&mut self) -> Vec<String> {
        let mut warnings = Vec::new();
        for (file, path) in self.backups.drain(..) {
            if let Err(err) = self.fs.clean_backup(file, self.id) {
                warnings.push(format!("备份未清理 {path}，{err}"));
            }
        }
        warnings
    }

    fn restore(&mut self, file: FileId) -> Result<()> {
        let original = match file {
            FileId::Settings => &self.config,
            FileId::Binary => &self.binary,
        };
        retry(self.fs, 5, 40, |fs| {
            if fs.read(file).into_bytes()?.as_ref() == original.as_ref() {
                return Ok(());
            }
            match original {
                Some(bytes) => fs.replace(file, bytes)?,
                None => fs.delete(file)?,
            }
            verify(fs, file, original.as_deref())
        })
    }

    fn rollback_stop(&mut self) -> Result<()> {
        if self.before.is_some()
            || self
                .undo
                .iter()
                .any(|step| matches!(step, Undo::Registration))
        {
            self.stop_confirmed()
        } else if self.scm.query()?.is_some() {
            Err(CoreError::new(
                "serviceConflict",
                "出现其他同名服务，无法确认已停止。",
            ))
        } else {
            Ok(())
        }
    }

    pub fn rollback(&mut self, mut error: CoreError) -> CoreError {
        let mut failures = Vec::new();
        let mut warnings = Vec::new();
        if let Err(e) = self.rollback_stop() {
            failures.push(format!("停止部署实例失败，{e}"));
            for (_, path) in &self.backups {
                warnings.push(format!("保留备份 {path}"));
            }
        } else {
            while let Some(step) = self.undo.pop() {
                let (name, critical, result) = match step {
                    Undo::Description(s) => ("服务描述", false, self.scm.describe(&s)),
                    Undo::Recovery(p) => ("故障恢复策略", false, self.scm.set_recovery(&p)),
                    Undo::Start(start) => ("启动类型", true, self.scm.set_start(start)),
                    Undo::Registration => ("删除新服务", true, self.scm.delete()),
                    Undo::File(file) => {
                        let result = self.restore(file);
                        if result.is_err() {
                            self.backups.retain(|(f, path)| {
                                if *f != file {
                                    return true;
                                }
                                warnings.push(format!("保留备份 {path}"));
                                false
                            });
                        }
                        (file.name(), true, result)
                    }
                };
                if let Err(e) = result {
                    let list = if critical {
                        &mut failures
                    } else {
                        &mut warnings
                    };
                    list.push(format!("{name}，{e}"));
                }
            }
            warnings.extend(self.cleanup());
            if failures.is_empty() && self.before.as_ref().is_some_and(|s| s.running) {
                if let Err(e) = self.restart() {
                    failures.push(format!("恢复原运行状态，{e}"));
                }
            }
        }
        if !failures.is_empty() {
            error
                .message
                .push_str(&format!("；回滚失败，{}", failures.join("；")));
        }
        if !warnings.is_empty() {
            error
                .message
                .push_str(&format!("；回滚告警，{}", warnings.join("；")));
        }
        error
    }

    fn restart(&mut self) -> Result<()> {
        let state = self.service()?;
        if state.start_type != self.before.as_ref().unwrap().start_type || state.running {
            return Err(CoreError::new(
                "rollbackState",
                "原启动类型或停机状态未恢复。",
            ));
        }
        verify(self.fs, FileId::Binary, self.binary.as_deref())?;
        verify(self.fs, FileId::Settings, self.config.as_deref())?;
        self.scm.start(None, false)
    }
}

fn verify(fs: &mut dyn SetupFs, file: FileId, expected: Option<&[u8]>) -> Result<()> {
    if fs.read(file).into_bytes()?.as_deref() != expected {
        return Err(CoreError::new(
            "verifyFile",
            format!("{} 内容校验失败", file.name()),
        ));
    }
    Ok(())
}

fn retry(
    fs: &mut dyn SetupFs,
    attempts: u32,
    ms: u64,
    mut action: impl FnMut(&mut dyn SetupFs) -> Result<()>,
) -> Result<()> {
    for _ in 1..attempts {
        if action(fs).is_ok() {
            return Ok(());
        }
        fs.delay(ms);
    }
    action(fs)
}
