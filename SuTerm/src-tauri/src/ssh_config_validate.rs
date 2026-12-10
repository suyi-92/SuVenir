//! Validate with bundled OpenSSH and, when available, compare the system client.
use super::*;
use std::collections::{BTreeMap, HashMap};
use std::ffi::OsString;
use std::time::{Duration, Instant};

// Windows files inherit the user directory's default ACL. Unix remains private.
#[cfg(windows)]
pub(super) fn protect(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub(super) fn protect(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(
        path,
        fs::Permissions::from_mode(if path.is_dir() { 0o700 } else { 0o600 }),
    )
    .map_err(|e| e.to_string())
}

pub(in crate::ssh) fn run(
    binary: &Path,
    arguments: &[OsString],
    timeout: Duration,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let mut environment: Vec<_> = std::env::vars_os()
            .filter(|(k, _)| {
                let k = k.to_string_lossy().to_ascii_uppercase();
                !k.starts_with("SUTERM_") && !k.starts_with("SSH_ASKPASS")
            })
            .collect();
        environment.sort_by_key(|(k, _)| k.to_string_lossy().to_ascii_uppercase());
        let (process, stdout, stderr) =
            crate::tool_jobs::process::NativeProcess::spawn(binary, arguments, &environment)
                .map_err(|e| format!("无法启动 OpenSSH：{e}"))?;
        let budget = Arc::new(AtomicUsize::new(0));
        let drain = |mut file: File, budget: Arc<AtomicUsize>| {
            std::thread::spawn(move || {
                let mut bytes = Vec::new();
                let mut buffer = [0; 4096];
                while let Ok(n) = file.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    budget.fetch_add(n, Ordering::Release);
                    let keep = n.min((512 * 1024usize).saturating_sub(bytes.len()));
                    bytes.extend_from_slice(&buffer[..keep]);
                }
                bytes
            })
        };
        let output = drain(stdout, budget.clone());
        let errors = drain(stderr, budget.clone());
        let started = Instant::now();
        let result = loop {
            if started.elapsed() > timeout {
                break Err("OpenSSH 校验超时，已结束所属进程。".to_owned());
            }
            if budget.load(Ordering::Acquire) > 512 * 1024 {
                break Err("OpenSSH 输出超过 512 KiB 上限。".to_owned());
            }
            match process.try_wait() {
                Ok(Some(code)) => break Ok(code),
                Ok(None) => std::thread::sleep(Duration::from_millis(15)),
                Err(e) => break Err(e.to_string()),
            }
        };
        process.terminate();
        let _ = process.wait_tree();
        let bytes = output.join().map_err(|_| "OpenSSH 输出读取失败")?;
        let errors = errors.join().map_err(|_| "OpenSSH 错误读取失败")?;
        let code = result?;
        if budget.load(Ordering::Acquire) > 512 * 1024 {
            return Err("OpenSSH 输出超过 512 KiB 上限。".into());
        }
        if code != 0 {
            return Err(format!(
                "OpenSSH 退出码 {code}：{}",
                String::from_utf8_lossy(&errors).trim()
            ));
        }
        String::from_utf8(bytes).map_err(|_| "OpenSSH 输出不是 UTF-8".into())
    }
    #[cfg(not(windows))]
    {
        let _ = timeout;
        let output = std::process::Command::new(binary)
            .args(arguments)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        String::from_utf8(output.stdout).map_err(|e| e.to_string())
    }
}

pub(in crate::ssh) fn values(text: &str) -> BTreeMap<String, Vec<String>> {
    let mut result = BTreeMap::new();
    for line in text.lines() {
        if let Some((key, value)) = line.split_once(' ') {
            result
                .entry(key.to_ascii_lowercase())
                .or_insert_with(Vec::new)
                .push(value.trim().into());
        }
    }
    result
}

