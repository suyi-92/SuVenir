use super::*;

fn request(home: &Path, alias: &str) -> Mutation {
    Mutation {
        targets: vec![],
        create_override: false,
        approved_diff: None,
        expected_revision: read_config(home, "tester").revision,
        original_alias: None,
        remove: false,
        alias: alias.into(),
        address: "example.test".into(),
        user: "login".into(),
        port: 2202,
        identity_index: None,
        identity: None,
    }
}
fn current<'a>(snapshot: &'a ConfigDiscovery, alias: &str) -> &'a ConfigHost {
    snapshot
        .hosts
        .iter()
        .find(|host| host.alias == alias)
        .unwrap()
}

#[test]
fn create_missing_directory_and_roundtrip_selected_include_block() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let mut first = request(home, "initial");
    first.identity = Some("C:/outside keys/key".into());
    let mut plan = None;
    change(home, "tester", None, &first, Some(&mut plan)).unwrap();
    let plan = plan.unwrap();
    let created = mutate(home, "tester", None, &first).unwrap();
    assert_eq!(created.source_digests.get(&plan.path), Some(&plan.digest));
    assert_eq!(
        current(&created, "initial").local_identities,
        ["C:/outside keys/key"]
    );
    let dir = home.join(".ssh");
    let root = dir.join("config");
    let include = dir.join("team.conf");
    let root_text = format!(
        "Include \"{}\"\r\nHost *\r\n ServerAliveInterval 42\r\n",
        include.to_string_lossy().replace('\\', "/")
    );
    fs::write(&root, &root_text).unwrap();
    let original = "# team\r\nHost  one  # job\r\n\tHostName=example.test # address\r\n  User login\r\n\tPort 2202\r\n\tProxyJump jump\r\n\tIdentityFile first.key\r\n\tIdentityFile \"second key\" # second\r\n  LogLevel ERROR\r\n# adjacent\r\nHost jump\r\n HostName gateway.example\r\n";
    fs::write(&include, original).unwrap();
    #[cfg(windows)]
    {
        let user = std::process::Command::new("whoami").output().unwrap();
        let user = String::from_utf8_lossy(&user.stdout);
        let acl = std::process::Command::new("icacls")
            .arg(&include)
            .args([
                "/inheritance:r",
                "/grant:r",
                &format!("{}:(F)", user.trim()),
            ])
            .output()
            .unwrap();
        assert!(
            acl.status.success(),
            "{}",
            String::from_utf8_lossy(&acl.stderr)
        );
    }
    let mut update = request(home, "renamed");
    update.original_alias = Some("one".into());
    update.identity_index = Some(1);
    update.identity = Some("C:/external keys/new key".into());
    update.port = 2223;
    let result = mutate(home, "tester", None, &update).unwrap();
    assert_eq!(
        current(&result, "renamed").local_identities,
        ["first.key", "C:/external keys/new key"]
    );
    assert_eq!(
        fs::read_to_string(&include).unwrap(),
        original
            .replace("Host  one", "Host  renamed")
            .replace("Port 2202", "Port 2223")
            .replace("\"second key\"", "\"C:/external keys/new key\"")
    );
    assert_eq!(fs::read_to_string(&root).unwrap(), root_text);
    let ssh = if cfg!(windows) {
        PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/OpenSSH/ssh.exe")
    } else {
        PathBuf::from("ssh")
    };
    let output = std::process::Command::new(ssh)
        .arg("-G")
        .arg("-F")
        .arg(&root)
        .arg("renamed")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let effective = String::from_utf8_lossy(&output.stdout).to_lowercase();
    for field in [
        "hostname example.test",
        "port 2223",
        "user login",
        "proxyjump jump",
        "identityfile first.key",
        "identityfile c:/external keys/new key",
        "serveraliveinterval 42",
    ] {
        assert!(effective.contains(field), "{field}");
    }
    update.original_alias = Some("renamed".into());
    update.remove = true;
    update.expected_revision = result.revision;
    let removed = mutate(home, "tester", None, &update).unwrap();
    assert_eq!(removed.hosts.len(), 1);
    assert_eq!(removed.hosts[0].alias, "jump");
    assert!(fs::read_to_string(&include)
        .unwrap()
        .contains("# adjacent\r\nHost jump\r\n HostName gateway.example\r\n"));
}

#[test]
fn reject_revision_collisions_dynamic_shared_and_shadowed_writes() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    fs::write(&path, "Host a b\nHost solo\n Port 222\n").unwrap();
    let mut update = request(home, "solo");
    assert!(mutate(home, "tester", None, &update)
        .err()
        .unwrap()
        .contains("已经存在"));
    update.alias = "new".into();
    update.original_alias = Some("a".into());
    assert!(mutate(home, "tester", None, &update).is_err());
    fs::write(&path, "Host a\nHost a\nMatch exec false\nHost x\n").unwrap();
    assert!(mutate(home, "tester", None, &update)
        .err()
        .unwrap()
        .contains("外部"));
    let complex = read_config(home, "tester");
    assert!(complex.hosts.iter().all(|h| !h.editable));
    fs::write(&path, "Port 33\nHost a\n").unwrap();
    let mut shadowed = request(home, "a");
    shadowed.original_alias = Some("a".into());
    assert!(mutate(home, "tester", None, &shadowed)
        .err()
        .unwrap()
        .contains("有效值"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "Port 33\nHost a\n");
}

