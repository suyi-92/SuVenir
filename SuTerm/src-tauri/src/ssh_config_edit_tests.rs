use super::*;

fn request(home: &Path, alias: &str) -> Mutation {
    Mutation {
        targets: vec![],
        create_override: false,
        approved_diff: None,
        expected_revision: read_config(home, &user_and_system().0).revision,
        original_alias: None,
        remove: false,
        alias: alias.into(),
        address: "example.test".into(),
        user: "login".into(),
        port: 2202,
        inherit_user: false,
        inherit_port: false,
        identity_index: None,
        identity: None,
        write_config_proxy: None,
        route: None,
    }
}
fn current<'a>(snapshot: &'a ConfigDiscovery, alias: &str) -> &'a ConfigHost {
    snapshot
        .hosts
        .iter()
        .find(|host| host.alias == alias)
        .unwrap()
}

fn effective_with_openssh(path: &Path, alias: &str) -> String {
    let ssh = if cfg!(windows) {
        PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/OpenSSH/ssh.exe")
    } else {
        PathBuf::from("ssh")
    };
    let output = std::process::Command::new(ssh)
        .arg("-G")
        .arg("-F")
        .arg(path)
        .arg(alias)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).to_lowercase()
}

#[test]
fn new_host_inherits_defaults_without_reordering_existing_hosts() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let first = "# Working hosts\n\n";
    let node10 = "Host node10\n    HostName node10.test\n\tProxyCommand relay %h %p # retain\n";
    let node2 = "Host node2 # keep this with node2\n    HostName node2.test\n";
    let defaults = "# Defaults\nHost *\n\tUser inherited\n\tPort 6622\n\tIdentityFile shared.key\n";
    let original = format!("{first}{node10}\n{node2}\n{defaults}");
    fs::write(&path, &original).unwrap();
    let before = read_config(home, &user_and_system().0);

    let mut edit = request(home, "node3");
    edit.user.clear();
    edit.port = 22;
    edit.inherit_user = true;
    edit.inherit_port = true;
    let mut preview = None;
    change(home, &user_and_system().0, None, &edit, Some(&mut preview)).unwrap();
    let preview = preview.unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    assert_eq!(
        serde_json::to_value(&preview).unwrap()["target"],
        serde_json::json!({"user":"inherited", "port":6622})
    );

    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
    let sparse = "Host node3\n    HostName example.test\n";
    let expected = format!("{first}{node10}\n{node2}\n{sparse}\n{defaults}");
    assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    assert_eq!(
        saved.source_digests.get(&preview.path),
        Some(&preview.digest)
    );
    let host = current(&saved, "node3");
    assert_eq!(host.user, "inherited");
    assert_eq!(host.port, 6622);
    assert_eq!(host.identity_file.as_deref(), Some("shared.key"));
    assert!(host.local_identities.is_empty());
    assert_eq!(
        current(&saved, "node2").target_revision,
        current(&before, "node2").target_revision
    );
    assert_eq!(
        saved.matching_directives["node10"],
        before.matching_directives["node10"]
    );
    assert_eq!(current(&saved, "node10").target_revision, saved.revision);
    assert_eq!(current(&before, "node10").target_revision, before.revision);
    let effective = effective_with_openssh(&path, "node3");
    for field in [
        "hostname example.test",
        "user inherited",
        "port 6622",
        "identityfile shared.key",
    ] {
        assert!(effective.contains(field), "{field}");
    }
}

#[test]
fn new_hosts_can_override_user_port_and_identity_independently() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let defaults = "Host *\n  User inherited\n  Port 6622\n  IdentityFile shared.key\n";
    fs::write(&path, defaults).unwrap();
    let mut first = request(home, "dev10");
    first.inherit_user = true;
    first.user.clear();
    first.identity = Some("my key".into());
    let saved = mutate(home, &user_and_system().0, None, &first).unwrap();
    let host = current(&saved, "dev10");
    assert_eq!((host.user.as_str(), host.port), ("inherited", 2202));
    assert_eq!(host.local_identities, ["my key"]);
    assert_eq!(host.identity_files[1].path, "shared.key");

    let mut second = request(home, "dev2");
    second.inherit_port = true;
    second.port = 22;
    let saved = mutate(home, &user_and_system().0, None, &second).unwrap();
    let host = current(&saved, "dev2");
    assert_eq!((host.user.as_str(), host.port), ("login", 6622));
    assert_eq!(host.identity_file.as_deref(), Some("shared.key"));
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("Host dev10\n    HostName example.test\n    Port 2202\n    IdentityFile \"my key\"\n\nHost dev2\n    HostName example.test\n    User login\n\n{defaults}")
    );
}