fn check(text: &str, host: &ConfigHost) -> Result<(), String> {
    let fields = values(text);
    let value = |key: &str| fields.get(key).and_then(|v| v.first()).map(String::as_str);
    if value("hostname") != Some(host.address.as_str())
        || value("port") != Some(host.port.to_string().as_str())
        || value("user") != Some(host.user.as_str())
    {
        return Err(format!(
            "Host {} 的有效地址、账户或端口与候选不一致。",
            host.alias
        ));
    }
    let enabled = |key| value(key).filter(|s| !s.eq_ignore_ascii_case("none"));
    let correct = match &host.route {
        route::ConnectionRoute::Direct => {
            enabled("proxycommand").is_none() && enabled("proxyjump").is_none()
        }
        route::ConnectionRoute::Jump { chain } => {
            enabled("proxycommand").is_none()
                && enabled("proxyjump") == Some(chain.join(",").as_str())
        }
        route::ConnectionRoute::Proxy { command } => {
            enabled("proxyjump").is_none() && enabled("proxycommand") == Some(command.trim())
        }
    };
    if !correct {
        return Err(format!(
            "Host {} 的有效 ProxyJump/ProxyCommand 与候选不一致。",
            host.alias
        ));
    }
    Ok(())
}

pub(super) fn candidate(
    home: &Path,
    system: Option<&Path>,
    before: &ConfigDiscovery,
    changed: &Path,
    candidate: &str,
    proposed: &ConfigDiscovery,
    alias: &str,
    validation_directory: &Path,
) -> Result<(), String> {
    let root = PathBuf::from(before.path.as_ref().ok_or("缺少 SSH 配置路径")?);
    fs::create_dir_all(validation_directory).map_err(|e| e.to_string())?;
    protect(validation_directory)?;
    let staging = tempfile::Builder::new()
        .prefix(".suterm-validation-")
        .tempdir_in(validation_directory)
        .map_err(|e| e.to_string())?;
    protect(staging.path())?;
    let normalize = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_owned());
    let mut originals: Vec<PathBuf> = before.source_digests.keys().map(PathBuf::from).collect();
    if !originals.iter().any(|p| normalize(p) == normalize(&root)) {
        originals.push(root.clone());
    }
    let map: HashMap<PathBuf, PathBuf> = originals
        .iter()
        .enumerate()
        .map(|(i, p)| (normalize(p), staging.path().join(format!("{i}.config"))))
        .collect();
    for path in &originals {
        let normalized = normalize(path);
        let text = if normalized == normalize(changed) {
            candidate.to_owned()
        } else {
            fs::read_to_string(path)
                .map_err(|e| format!("无法读取校验来源 {}：{e}", path.display()))?
        };
        let is_system = edit::system_source(&normalized, system);
        let base = if is_system {
            system.and_then(Path::parent).unwrap().to_owned()
        } else {
            home.join(".ssh")
        };
        let mut staged = String::new();
        for line in text.split_inclusive('\n') {
            let directive = split_keyword(line.trim_start_matches('\u{feff}').trim()).ok();
            if let Some((key, args)) = directive.filter(|(key, _)| key == "include") {
                let _ = key;
                let mut children = Vec::new();
                for pattern in split_arguments(args).map_err(|_| "Include 参数无法校验")? {
                    let program = std::env::var_os("ProgramData").map(PathBuf::from);
                    for child in include_paths(&pattern, home, &base, program.as_deref())? {
                        children.push(
                            map.get(&normalize(&child))
                                .ok_or("Include 集合在校验时变化，请重新载入。")?
                                .clone(),
                        );
                    }
                }
                if children.is_empty() {
                    staged.push_str("# No matching Include files\n");
                }
                for child in children {
                    staged.push_str(&format!(
                        "Include \"{}\"\n",
                        child.to_string_lossy().replace('\\', "/")
                    ));
                }
            } else {
                staged.push_str(line);
            }
        }
        fs::write(&map[&normalized], staged).map_err(|e| e.to_string())?;
    }
    // -F suppresses the system file. Explicit staging restores the same user-then-system order,
    // and all Include paths above are made absolute in their original user/system context.
    let mut wrapper = format!(
        "Include \"{}\"\nMatch all\n",
        map[&normalize(&root)].to_string_lossy().replace('\\', "/")
    );
    if let Some(system) = system.filter(|p| p.is_file()) {
        wrapper.push_str(&format!(
            "Include \"{}\"\n",
            map.get(&normalize(system))
                .ok_or("系统配置不在校验快照中")?
                .to_string_lossy()
                .replace('\\', "/")
        ));
    }
    let staged_root = staging.path().join("root.config");
    fs::write(&staged_root, wrapper).map_err(|e| e.to_string())?;
    let clients = validation_clients(staging.path(), super::super::ssh_binary())?;
    let host = proposed.hosts.iter().find(|h| h.alias == alias);
    let mut first: Option<BTreeMap<String, Vec<String>>> = None;
    for client in &clients {
        let args = vec![
            "-F".into(),
            staged_root.clone().into_os_string(),
            "-G".into(),
            alias.into(),
        ];
        let result = run(client, &args, Duration::from_secs(15))
            .map_err(|e| format!("{} 校验失败：{e}", client.display()))?;
        if let Some(host) = host {
            check(&result, host)?;
        }
        let fields = values(&result);
        let selected = core_values(fields);
        if let Some(previous) = first.as_ref() {
            if previous != &selected {
                let changed: Vec<_> = previous
                    .keys()
                    .chain(selected.keys())
                    .filter(|k| previous.get(*k) != selected.get(*k))
                    .collect();
                return Err(format!(
                    "Host {alias} 在系统与内置 OpenSSH 中配置不同（{changed:?}），未写入。"
                ));
            }
        }
        first = Some(selected);
    }
    Ok(())
}

