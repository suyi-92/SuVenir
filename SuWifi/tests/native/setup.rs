use std::{
    cell::RefCell,
    collections::{HashMap, HashSet},
    rc::Rc,
};
use suwifi_core::{
    error::CoreError,
    identity::Profile,
    settings::{Candidate, Settings},
    setup::*,
    storage::{
        baseline::{ConfigBaseline, ConfigSnapshot},
        xml::{encode_settings, EncodeMode},
    },
};
use uuid::Uuid;
use FileId::{Binary, Settings as Config};

const IMAGE: &str = r#""X:\Fixture\suwifi-service.exe" --service"#;
const TX: Uuid = Uuid::from_u128(44);
const OLD: Uuid = Uuid::from_u128(22);
fn settings() -> Settings {
    Settings {
        adapter: Uuid::from_u128(1).to_string(),
        profiles: vec![Candidate {
            name: "test".into(),
            ..Default::default()
        }],
        ..Default::default()
    }
}
fn old() -> ConfigBaseline {
    ConfigBaseline::Valid {
        generation: OLD.simple().to_string(),
    }
}
fn info() -> ServiceInfo {
    ServiceInfo {
        image: IMAGE.into(),
        account: "LocalSystem".into(),
        start_type: 3,
        running: true,
        own_process: true,
    }
}
fn fault(name: &str) -> CoreError {
    CoreError::new("injected", name)
}
#[derive(Default)]
struct Trace {
    steps: Vec<&'static str>,
    faults: HashSet<&'static str>,
    locked: bool,
    abandoned: bool,
}
#[derive(Clone, Default)]
struct Log(Rc<RefCell<Trace>>);
impl Log {
    fn step(&self, name: &'static str) -> Result<()> {
        let mut t = self.0.borrow_mut();
        assert!(t.locked);
        t.steps.push(name);
        if t.faults.contains(name) {
            return Err(fault(name));
        }
        Ok(())
    }
    fn count(&self, step: &str) -> usize {
        self.0.borrow().steps.iter().filter(|&&s| s == step).count()
    }
}
struct Lock(Log);
impl MutexGuard for Lock {
    fn abandoned(&self) -> bool {
        self.0 .0.borrow().abandoned
    }
}
impl Drop for Lock {
    fn drop(&mut self) {
        self.0 .0.borrow_mut().locked = false;
    }
}

#[derive(Default)]
struct FakeSetupFs {
    log: Log,
    files: HashMap<FileId, Vec<u8>>,
    backups: HashMap<FileId, Vec<u8>>,
    diagnostic: String,
    read_failure: Option<FileId>,
    corrupt_write: bool,
}
impl SetupFs for FakeSetupFs {
    fn lock(&self) -> Result<Box<dyn MutexGuard>> {
        let mut t = self.log.0.borrow_mut();
        assert!(!t.locked);
        t.locked = true;
        Ok(Box::new(Lock(self.log.clone())))
    }
    fn preflight(&self) -> Result<String> {
        self.log.step("preflight")?;
        Ok(IMAGE.into())
    }
    fn protect(&mut self) -> Result<()> {
        self.log.step("protect")
    }
    fn read(&mut self, file: FileId) -> FileReadState {
        if self.read_failure == Some(file) {
            return FileReadState::ReadFailed(fault("first read"));
        }
        self.files
            .get(&file)
            .cloned()
            .map_or(FileReadState::Missing, FileReadState::Present)
    }
    fn backup(&mut self, file: FileId, id: Uuid, data: &[u8]) -> Result<String> {
        self.log.step(if file == Binary {
            "backup exe"
        } else {
            "backup config"
        })?;
        assert_eq!(self.files[&file], data);
        assert_eq!(id, TX);
        assert!(self.backups.insert(file, data.to_vec()).is_none());
        Ok(format!("{}.{}.bak", file.name(), id.simple()))
    }
    fn clean_backup(&mut self, file: FileId, _: Uuid) -> Result<()> {
        self.log.step("cleanup")?;
        assert!(self.backups.remove(&file).is_some());
        Ok(())
    }
    fn replace(&mut self, file: FileId, data: &[u8]) -> Result<()> {
        let restore = self.backups.get(&file).is_some_and(|b| b == data);
        self.log.step(match (file, restore) {
            (Config, false) => "write config",
            (Binary, false) => "write exe",
            (Config, true) => "restore config",
            (Binary, true) => "restore exe",
        })?;
        self.files.insert(
            file,
            if self.corrupt_write && file == Config && !restore {
                vec![255]
            } else {
                data.to_vec()
            },
        );
        Ok(())
    }
    fn delete(&mut self, file: FileId) -> Result<()> {
        self.log.step(if file == Binary {
            "delete exe"
        } else {
            "delete config"
        })?;
        self.files.remove(&file);
        Ok(())
    }
    fn diagnostic(&mut self, id: Uuid, message: &str) -> Result<()> {
        assert_eq!(id, TX);
        self.diagnostic = message.into();
        Ok(())
    }
    fn report_removed(&mut self) {
        self.log.step("removed").unwrap();
    }
    fn delay(&self, ms: u64) {
        self.log
            .step(match ms {
                40 => "40ms",
                300 => "300ms",
                _ => panic!(),
            })
            .unwrap();
    }
}