#[test]
fn rename_preserves_all_other_blocks_and_boundaries() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let include = home.join(".ssh/team.conf");
    fs::write(&include, "IdentityFile team.key\n").unwrap();
    let path = home.join(".ssh/config");
    let prefix = "Host early10\nHost early2\nHost *\n    User login\n    Port 2202\nHost shared pair\nHost dup\nHost dup\nHost manage # SuTerm host override\nMatch originalhost conditional\n    ServerAliveInterval 5\nHost included\n    Include team.conf\n";
    let first = "Host build10 # exact\n\tHostName build-ten.test\n";
    let last = "Host build20\n\tHostName example.test\n";
    let suffix = "# Next team\nHost after10\nHost after2\n";
    fs::write(&path, format!("{prefix}{first}{last}{suffix}")).unwrap();

    let mut edit = request(home, "build2");
    edit.original_alias = Some("build20".into());
    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
    let renamed = last.replace("Host build20", "Host build2");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("{prefix}{first}{renamed}{suffix}")
    );

    edit.expected_revision = saved.revision;
    edit.original_alias = Some("build2".into());
    edit.address = "new.test".into();
    mutate(home, &user_and_system().0, None, &edit).unwrap();
    let updated = renamed.replace("HostName example.test", "HostName new.test");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("{prefix}{first}{updated}{suffix}")
    );
    assert_eq!(
        fs::read_to_string(&include).unwrap(),
        "IdentityFile team.key\n"
    );
}

#[test]
fn preserves_order_crlf_eof_and_indented_notes() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let fixed =
        "\u{feff}# Heading\r\nHost dev5\r\n    HostName five.test\r\n    # Note for dev5\r\n\r\n";
    let original = format!(
        "{fixed}Host dev10\r\n    HostName ten.test\r\n\r\nHost dev2\r\n    HostName two.test"
    );
    fs::write(&path, original).unwrap();
    let mut edit = request(home, "dev10");
    edit.original_alias = Some("dev10".into());
    edit.address = "ten.test".into();
    edit.user = user_and_system().0;
    edit.port = 22;
    mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!(
            "{fixed}Host dev10\r\n    HostName ten.test\r\n\r\nHost dev2\r\n    HostName two.test"
        )
    );
}

#[test]
fn attached_host_comments_survive_creation_and_renaming() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let heading = "# Working hosts\n\n";
    let attached =
        "# Host beta is pinned to a maintenance window\nHost beta\n    HostName example.test\n";
    let suffix = "Host alpha\n";
    fs::write(&path, format!("{heading}{attached}{suffix}")).unwrap();
    let mut create = request(home, "omega");
    create.inherit_user = true;
    create.inherit_port = true;
    let saved = mutate(home, &user_and_system().0, None, &create).unwrap();
    let added = "Host omega\n    HostName example.test\n";
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("{heading}{attached}{suffix}{added}")
    );

    let mut rename = request(home, "gamma");
    rename.expected_revision = saved.revision;
    rename.original_alias = Some("beta".into());
    rename.user = user_and_system().0;
    rename.port = 22;
    mutate(home, &user_and_system().0, None, &rename).unwrap();
    let renamed = attached.replace("Host beta\n", "Host gamma\n");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        format!("{heading}{renamed}{suffix}{added}")
    );
}