fn validation_clients(staging: &Path, system: Option<PathBuf>) -> Result<Vec<PathBuf>, String> {
    #[cfg(windows)]
    {
        let mut clients = vec![super::super::engine::prepare(staging)?];
        clients.extend(system);
        Ok(clients)
    }
    #[cfg(not(windows))]
    {
        let _ = staging;
        Ok(vec![system.ok_or("找不到 OpenSSH，未写入配置。")?])
    }
}

fn core_values(fields: BTreeMap<String, Vec<String>>) -> BTreeMap<String, Vec<String>> {
    fields
        .into_iter()
        .filter(|(key, values)| {
            ["hostname", "port", "user", "proxyjump", "proxycommand"].contains(&key.as_str())
                && !values.iter().all(|v| v.eq_ignore_ascii_case("none"))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_core_effective_fields_are_compared() {
        let first=values("hostname target\nport 22\nuser root\nidentityagent none\nuserknownhostsfile a\nproxycommand none\n");
        let second=values("hostname target\nport 22\nuser root\nidentityagent SSH_AUTH_SOCK\nuserknownhostsfile b\n");
        assert_eq!(core_values(first), core_values(second));
        assert_ne!(
            core_values(values("proxyjump jump-a\n")),
            core_values(values("proxyjump jump-b\n"))
        );
    }

    #[test]
    fn validation_uses_app_data_and_leaves_the_ssh_directory_clean() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("user");
        fs::create_dir_all(home.join(".ssh")).unwrap();
        let config = home.join(".ssh/config");
        let text = "Host target\n  HostName target.test\n  Port 2222\n  User deploy\n";
        fs::write(&config, text).unwrap();
        let before = read_config(&home, "deploy");
        let staging = dir.path().join("app-data/ssh-config-validation");
        candidate(&home, None, &before, &config, text, &before, "target", &staging).unwrap();
        let names: Vec<_> = fs::read_dir(home.join(".ssh")).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![OsString::from("config")]);
        assert_eq!(fs::read_to_string(config).unwrap(), text);
        assert!(staging.is_dir());
        assert!(fs::read_dir(staging).unwrap().next().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn missing_system_client_still_runs_bundled_validation() {
        let dir = tempfile::tempdir().unwrap();
        let clients = validation_clients(dir.path(), None).unwrap();
        assert_eq!(clients.len(), 1);
        assert!(clients[0].is_file());
        let config = dir.path().join("config");
        fs::write(&config, "Host test\n  HostName bundled.test\n").unwrap();
        let args = vec!["-F".into(), config.clone().into_os_string(), "-G".into(), "test".into()];
        let output = run(&clients[0], &args, Duration::from_secs(15)).unwrap();
        assert_eq!(values(&output)["hostname"], vec!["bundled.test".to_owned()]);
        fs::write(config, "InvalidSuTermDirective value\n").unwrap();
        assert!(run(&clients[0], &args, Duration::from_secs(15)).is_err());
    }

}
