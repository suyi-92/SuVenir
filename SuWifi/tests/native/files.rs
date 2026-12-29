use super::*;
use std::{
    fs::{self, File},
    os::windows::fs::OpenOptionsExt,
};
use suwifi_core::storage::logs::MAX_LOG;
use tempfile::TempDir;

fn isolated() -> (TempDir, Files) {
    let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local/m4b");
    fs::create_dir_all(&parent).unwrap();
    let dir = tempfile::tempdir_in(parent).unwrap();
    let root = dir.path().canonicalize().unwrap();
    (
        dir,
        Files(Directory {
            root,
            machine: false,
        }),
    )
}

#[test]
fn stop_timeout_skips_both_files_when_the_log_lock_is_busy() {
    let (_dir, f) = isolated();
    let guard = LOG_LOCK.lock().unwrap();
    let reporter = Reporter::new(f.clone());
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn(move || {
        reporter.try_stop_event(
            "停止超时",
            "fixture",
            Instant::now() + Duration::from_secs(5),
        );
        let _ = tx.send(());
    });
    let completed = rx.recv_timeout(Duration::from_secs(1));
    drop(guard);
    worker.join().unwrap();
    completed.unwrap();
    assert!(f.events().unwrap().is_none() && f.status().unwrap().is_none());
}

#[test]
fn machine_dacl_is_protected_without_forcing_an_owner() {
    use windows_sys::Win32::Security::*;
    for directory in [false, true] {
        let sd = crate::storage::acl::Descriptor::machine(directory).unwrap();
        let raw = sd.attributes().lpSecurityDescriptor;
        let mut owner = std::ptr::null_mut();
        let (mut defaulted, mut control, mut rev) = (0, 0, 0);
        let mut acl = std::ptr::null_mut();
        let mut present = 0;
        unsafe {
            assert_ne!(
                GetSecurityDescriptorOwner(raw, &mut owner, &mut defaulted),
                0
            );
            assert!(owner.is_null());
            assert_ne!(GetSecurityDescriptorControl(raw, &mut control, &mut rev), 0);
            assert_ne!(control & SE_DACL_PROTECTED, 0);
            assert_ne!(
                GetSecurityDescriptorDacl(raw, &mut present, &mut acl, &mut defaulted),
                0
            );
            assert!(present != 0 && !acl.is_null());
            assert_eq!((*acl).AceCount, 3);
        }
    }
}

#[test]
fn oversized_settings_are_corrupt_but_never_missing_or_truncated_for_backup() {
    let (_dir, mut f) = isolated();
    let path = f.0.root.join("settings.xml");
    File::create(&path)
        .unwrap()
        .set_len(SETTINGS_LIMIT + 1)
        .unwrap();
    assert_eq!(f.snapshot().baseline, ConfigBaseline::Corrupt);
    assert!(matches!(f.read(FileId::Settings), FileReadState::ReadFailed(e) if e.kind == "size"));
    assert_eq!(fs::metadata(&path).unwrap().len(), SETTINGS_LIMIT + 1);
    let _lock = File::options()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    assert!(matches!(
        f.snapshot().baseline,
        ConfigBaseline::Unreadable { .. }
    ));
}