#[test]
fn create_missing_directory_and_roundtrip_selected_include_block() {
    let home = tempfile::tempdir().unwrap();
    let home = home.path();
    let mut first = request(home, "initial");
    first.identity = Some("C:/outside keys/key".into());
    let mut plan = None;
    change(home, &user_and_system().0, None, &first, Some(&mut plan)).unwrap();
    let plan = plan.unwrap();
    let created = mutate(home, &user_and_system().0, None, &first).unwrap();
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
    let result = mutate(home, &user_and_system().0, None, &update).unwrap();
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
    let effective = effective_with_openssh(&root, "renamed");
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
    let removed = mutate(home, &user_and_system().0, None, &update).unwrap();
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
    assert!(mutate(home, &user_and_system().0, None, &update)
        .err()
        .unwrap()
        .contains("已经存在"));
    update.alias = "new".into();
    update.original_alias = Some("a".into());
    assert!(mutate(home, &user_and_system().0, None, &update).is_err());
    fs::write(&path, "Host a\nHost a\nMatch exec false\nHost x\n").unwrap();
    assert!(mutate(home, &user_and_system().0, None, &update)
        .err()
        .unwrap()
        .contains("外部"));
    let complex = read_config(home, &user_and_system().0);
    assert!(complex.hosts.iter().all(|h| !h.editable));
    fs::write(&path, "Port 33\nHost a\n").unwrap();
    let mut shadowed = request(home, "a");
    shadowed.original_alias = Some("a".into());
    assert!(mutate(home, &user_and_system().0, None, &shadowed)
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
    let first = read_config(home, &user_and_system().0);
    fs::write(&path, before.replace("Port 22", "Port 2211")).unwrap();
    let after = read_config(home, &user_and_system().0);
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
    let result = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert_eq!(current(&result, "b").port, 2202);
    assert_eq!(fs::read_to_string(path).unwrap(), "=Host b\n Port 2202\n");
}

#[test]
fn config_proxy_write_previews_the_exact_command_and_is_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = "Host zug\r\n\tPort 22\r\n\r\nHost dev\r\n\tHostName example.test\r\n\tPort 2202\r\n\tUser login";
    let command = r#""C:/Program Files/Git/mingw64/bin/connect.exe" -S 127.0.0.1:7890 %h %p"#;
    fs::write(&path, original).unwrap();
    let mut edit = request(home, "dev");
    edit.original_alias = Some("dev".into());
    edit.write_config_proxy = Some(true);
    let mut output = None;
    change(home, &user_and_system().0, None, &edit, Some(&mut output)).unwrap();
    let plan = output.unwrap();
    assert!(plan.diff.contains(&format!("+\tProxyCommand {command}")));
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
    let expected = format!("{original}\r\n\tProxyCommand {command}");
    assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    assert_eq!(saved.source_digests[&plan.path], plan.digest);
    assert_eq!(
        serde_json::to_value(current(&saved, "dev")).unwrap()["localProxyConfigured"],
        true
    );
    assert!(!current(&saved, "zug").local_proxy_configured);
    assert!(effective_with_openssh(&path, "dev")
        .lines()
        .any(|line| line == format!("proxycommand {}", command.to_lowercase())));

    edit.expected_revision = saved.revision.clone();
    let repeated = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert_eq!(repeated.revision, saved.revision);
    assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    edit.write_config_proxy = Some(false);
    let removed = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert!(!current(&removed, "dev").local_proxy_configured);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
}

#[test]
fn config_proxy_can_be_written_for_new_hosts_and_leaves_fallbacks_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let fallback = "Host *\n ProxyJump example-fallback\n";
    fs::write(&path, fallback).unwrap();
    let mut edit = request(home, "dev");
    edit.write_config_proxy = Some(true);
    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert!(current(&saved, "dev").local_proxy_configured);
    let candidate = fs::read_to_string(&path).unwrap();
    assert!(candidate.starts_with("Host dev\n"));
    assert!(candidate.ends_with(fallback));
    let effective = effective_with_openssh(&path, "dev");
    assert!(effective.contains("proxycommand "));
    assert!(!effective.contains("proxyjump example-fallback"));
}

#[test]
fn removing_config_proxy_preserves_comments_and_nonpreset_proxy_directives() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = format!(
        "Host dev\n HostName example.test\n User login\n Port 2202\n\tProxyCommand={LOCAL_PROXY_COMMAND}\n ProxyCommand {LOCAL_PROXY_COMMAND}  # route note\n ProxyCommand {LOCAL_PROXY_COMMAND} --other\n ProxyJump example-fallback\n"
    );
    fs::write(&path, &original).unwrap();
    let mut edit = request(home, "dev");
    edit.original_alias = Some("dev".into());
    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert!(current(&saved, "dev").local_proxy_configured);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);

    edit.write_config_proxy = Some(false);
    // The native 10.0 client retains this command comment whereas Windows 8.6 strips it.
    // Exposing this formerly shadowed directive must be refused before publishing.
    assert!(mutate(home,&user_and_system().0,None,&edit).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(),original);
}