#[derive(Default)]
struct FakeScm {
    log: Log,
    service: Option<ServiceInfo>,
    props: Properties,
    started: Option<(String, bool)>,
    marked: bool,
}
impl ScmOps for FakeScm {
    fn query(&mut self) -> Result<Option<ServiceInfo>> {
        if self.marked {
            let mut e = fault("1072");
            e.win32_code = Some(1072);
            return Err(e);
        }
        Ok(self.service.clone())
    }
    fn properties(&mut self) -> Result<Properties> {
        self.log.step("properties")?;
        Ok(self.props.clone())
    }
    fn stop(&mut self) -> Result<()> {
        self.log.step(if self.started.is_some() {
            "stop new"
        } else {
            "stop old"
        })?;
        self.service.as_mut().unwrap().running = false;
        Ok(())
    }
    fn start(&mut self, generation: Option<&str>, verify: bool) -> Result<()> {
        if let Some(g) = generation {
            self.started = Some((g.into(), verify));
            if verify {
                self.log.step("verify-online")?;
            }
            self.service.as_mut().unwrap().running = true;
            self.log.step("start new")?;
        } else {
            self.log.step("restart")?;
            self.service.as_mut().unwrap().running = true;
        }
        Ok(())
    }
    fn register(&mut self, image: &str) -> Result<()> {
        assert_eq!(image, IMAGE);
        self.log.step("register")?;
        assert!(self.service.is_none());
        self.service = Some(ServiceInfo {
            running: false,
            start_type: 2,
            ..info()
        });
        Ok(())
    }
    fn delete(&mut self) -> Result<()> {
        self.log.step("unregister")?;
        assert!(!self.service.take().unwrap().running);
        Ok(())
    }
    fn set_start(&mut self, start: u32) -> Result<()> {
        self.log
            .step(if start == 2 { "auto" } else { "restore start" })?;
        self.service.as_mut().unwrap().start_type = start;
        Ok(())
    }
    fn set_recovery(&mut self, policy: &Recovery) -> Result<()> {
        self.log.step(if *policy == Recovery::keeper() {
            "recovery"
        } else {
            "restore recovery"
        })?;
        self.props.recovery = policy.clone();
        Ok(())
    }
    fn describe(&mut self, text: &str) -> Result<()> {
        self.log.step(if text.is_empty() {
            "restore description"
        } else {
            "describe"
        })?;
        self.props.description = text.into();
        Ok(())
    }
}
impl ProfileAuthority for Log {
    fn profiles(&mut self, _: &Settings) -> Result<Vec<Profile>> {
        self.step("profiles")?;
        Ok(vec![Profile::from_metadata("test",0,0x20021,0,"<WLANProfile><SSID><hex>4142</hex></SSID><authEncryption><authentication>OWE</authentication><encryption>AES</encryption></authEncryption></WLANProfile>")])
    }
}