#[test]
fn unrelated_hosts_retain_revisions_and_jump_dependents_change() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let before = "Host a\n Port 22\nHost b\n User keeper\nHost c\n ProxyJump a\n";
    fs::write(&path, before).unwrap();
    let first = read_config(home, "tester");
    fs::write(&path, before.replace("Port 22", "Port 2211")).unwrap();
    let after = read_config(home, "tester");
    assert_eq!(
        current(&first, "b").target_revision,
        current(&after, "b").target_revision
    );
    assert_ne!(
        current(&first, "c").target_revision,
        current(&after, "c").target_revision
    );
    assert_ne!(
        current(&first, "a").target_revision,
        current(&after, "a").target_revision
    );
}

#[test]
fn deletion_respects_openssh_empty_keyword_retry() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    fs::write(&path, "Host a\n Port 2201\n=Host b\n Port 2202\n").unwrap();
    let mut edit = request(home, "a");
    edit.original_alias = Some("a".into());
    edit.remove = true;
    let result = mutate(home, "tester", None, &edit).unwrap();
    assert_eq!(current(&result, "b").port, 2202);
    assert_eq!(fs::read_to_string(path).unwrap(), "=Host b\n Port 2202\n");
}

#[test]
fn shared_override_requires_actual_candidate_approval_and_preserves_original_block() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = "Host a b\n Port 222\n IdentityFile shared.key\n";
    fs::write(&path, original).unwrap();
    let mut edit = request(home, "a");
    edit.original_alias = Some("a".into());
    edit.create_override = true;
    let mut output = None;
    change(home, "tester", None, &edit, Some(&mut output)).unwrap();
    let preview = output.unwrap();
    assert!(preview.diff.contains("+Host a # SuTerm host override"));
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    assert!(mutate(home, "tester", None, &edit).is_err());
    edit.approved_diff = Some(preview.digest);
    let changed = mutate(home, "tester", None, &edit).unwrap();
    assert!(current(&changed, "a").is_override);
    assert_eq!(current(&changed, "a").port, 2202);
    assert_eq!(current(&changed, "b").port, 222);
    edit.create_override = false;
    edit.remove = true;
    edit.expected_revision = changed.revision;
    let removed = mutate(home, "tester", None, &edit).unwrap();
    assert_eq!(current(&removed, "a").port, 222);
    assert_eq!(fs::read_to_string(path).unwrap(), original);
}

#[test]
fn independent_config_and_legacy_checkpoint_match_both_tokens() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let selected = home.join("custom.config");
    fs::write(
        &selected,
        "Host a\n HostName example.test\n Port 2202\n User login\nHost b\n Port 3300\n",
    )
    .unwrap();
    let scan = || {
        read_candidate(
            home,
            "tester",
            None,
            None,
            Some(&selected),
            &["other".into()],
        )
    };
    let first = scan();
    assert!(first.target_revisions["other"].starts_with("host-"));
    let a = &first.hosts[0];
    let legacy = serde_json::json!({"label":"a","hostId":"old-id","address":"example.test","port":2202,"user":"login","sshAlias":"a","configRevision":first.revision});
    let record: crate::sftp_journal::Target = serde_json::from_value(legacy).unwrap();
    let saved = record.config_revision.unwrap();
    assert!(crate::ssh::checkpoint_revisions_current(
        &saved,
        &a.target_revision,
        &first,
        Some("a"),
        "a"
    ));
    let mut edit = request(home, "b");
    edit.original_alias = Some("b".into());
    edit.expected_revision = first.revision.clone();
    change_file(home, "tester", None, &edit, None, Some(&selected)).unwrap();
    let changed = scan();
    assert_ne!(first.revision, changed.revision);
    assert_eq!(a.target_revision, changed.hosts[0].target_revision);
    assert!(!crate::ssh::checkpoint_revisions_current(
        &saved,
        &a.target_revision,
        &changed,
        Some("a"),
        "a"
    ));
    assert!(!home.join(".ssh").exists());
}

#[cfg(windows)]
#[test]
fn file_held_by_an_editor_is_unchanged_and_retry_edits_once() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = "Host dev\n Port 22\n";
    fs::write(&path, original).unwrap();
    let mut edit = request(home, "dev");
    edit.original_alias = Some("dev".into());
    edit.port = 2211;
    let guard = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .unwrap();
    assert!(mutate(home, "tester", None, &edit).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    drop(guard);
    let saved = mutate(home, "tester", None, &edit).unwrap();
    assert_eq!(current(&saved, "dev").port, 2211);
    assert_eq!(
        fs::read_to_string(&path)
            .unwrap()
            .matches("Host dev")
            .count(),
        1
    );
}

#[test]
fn custom_relative_names_resolve_before_launch_and_directories_report_an_error() {
    let name = Path::new("suterm-config-fixture-not-created");
    let resolved = absolute_file(name).unwrap();
    assert!(resolved.is_absolute());
    assert_eq!(resolved, std::env::current_dir().unwrap().join(name));
    assert!(absolute_file(Path::new("."))
        .unwrap_err()
        .contains("指定文件"));
}