#[test]
fn config_proxy_conflicts_leave_existing_proxy_rules_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    fs::write(home.join(".ssh/team.conf"), "ProxyJump included-route\n").unwrap();
    let host = "Host dev\n HostName example.test\n User login\n Port 2202\n";
    for (original, source) in [
        (format!("{host} ProxyJump existing\n"), "此 Host 块"),
        (
            format!("{host} ProxyCommand existing %h %p\n"),
            "此 Host 块",
        ),
        (format!("ProxyCommand earlier %h %p\n{host}"), "较早"),
        (format!("Host *\n ProxyJump none\n\n{host}"), "较早"),
        (
            format!("Match originalhost dev\n ProxyJump team\n\n{host}"),
            "较早",
        ),
        (format!("{host} Include team.conf\n"), "较早"),
    ] {
        fs::write(&path, &original).unwrap();
        let mut edit = request(home, "dev");
        edit.original_alias = Some("dev".into());
        edit.write_config_proxy = Some(true);
        let mut preview = None;
        let error = change(home, &user_and_system().0, None, &edit, Some(&mut preview))
            .err()
            .unwrap();
        assert!(error.contains(source), "{error}");
        assert!(preview.is_none());
        assert!(mutate(home, &user_and_system().0, None, &edit).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
    }
}

#[test]
fn deleting_hosts_keeps_one_original_separator_and_preserves_eof() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = "Host first\r\n Port 22\r\n\r\nHost middle\r\n\r\n User middle\r\n\r\n# next\r\nHost last\r\n Port 1234";
    fs::write(&path, original).unwrap();
    for (alias, expected) in [
        (
            "middle",
            "Host first\r\n Port 22\r\n\r\n# next\r\nHost last\r\n Port 1234",
        ),
        ("first", "# next\r\nHost last\r\n Port 1234"),
        ("last", "# next"),
    ] {
        let mut edit = request(home, alias);
        edit.original_alias = Some(alias.into());
        edit.remove = true;
        let mut output = None;
        change(home, &user_and_system().0, None, &edit, Some(&mut output)).unwrap();
        let plan = output.unwrap();
        let removed = mutate(home, &user_and_system().0, None, &edit).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        assert_eq!(removed.source_digests[&plan.path], plan.digest);
    }
}

#[test]
fn deleting_hosts_retains_comments_and_existing_wider_spacing() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    fs::create_dir(home.join(".ssh")).unwrap();
    let path = home.join(".ssh/config");
    let original = "# header\n\nHost first\n\n\nHost middle\n\t# standalone note\n\n Port 1234\n\n\nHost last\n\n";
    fs::write(&path, original).unwrap();
    for (alias, expected) in [
        (
            "middle",
            "# header\n\nHost first\n\n\n\t# standalone note\n\n\nHost last\n\n",
        ),
        (
            "last",
            "# header\n\nHost first\n\n\n\t# standalone note\n\n",
        ),
        ("first", "# header\n\n\n\t# standalone note\n\n"),
    ] {
        let mut edit = request(home, alias);
        edit.original_alias = Some(alias.into());
        edit.remove = true;
        mutate(home, &user_and_system().0, None, &edit).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }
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
    change(home, &user_and_system().0, None, &edit, Some(&mut output)).unwrap();
    let preview = output.unwrap();
    assert!(preview.diff.contains("+Host a"));
    assert!(!preview.diff.contains("SuTerm"));
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    assert!(mutate(home, &user_and_system().0, None, &edit).is_err());
    edit.approved_diff = Some(preview.digest);
    let changed = mutate(home, &user_and_system().0, None, &edit).unwrap();
    assert!(current(&changed, "a").is_override);
    assert_eq!(current(&changed, "a").port, 2202);
    assert_eq!(current(&changed, "b").port, 222);
    edit.create_override = false;
    edit.remove = true;
    edit.expected_revision = changed.revision;
    let removed = mutate(home, &user_and_system().0, None, &edit).unwrap();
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
    change_file(home, &user_and_system().0, None, &edit, None, Some(&selected), Some(&home.join("app-data/ssh-config-backups"))).unwrap();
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
    assert!(mutate(home, &user_and_system().0, None, &edit).is_err());
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    drop(guard);
    let saved = mutate(home, &user_and_system().0, None, &edit).unwrap();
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
        .err().unwrap()
        .contains("指定文件"));
}