struct Fixture {
    fs: FakeSetupFs,
    scm: FakeScm,
    log: Log,
}
impl Fixture {
    fn new(faults: &[&'static str]) -> Self {
        let log = Log::default();
        log.0.borrow_mut().faults.extend(faults);
        let xml = encode_settings(&settings(), EncodeMode::Deployed(OLD)).unwrap();
        Self {
            fs: FakeSetupFs {
                files: HashMap::from([(Config, xml.into_bytes()), (Binary, b"old".to_vec())]),
                log: log.clone(),
                ..Default::default()
            },
            scm: FakeScm {
                log: log.clone(),
                service: Some(info()),
                ..Default::default()
            },
            log,
        }
    }
    fn apply(&mut self, baseline: ConfigBaseline) -> Result<Outcome> {
        self.install(baseline, true)
    }
    fn install(&mut self, baseline: ConfigBaseline, verify: bool) -> Result<Outcome> {
        let xml = encode_settings(&settings(), EncodeMode::Submission(&baseline)).unwrap();
        execute(
            &mut self.fs,
            &mut self.scm,
            &mut self.log,
            TX,
            Operation::Apply {
                submission: &xml,
                binary: b"new",
                verify,
            },
        )
    }
    fn remove(&mut self, expected: Option<&ConfigBaseline>, keep_binary: bool) -> Result<Outcome> {
        execute(
            &mut self.fs,
            &mut self.scm,
            &mut self.log,
            TX,
            Operation::Remove {
                expected,
                keep_binary,
            },
        )
    }
    fn untouched(&self) {
        assert_eq!(self.log.count("stop old"), 0);
        assert_eq!(self.log.count("protect"), 0);
        assert_eq!(self.log.count("backup exe"), 0);
        assert!(!self.log.0.borrow().locked);
    }
}
#[test]
fn n36_first_read_failure_aborts_without_mutations() {
    for file in [Config, Binary] {
        let mut f = Fixture::new(&[]);
        let original = f.fs.files.clone();
        f.fs.read_failure = Some(file);
        assert_eq!(f.apply(old()).unwrap_err().message, "first read");
        assert!(f.remove(None, false).is_err());
        assert_eq!(f.fs.files, original);
        assert_eq!(f.scm.service, Some(info()));
        f.untouched();
    }
}
#[test]
fn n37_empty_files_are_backed_up_and_restored() {
    let mut f = Fixture::new(&["start new"]);
    f.fs.files = HashMap::from([(Config, vec![]), (Binary, vec![])]);
    assert!(f.apply(ConfigBaseline::Corrupt).is_err());
    assert_eq!(
        f.fs.files,
        HashMap::from([(Config, vec![]), (Binary, vec![])])
    );
    assert_eq!(f.log.count("cleanup"), 2);
    assert_eq!(f.log.count("restart"), 1);
}
#[test]
fn n38_foreign_accounts_and_images_are_rejected_before_stop() {
    for service in [
        ServiceInfo {
            account: "Other".into(),
            ..info()
        },
        ServiceInfo {
            image: "wrong".into(),
            ..info()
        },
        ServiceInfo {
            own_process: false,
            ..info()
        },
    ] {
        let mut f = Fixture::new(&[]);
        f.scm.service = Some(service);
        assert!(f.apply(old()).is_err());
        assert!(f.remove(None, false).is_err());
        f.untouched();
    }
    for account in ["", "LocalSystem", r"NT AUTHORITY\LocalSystem"] {
        ServiceInfo {
            account: account.into(),
            ..info()
        }
        .validate(IMAGE)
        .unwrap();
    }
}
#[test]
fn n39_baseline_conflicts_abort_before_stop_even_after_abandonment() {
    for expected in [
        ConfigBaseline::Valid {
            generation: String::new(),
        },
        ConfigBaseline::Missing,
        ConfigBaseline::Corrupt,
    ] {
        let mut f = Fixture::new(&[]);
        f.log.0.borrow_mut().abandoned = true;
        assert_eq!(f.apply(expected.clone()).unwrap_err().kind, "conflict");
        assert_eq!(
            f.remove(Some(&expected), false).unwrap_err().kind,
            "conflict"
        );
        f.untouched();
        assert!(f.fs.diagnostic.contains("重新预检"));
    }
}
#[test]
fn n40_noncritical_failures_do_not_block_restart_and_undo_is_reversed() {
    let mut f = Fixture::new(&[
        "start new",
        "restore description",
        "restore recovery",
        "cleanup",
    ]);
    let original = f.fs.files.clone();
    let err = f.apply(old()).unwrap_err();
    assert!(err.message.contains("回滚告警"));
    assert!(!err.message.contains("回滚失败"));
    assert_eq!(f.fs.files, original);
    assert_eq!(f.scm.service, Some(info()));
    assert_eq!(f.fs.diagnostic, err.message);
    let t = f.log.0.borrow();
    assert!(t.steps.ends_with(&[
        "stop new",
        "restore description",
        "restore recovery",
        "restore start",
        "restore config",
        "restore exe",
        "cleanup",
        "cleanup",
        "restart"
    ]));
}
#[test]
fn n41_core_restore_failure_keeps_backup_and_prevents_restart() {
    for (step, file) in [("restore config", Config), ("restore exe", Binary)] {
        let mut f = Fixture::new(&["start new", step]);
        let original = f.fs.files.clone();
        let err = f.apply(old()).unwrap_err();
        assert!(err.message.contains("回滚失败") && err.message.contains(".bak"));
        assert_eq!(
            f.fs.backups,
            HashMap::from([(file, original[&file].clone())])
        );
        assert_eq!(f.log.count(step), 5);
        assert_eq!(f.log.count("40ms"), 4);
        assert_eq!(f.log.count("restart"), 0);
        assert!(!f.scm.service.unwrap().running);
    }
    let mut f = Fixture::new(&["start new", "restore start"]);
    assert!(f.apply(old()).is_err());
    assert_eq!(f.log.count("restart"), 0);
}
#[test]
fn n42_unconfirmed_stop_preserves_running_files_and_all_backups() {
    let mut f = Fixture::new(&["start new", "stop new"]);
    let original = f.fs.files.clone();
    let err = f.apply(old()).unwrap_err();
    assert!(err.message.contains("停止部署实例失败"));
    assert_eq!(f.fs.backups, original);
    assert_eq!(f.fs.files[&Binary], b"new");
    assert!(f.scm.service.unwrap().running);
    assert_eq!(f.log.count("restore config") + f.log.count("cleanup"), 0);
}
#[test]
fn apply_captures_identity_and_confirms_generation_and_verify() {
    let mut f = Fixture::new(&[]);
    let g = f.apply(old()).unwrap().generation.unwrap();
    assert_eq!(g.len(), 32);
    assert_eq!(f.scm.started, Some((g.clone(), true)));
    let snapshot = ConfigSnapshot::from_read(Ok(Some(&f.fs.files[&Config])));
    assert_eq!(snapshot.baseline, ConfigBaseline::Valid { generation: g });
    assert_eq!(
        snapshot.settings.unwrap().profiles[0].ssid_hex.as_deref(),
        Some("4142")
    );
    assert_eq!(
        f.scm.props.recovery.actions,
        vec![(1, 15000), (1, 30000), (1, 60000)]
    );
    assert_eq!(f.scm.props.recovery.reset_seconds, 86400);
    assert!(f.fs.backups.is_empty());
    assert!(f.scm.service.unwrap().automatic());
}
#[test]
fn failure_at_each_apply_step_restores_only_completed_changes() {
    for step in [
        "preflight",
        "properties",
        "profiles",
        "protect",
        "stop old",
        "backup exe",
        "write exe",
        "backup config",
        "write config",
        "auto",
        "recovery",
        "describe",
        "start new",
    ] {
        let mut f = Fixture::new(&[step]);
        let original = f.fs.files.clone();
        assert!(f.apply(old()).unwrap_err().message.contains(step));
        assert_eq!(f.fs.files, original, "{step}");
        assert_eq!(f.scm.service, Some(info()), "{step}");
        assert_eq!(f.scm.props, Properties::default());
        assert!(f.fs.backups.is_empty());
    }
}
#[test]
fn new_service_and_files_are_removed_only_when_created_by_this_transaction() {
    for step in ["register", "describe", "start new"] {
        let mut f = Fixture::new(&[step]);
        f.scm.service = None;
        f.fs.files.clear();
        assert!(f.apply(ConfigBaseline::Missing).is_err());
        assert!(f.scm.service.is_none());
        assert_eq!(f.log.count("unregister"), usize::from(step != "register"));
        assert!(f.fs.files.is_empty());
    }
}
#[test]
fn bad_write_is_detected_and_original_stopped_service_stays_stopped() {
    let mut f = Fixture::new(&[]);
    f.fs.corrupt_write = true;
    f.scm.service.as_mut().unwrap().running = false;
    let original = f.fs.files.clone();
    assert_eq!(f.apply(old()).unwrap_err().kind, "verifyFile");
    assert_eq!(f.fs.files, original);
    assert_eq!(f.log.count("restart"), 0);
}
#[test]
fn marked_for_delete_is_never_treated_as_missing() {
    let mut f = Fixture::new(&[]);
    f.scm.marked = true;
    let e = f.apply(old()).unwrap_err();
    assert_eq!(e.win32_code, Some(1072));
    assert_eq!(e.transaction_id, Some(TX.simple().to_string()));
    f.untouched();
}
#[test]
fn remove_preserves_settings_skips_self_and_is_idempotent() {
    for keep in [true, false] {
        let mut f = Fixture::new(&[]);
        let original = f.fs.files[&Config].clone();
        f.remove(Some(&old()), keep).unwrap();
        assert_eq!(f.fs.files[&Config], original);
        assert_eq!(f.fs.files.contains_key(&Binary), keep);
        assert!(f.scm.service.is_none());
        f.remove(None, false).unwrap();
        assert_eq!(f.log.count("unregister"), 1);
        assert_eq!(f.log.count("removed"), 1);
    }
}
#[test]
fn remove_retries_locked_image_and_reverses_failed_unregistration() {
    for step in ["delete exe", "unregister"] {
        let mut f = Fixture::new(&[step]);
        let original = f.fs.files.clone();
        assert!(f.remove(None, false).is_err());
        assert_eq!(f.fs.files, original);
        assert_eq!(f.scm.service, Some(info()));
        assert_eq!(
            f.log.count("300ms"),
            if step == "delete exe" { 9 } else { 0 }
        );
    }
}

#[test]
fn verify_online_failure_rolls_back_but_normal_start_allows_offline() {
    let mut f = Fixture::new(&["verify-online"]);
    let original = f.fs.files.clone();
    assert_eq!(f.apply(old()).unwrap_err().message, "verify-online");
    assert_eq!(f.fs.files, original);
    assert_eq!(f.scm.service, Some(info()));
    assert_eq!(f.log.count("restart"), 1);
    assert_eq!(f.log.count("stop new"), 0);
    f.install(old(), false).unwrap();
    assert!(!f.scm.started.unwrap().1);
    assert_eq!(f.log.count("verify-online"), 1);
}

#[test]
fn empty_generation_is_a_valid_legacy_baseline_and_unchanged_exe_is_skipped() {
    let mut f = Fixture::new(&[]);
    let legacy = ConfigBaseline::Valid {
        generation: String::new(),
    };
    let xml = encode_settings(&settings(), EncodeMode::Submission(&legacy)).unwrap();
    f.fs.files.insert(Config, xml.into_bytes());
    f.fs.files.insert(Binary, b"new".to_vec());
    f.apply(legacy).unwrap();
    assert_eq!(f.log.count("backup exe") + f.log.count("write exe"), 0);
    assert_eq!(f.log.count("cleanup"), 1);
}

#[test]
fn clean_up_errors_are_warnings_on_success_and_orphan_images_are_preserved() {
    let mut f = Fixture::new(&["cleanup"]);
    let outcome = f.apply(old()).unwrap();
    assert_eq!(outcome.warnings.len(), 2);
    assert!(f.fs.diagnostic.contains(".bak"));
    assert!(f.scm.service.unwrap().running);
    let mut f = Fixture::new(&[]);
    f.scm.service = None;
    f.fs.files.remove(&Config);
    assert_eq!(
        f.apply(ConfigBaseline::Missing).unwrap_err().kind,
        "imageConflict"
    );
    assert_eq!(f.fs.files[&Binary], b"old");
    f.untouched();
}