#[test]
fn n43_locked_status_does_not_suppress_event_or_arm_heartbeat() {
    let (_dir, f) = isolated();
    let path = f.0.root.join("status.txt");
    let lock = File::options()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    let mut r = Reporter::new(f.clone());
    r.write("联网正常", "目标\r\n可达", true, 0);
    assert!(f.events().unwrap().unwrap().contains("目标  可达\r\n"));
    drop(lock);
    assert_eq!(fs::read(path).unwrap(), b"");
    r.write("联网正常", "one", false, 1);
    r.write("联网正常", "two", false, 60000);
    assert!(f.status().unwrap().unwrap().0.ends_with("one"));
    r.write("联网正常", "three", false, 60001);
    assert!(f.status().unwrap().unwrap().0.ends_with("three"));
    assert_eq!(f.events().unwrap().unwrap().lines().count(), 1);
}
#[test]
fn locked_log_does_not_block_status_and_validation_is_second_line() {
    let (_dir, f) = isolated();
    let _lock = File::options()
        .create_new(true)
        .write(true)
        .share_mode(0)
        .open(f.0.root.join("events.log"))
        .unwrap();
    let mut r = Reporter::new(f.clone());
    r.validation = Some("服务账户配置待复核".into());
    r.report_status_and_event("启动检查", "测试", true);
    assert!(f
        .status()
        .unwrap()
        .unwrap()
        .0
        .ends_with("测试\n服务账户配置待复核"));
}
#[test]
fn n44_n45_rotate_before_append_only_over_one_mib() {
    for over in [0, 1] {
        let (_dir, f) = isolated();
        let line = logs::event_line("abc");
        let old = vec![b'x'; MAX_LOG - line.len() + over];
        f.0.replace("events.log", &old).unwrap();
        f.0.append(&line).unwrap();
        let current = f.events().unwrap().unwrap();
        assert!(current.ends_with(&line));
        let previous = f.0.read("events.log.1", MAX_LOG as _).unwrap();
        if over == 0 {
            assert_eq!(current.len(), MAX_LOG);
            assert!(previous.is_none());
        } else {
            assert_eq!(previous, Some(old));
            assert_eq!(current, line);
        }
    }
}
#[test]
fn legacy_oversize_log_and_multibyte_detail_are_trimmed_safely() {
    let (_dir, f) = isolated();
    f.0.replace("events.log", "界".repeat(MAX_LOG / 3 + 2).as_bytes())
        .unwrap();
    let line = logs::event_line(&"界".repeat(3000));
    f.0.append(&line).unwrap();
    assert!(line.len() <= 4096);
    assert_eq!(f.events().unwrap().unwrap(), line);
    let archived = text(&f.0, "events.log.1", MAX_LOG as _).unwrap().unwrap();
    assert_eq!(archived.len(), MAX_LOG / 3 * 3);
}
#[test]
fn three_read_states_backup_create_new_and_byte_roundtrip() {
    let (_dir, mut f) = isolated();
    let file = FileId::Settings;
    assert_eq!(f.read(file), FileReadState::Missing);
    f.replace(file, b"").unwrap();
    assert_eq!(f.read(file), FileReadState::Present(vec![]));
    let id = Uuid::from_u128(55);
    let path = f.backup(file, id, b"").unwrap();
    assert!(f.backup(file, id, b"other").is_err());
    assert_eq!(fs::read(&path).unwrap(), b"");
    f.clean_backup(file, id).unwrap();
    f.replace(file, &[0, 255, 1]).unwrap();
    assert_eq!(f.read(file), FileReadState::Present(vec![0, 255, 1]));
    let _lock = File::options()
        .read(true)
        .share_mode(0)
        .open(f.0.root.join(file.name()))
        .unwrap();
    assert!(matches!(f.read(file), FileReadState::ReadFailed(_)));
}
#[test]
fn refuses_aliased_files_and_wrong_types() {
    let (_dir, f) = isolated();
    let other = f.0.root.join("other");
    fs::write(&other, b"unchanged").unwrap();
    fs::hard_link(&other, f.0.root.join("settings.xml")).unwrap();
    assert!(f.preflight().is_err());
    assert!(f.0.replace("settings.xml", b"changed").is_err());
    assert_eq!(fs::read(other).unwrap(), b"unchanged");
    fs::create_dir(f.0.root.join("ui.xml")).unwrap();
    assert!(text(&f.0, "ui.xml", 4096).is_err());
}
#[test]
fn setup_log_retains_sixteen_transactions_and_ui_limit_is_bytes() {
    let (_dir, f) = isolated();
    for i in 1..=17 {
        record(&f.0, Uuid::from_u128(i), "error\nextra").unwrap();
    }
    let log = text(&f.0, "setup.log", 65536).unwrap().unwrap();
    assert_eq!(log.lines().count(), 16);
    assert!(logs::setup_detail(&log, Uuid::from_u128(1)).is_none());
    let line = logs::setup_detail(&log, Uuid::from_u128(17)).unwrap();
    chrono::DateTime::parse_from_rfc3339(line.split_whitespace().nth(1).unwrap()).unwrap();
    assert!(line.ends_with("error extra"));
    f.0.replace("ui.xml", &vec![b'x'; 4096]).unwrap();
    assert_eq!(text(&f.0, "ui.xml", 4096).unwrap().unwrap().len(), 4096);
    f.0.replace("ui.xml", &vec![b'x'; 4097]).unwrap();
    assert!(text(&f.0, "ui.xml", 4096).is_err());
}

#[test]
fn diagnostics_prefer_machine_and_fall_back_only_by_transaction_id() {
    let (_a, machine) = isolated();
    let (_b, local) = isolated();
    let first = Uuid::from_u128(10);
    let second = Uuid::from_u128(20);
    record(&machine.0, first, "machine").unwrap();
    record(&local.0, first, "local").unwrap();
    record(&local.0, second, "second").unwrap();
    assert!(find_setup(first, Ok(machine.clone()), || panic!())
        .unwrap()
        .unwrap()
        .ends_with("machine"));
    let lookup = |id| find_setup(id, Ok(machine.clone()), || Ok(local.0.clone())).unwrap();
    assert!(lookup(second).unwrap().ends_with("second"));
    assert_eq!(lookup(Uuid::from_u128(30)), None);
    let _lock = File::options()
        .read(true)
        .share_mode(0)
        .open(machine.0.root.join("setup.log"))
        .unwrap();
    assert!(lookup(first).unwrap().ends_with("local"));
}