#[test]
fn route_switches_preserve_github_unknown_fields_comments_and_default_bytes() {
    for newline in ["\n", "\r\n"] {
        let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();let path=home.join(".ssh/config");
        let github="Host github.com-work\n HostName github.com\n User git\n IdentitiesOnly yes\n ControlMaster no\n\n";
        let jump="Host jump-us\n HostName 192.0.2.2\n User relay\n Port 2223\n ProxyCommand none\n IdentityFile \"C:/SSH keys/jump key\"\n\n";
        let target="Host dev\n\tHostName example.test\n\tUser login\n\tPort 2202\n\t# keep route note\n\tProxyCommand old-command %h %p # trailing note\n\tProxyJump ignored-old\n\tServerAliveInterval 42\n\n";
        let defaults="# Defaults must remain last\nHost * !github.com-work\n  ProxyJump jump-us\n  TCPKeepAlive yes";
        let original=format!("# Heading\n\n{github}{jump}{target}{defaults}").replace('\n',newline);fs::write(&path,&original).unwrap();
        let mut edit=request(home,"dev");edit.original_alias=Some("dev".into());edit.route=Some(route::ConnectionRoute::Jump{chain:vec!["jump-us".into()]});
        let changed=mutate(home,&user_and_system().0,None,&edit).unwrap();let text=fs::read_to_string(&path).unwrap();
        assert!(text.contains(&github.replace('\n',newline)));assert!(text.contains(&jump.replace('\n',newline)));assert!(text.ends_with(&defaults.replace('\n',newline)));
        assert!(text.contains(&format!("\t# trailing note{newline}")));assert!(!text.contains("old-command"));assert!(!text.contains("ignored-old"));
        assert_eq!(current(&changed,"dev").route,edit.route.clone().unwrap());
        edit.expected_revision=changed.revision;edit.route=Some(route::ConnectionRoute::Proxy{command:LOCAL_PROXY_COMMAND.into()});
        let changed=mutate(home,&user_and_system().0,None,&edit).unwrap();
        assert_eq!(current(&changed,"dev").route,edit.route.clone().unwrap());
        edit.expected_revision=changed.revision;edit.route=Some(route::ConnectionRoute::Direct);
        let changed=mutate(home,&user_and_system().0,None,&edit).unwrap();assert_eq!(current(&changed,"dev").route,route::ConnectionRoute::Direct);
        let final_text=fs::read_to_string(&path).unwrap();assert!(final_text.contains("\tProxyCommand none"));assert!(final_text.ends_with(&defaults.replace('\n',newline)));
    }
}

#[test]
fn rejects_cycles_dangling_hops_referenced_delete_and_rename() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();let path=home.join(".ssh/config");
    let original="Host a\n HostName example.test\n User login\n Port 2202\n ProxyJump b\nHost b\n HostName example.test\n User login\n Port 2202\nHost *\n ServerAliveInterval 42\n";fs::write(&path,original).unwrap();
    for mode in ["self","cycle","missing","delete","rename"] {
        let mut edit=request(home,"b");edit.original_alias=Some("b".into());
        match mode {
            "self"=>edit.route=Some(route::ConnectionRoute::Jump{chain:vec!["b".into()]}),
            "cycle"=>edit.route=Some(route::ConnectionRoute::Jump{chain:vec!["a".into()]}),
            "missing"=>edit.route=Some(route::ConnectionRoute::Jump{chain:vec!["absent".into()]}),
            "delete"=>edit.remove=true,_=>edit.alias="renamed".into(),
        }
        assert!(mutate(home,&user_and_system().0,None,&edit).is_err(),"{mode}");assert_eq!(fs::read_to_string(&path).unwrap(),original);
    }
}

#[test]
fn external_change_and_openssh_prevalidation_failure_leave_original_untouched() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();let path=home.join(".ssh/config");
    fs::write(&path,"Host dev\n HostName old.test\n").unwrap();let mut edit=request(home,"dev");edit.original_alias=Some("dev".into());
    let external="Host dev\n HostName manual.test\n# external edit\n";fs::write(&path,external).unwrap();assert!(mutate(home,&user_and_system().0,None,&edit).err().unwrap().contains("外部"));assert_eq!(fs::read_to_string(&path).unwrap(),external);
    let invalid="Host dev\n HostName old.test\n UnsupportedSuTermTestDirective yes\n";fs::write(&path,invalid).unwrap();edit.expected_revision=read_config(home,&user_and_system().0).revision;
    assert!(mutate(home,&user_and_system().0,None,&edit).err().unwrap().contains("校验失败"));assert_eq!(fs::read_to_string(&path).unwrap(),invalid);
    assert!(!fs::read_dir(home.join(".ssh")).unwrap().flatten().any(|e|e.file_name().to_string_lossy().contains(".bak.suterm.")));
}

#[test]
fn backups_live_in_app_data_contain_exact_original_and_keep_last_ten() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();let path=home.join(".ssh/config");
    let original="Host dev\n HostName example.test\n User login\n Port 2202\n";fs::write(&path,original).unwrap();let mut edit=request(home,"dev");edit.original_alias=Some("dev".into());
    edit.address="changed.test".into();mutate(home,&user_and_system().0,None,&edit).unwrap();
    let directory=home.join("app-data/ssh-config-backups");
    let backups:Vec<_>=fs::read_dir(&directory).unwrap().flatten().collect();assert_eq!(backups.len(),1);assert_eq!(fs::read_to_string(backups[0].path()).unwrap(),original);
    assert_eq!(fs::read_dir(home.join(".ssh")).unwrap().count(),1);
    fs::write(directory.join("manual.bak"),"manual").unwrap();
    for i in 0..12 {backup_original(&path,format!("backup {i}").as_bytes(),&directory).unwrap();}rotate_backups(&directory);
    assert_eq!(fs::read_dir(&directory).unwrap().flatten().filter(|e|e.file_name().to_string_lossy().starts_with("config-")).count(),10);
    assert_eq!(fs::read_to_string(directory.join("manual.bak")).unwrap(),"manual");
}

/// Python loopback fixtures invoke the production editor before opening real SSH channels.
#[test]
#[ignore]
fn native_jump_sync_fixture() {
    let plan:serde_json::Value=serde_json::from_slice(&fs::read(std::env::var_os("SUTERM_JUMP_SYNC_PLAN").expect("fixture plan")).unwrap()).unwrap();
    let home=PathBuf::from(plan["home"].as_str().unwrap());let root=PathBuf::from(plan["config"].as_str().unwrap());
    let backups=PathBuf::from(plan["output"].as_str().unwrap()).parent().unwrap().join("app-data/ssh-config-backups");
    for value in plan["changes"].as_array().unwrap() {
        let mut value=value.clone();
        value["expectedRevision"]=read_candidate(&home,&user_and_system().0,None,None,Some(&root),&[]).revision.into();
        let edit:Mutation=serde_json::from_value(value).unwrap();
        change_file(&home,&user_and_system().0,None,&edit,None,Some(&root),Some(&backups)).unwrap();
    }
    let result=read_candidate(&home,&user_and_system().0,None,None,Some(&root),&[]);
    fs::write(plan["output"].as_str().unwrap(),serde_json::to_vec(&result).unwrap()).unwrap();
}

#[test]
fn include_globs_do_not_pick_up_generated_backups_or_temporary_files() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir_all(home.join(".ssh/hosts")).unwrap();
    let root=home.join(".ssh/config");let child=home.join(".ssh/hosts/team");
    fs::write(&root,"Include hosts/*\nHost *\n ServerAliveInterval 42\n").unwrap();
    fs::write(&child,"# team\nHost dev\n HostName old.test\n User login\n Port 2202\n").unwrap();
    let mut edit=request(home,"dev");edit.original_alias=Some("dev".into());edit.address="new.test".into();
    let result=mutate(home,&user_and_system().0,None,&edit).unwrap();assert!(result.writable);assert_eq!(result.hosts.len(),1);assert_eq!(result.source_digests.len(),2);
    assert_eq!(fs::read_to_string(root).unwrap(),"Include hosts/*\nHost *\n ServerAliveInterval 42\n");
    assert_eq!(fs::read_dir(home.join(".ssh/hosts")).unwrap().count(),1);
    assert_eq!(fs::read_dir(home.join("app-data/ssh-config-backups")).unwrap().count(),1);
}

#[test]
fn explicit_identity_does_not_lock_out_other_authentication_methods() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();let mut edit=request(home,"dev");edit.identity=Some("C:/SSH keys/local key".into());
    let result=mutate(home,&user_and_system().0,None,&edit).unwrap();assert_eq!(current(&result,"dev").identity_files[0].path,"C:/SSH keys/local key");
    let text=fs::read_to_string(home.join(".ssh/config")).unwrap();
    for keyword in ["IdentityAgent","PreferredAuthentications","PasswordAuthentication","KbdInteractiveAuthentication","SuTerm"] {assert!(!text.contains(keyword),"{text}");}
}

#[test]
fn direct_removes_local_routes_and_only_masks_real_inherited_routes() {
    for inherited in ["", "Host *\n ProxyJump jump\n", "Host *\n ProxyCommand proxy %h %p\n", "Include defaults.conf\n"] {
        let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();let path=home.join(".ssh/config");
        fs::write(home.join(".ssh/defaults.conf"),"Host *\n ProxyJump jump\n").unwrap();
        let original=format!("Host dev\n HostName example.test\n User login\n Port 2202\n ProxyCommand old %h %p\n ProxyJump old\n{inherited}");fs::write(&path,&original).unwrap();
        let mut edit=request(home,"dev");edit.original_alias=Some("dev".into());edit.route=Some(route::ConnectionRoute::Direct);
        let result=mutate(home,&user_and_system().0,None,&edit).unwrap();assert_eq!(current(&result,"dev").route,route::ConnectionRoute::Direct);
        let text=fs::read_to_string(&path).unwrap();assert_eq!(text.contains("ProxyCommand none"),!inherited.is_empty());assert!(!text.contains("SuTerm"));assert!(!text.contains("old"));
        edit.expected_revision=result.revision;let mut preview=None;change(home,&user_and_system().0,None,&edit,Some(&mut preview)).unwrap();
        let diff=preview.unwrap().diff;assert!(diff.is_empty(),"Second save with {inherited:?}: {diff}");
    }
    let dir=tempfile::tempdir().unwrap();let home=dir.path();let mut edit=request(home,"new-direct");edit.route=Some(route::ConnectionRoute::Direct);
    mutate(home,&user_and_system().0,None,&edit).unwrap();assert!(!fs::read_to_string(home.join(".ssh/config")).unwrap().contains("ProxyCommand"));
}

#[test]
fn line_diff_keeps_unchanged_middle_lines_as_context_and_separates_distant_hunks() {
    let before="Host old\n HostName target\n Port 22\n User root\n ProxyCommand old\n";
    let after="Host new\n HostName target\n Port 22\n User root\n ProxyJump jump\n";
    let diff=line_diff(before,after);
    assert!(diff.contains("-Host old"));assert!(diff.contains("+Host new"));assert!(diff.contains("- ProxyCommand old"));assert!(diff.contains("+ ProxyJump jump"));
    for line in [" HostName target"," Port 22"," User root"] {assert!(!diff.contains(&format!("-{line}")));assert!(!diff.contains(&format!("+{line}")));assert!(diff.contains(&format!(" {line}")));}
    let text=(0..30).map(|i|format!("line{i}\n")).collect::<String>();let changed=text.replace("line1\n","changed1\n").replace("line28\n","changed28\n");
    assert_eq!(line_diff(&text,&changed).lines().filter(|line|line.starts_with("@@")).count(),2);
    assert!(line_diff(&text,&text).is_empty());assert!(line_diff("","new\n").contains("@@ -0,0 +1,1 @@"));
}

#[test]
fn wildcard_jump_references_include_every_known_effective_consumer() {
    let dir=tempfile::tempdir().unwrap();let home=dir.path();fs::create_dir(home.join(".ssh")).unwrap();
    fs::write(home.join(".ssh/config"),"Host jump\n ProxyCommand none\nHost a\nHost c\nHost *\n ProxyJump jump\n").unwrap();
    let result=read_config(home,&user_and_system().0);assert_eq!(current(&result,"jump").referenced_by,["*","a","c"]);
}
