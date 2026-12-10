use super::local_powershell::{self, ConsoleCommand, Running};
use super::*;
use crate::tool_jobs::process::{windows_arguments, JobImage, NativeArguments, PinnedExecutable};
use std::ffi::OsString;
use std::os::windows::ffi::OsStrExt;
use std::time::Instant;

const CMD_COMMAND: &str = "/D /V:ON /S /C !SUTERM_LOCAL_SSH_COMMAND!";
const POWERSHELL_COMMAND: &str = concat!(
    "$start=[Diagnostics.ProcessStartInfo]::new($env:SUTERM_LOCAL_SSH_EXE,$env:SUTERM_LOCAL_SSH_ARGS); ",
    "$start.UseShellExecute=$false; $child=[Diagnostics.Process]::Start($start); ",
    "$child.WaitForExit(); exit $child.ExitCode",
);
const BASH_COMMAND: &str = r#"export MSYS2_ARG_CONV_EXCL='*'; "$@"; exit $?"#;

#[derive(Clone)]
pub(super) struct ShellExecutable {
    pub(super) path: PathBuf,
    pub(super) packaged: bool,
}

impl ShellExecutable {
    fn unpackaged(path: PathBuf) -> Self {
        Self { path, packaged: false }
    }

    fn is_valid(&self) -> bool {
        self.path
            .metadata()
            .ok()
            .is_some_and(|metadata| metadata.is_file() && metadata.len() > 0)
    }
}

fn powershell7_executable() -> Option<ShellExecutable> {
    local_powershell::powershell7_binary().map(ShellExecutable::unpackaged).or_else(|| {
        local_powershell::store_powershell7_binary().map(|path| ShellExecutable { path, packaged: true })
    })
}

impl LocalSshShell {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::PowerShell => "本机 PowerShell",
            Self::WindowsPowerShell => "Windows PowerShell",
            Self::PowerShell7 => "PowerShell 7",
            Self::Cmd => "本机 CMD",
            Self::GitBash => "本机 Git Bash",
        }
    }

    pub(super) fn executable(self) -> Result<ShellExecutable, String> {
        static CACHE: std::sync::OnceLock<Mutex<HashMap<LocalSshShell, ShellExecutable>>> = std::sync::OnceLock::new();
        let cache = CACHE.get_or_init(Default::default);
        if let Ok(mut guard) = cache.lock() {
            if let Some(cached) = guard.get(&self) {
                if cached.is_valid() {
                    return Ok(cached.clone());
                }
                guard.remove(&self);
            }
        }
        let resolved = self.discover_executable()?;
        if let Ok(mut guard) = cache.lock() {
            guard.insert(self, resolved.clone());
        }
        Ok(resolved)
    }

    fn discover_executable(self) -> Result<ShellExecutable, String> {
        match self {
            Self::PowerShell => Self::PowerShell7
                .executable()
                .or_else(|_| Self::WindowsPowerShell.executable()),
            Self::WindowsPowerShell => local_powershell::windows_powershell_binary().map(ShellExecutable::unpackaged)
                .ok_or_else(|| "找不到本机 Windows PowerShell。".into()),
            Self::PowerShell7 => powershell7_executable()
                .ok_or_else(|| "找不到 PowerShell 7。请安装 Microsoft Store、MSI 或 ZIP 版。".into()),
            Self::Cmd => std::env::var_os("SystemRoot")
                .map(|root| PathBuf::from(root).join("System32").join("cmd.exe"))
                .filter(|path| path.is_absolute() && path.is_file())
                .map(ShellExecutable::unpackaged)
                .ok_or_else(|| "找不到 Windows CMD。".into()),
            Self::GitBash => git_bash_binary().map(ShellExecutable::unpackaged)
                .ok_or_else(|| "找不到 Git Bash，请安装 Git for Windows。".into()),
        }
    }
}

fn git_bash_binary() -> Option<PathBuf> {
    let installed = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(|directory| PathBuf::from(directory).join("Git"));
    let per_user = std::env::var_os("LOCALAPPDATA")
        .map(|directory| PathBuf::from(directory).join("Programs").join("Git"));
    let search = std::env::var_os("PATH").unwrap_or_default();
    let custom = std::env::split_paths(&search)
        .filter(|directory| directory.is_absolute() && directory.join("git.exe").is_file())
        .filter_map(|directory| directory.parent().map(Path::to_owned));
    installed.chain(per_user).chain(custom)
        .filter(|directory| directory.is_absolute() && directory.join("cmd").join("git.exe").is_file())
        .map(|directory| directory.join("bin").join("bash.exe"))
        .find(|binary| binary.is_file())
}

struct ShellLaunch {
    arguments: Vec<OsString>,
    environment: Vec<(OsString, OsString)>,
}

fn shell_launch(
    shell: LocalSshShell,
    ssh: &Path,
    mut ssh_arguments: Vec<OsString>,
    report: &trusted_status::Pipe,
) -> Result<ShellLaunch, String> {
    let mut environment: Vec<_> = std::env::vars_os().filter(|(name, _)| {
        let name = name.to_string_lossy().to_ascii_uppercase();
        !name.starts_with("SUTERM_") && !matches!(name.as_str(),
            "TERM" | "SSH_ASKPASS" | "SSH_ASKPASS_REQUIRE" | "BASH_ENV" | "ENV" | "BASHOPTS" |
            "SHELLOPTS" | "MSYS2_ARG_CONV_EXCL" | "MSYS2_ENV_CONV_EXCL")
    }).collect();
    environment.extend(report.environment().map(|(key, value)| (key.into(), value.into())));
    environment.push(("TERM".into(), "xterm-256color".into()));
    let arguments = match shell {
        LocalSshShell::PowerShell | LocalSshShell::WindowsPowerShell | LocalSshShell::PowerShell7 => {
            environment.push(("SUTERM_LOCAL_SSH_EXE".into(), ssh.as_os_str().to_owned()));
            environment.push(("SUTERM_LOCAL_SSH_ARGS".into(), windows_arguments(&ssh_arguments)));
            ["-NoLogo", "-NoProfile", "-Command", POWERSHELL_COMMAND].map(OsString::from).to_vec()
        }
        LocalSshShell::Cmd => {
            ssh_arguments.insert(0, ssh.as_os_str().to_owned());
            let command = windows_arguments(&ssh_arguments);
            // Delayed expansion happens after CMD parses operators, percents and carets.
            // The expanded value is only the Windows executable and its encoded argv.
            if command.encode_wide().count() > 8_191 {
                return Err("SSH 参数超出 Windows CMD 的 8191 字符限制。".into());
            }
            environment.push(("SUTERM_LOCAL_SSH_COMMAND".into(), command));
            Vec::new()
        }
        LocalSshShell::GitBash => {
            // OpenSSH uses a Win32 pipe path and Win32 argv, even under MSYS Bash.
            environment.push(("MSYS2_ENV_CONV_EXCL".into(), "SUTERM_REPORT_PIPE".into()));
            let mut arguments = ["--noprofile", "--norc", "-c", BASH_COMMAND, "suterm"]
                .map(OsString::from).to_vec();
            arguments.push(ssh.as_os_str().to_owned());
            arguments.extend(ssh_arguments);
            arguments
        }
    };
    environment.sort_by_cached_key(|(name, _)| name.to_string_lossy().to_ascii_uppercase());
    Ok(ShellLaunch { arguments, environment })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Instant;

    #[test]
    #[ignore = "Requires isolated SSH fixture and SUTERM_SSH_CONFIG"]
    fn local_shells_forward_ssh_prompts_and_prove_readiness() {
        let port: u16 = std::env::var("SUTERM_LOCAL_SSH_FIXTURE_PORT").unwrap().parse().unwrap();
        let auth = std::env::var("SUTERM_LOCAL_SSH_FIXTURE_AUTH").unwrap_or_else(|_| "password".into());
        let expect_prompts = auth == "password";
        let fast_success = auth == "fast-success";
        let cancel_jump = auth == "cancel-jump";
        let delayed = std::env::var_os("SUTERM_LOCAL_SSH_FIXTURE_WATCH_DELAY_MS").is_some();
        let expected_error = match auth.as_str() {
            "rejected-key" => Some("Permission denied"),
            "invalid-proxy-config" => Some("percent_expand: failed"),
            _ => None,
        };
        assert!(selected_config_file().unwrap().is_some());
        for (shell, alias) in [
            (LocalSshShell::PowerShell, "fixture-powershell"),
            (LocalSshShell::WindowsPowerShell, "fixture-windows-powershell"),
            (LocalSshShell::PowerShell7, "fixture-powershell7"),
            (LocalSshShell::Cmd, "fixture-cmd"),
            (LocalSshShell::GitBash, "fixture-git-bash"),
        ] {
            if matches!(shell, LocalSshShell::PowerShell7 | LocalSshShell::GitBash) && shell.executable().is_err() {
                eprintln!("{} unavailable", shell.label());
                continue;
            }
            let expected_version = match shell {
                LocalSshShell::WindowsPowerShell => Some("5.1."),
                LocalSshShell::PowerShell7 => Some("7."),
                _ => None,
            };
            if let Some(prefix) = expected_version {
                let binary = shell.executable().unwrap().path;
                let version = local_powershell::engine_version(&binary, &AtomicBool::new(false)).unwrap();
                assert!(version.starts_with(prefix), "{alias} selected {version}");
                eprintln!("{alias} selected {} {version}", binary.display());
            }
            let host = SshHost {
                id: None, connection_generation: None, address: "127.0.0.1".into(), port,
                use_config_port: None, use_config_user: None, ssh_route: None, use_local_proxy: false, batch_probe: false, user: "fixture-user".into(),
                auth: None, key_path: None, ssh_alias: Some(alias.into()),
            };
            let revision = checked_config_revision(&host, None).unwrap();
            let sessions = SshSessions::default();
            let (sender, receiver) = mpsc::channel();
            let events = Channel::new(move |body| {
                let _ = sender.send(body.deserialize::<serde_json::Value>().unwrap());
                Ok(())
            });
            start(sessions.reserve(alias, 0).unwrap(), terminal_size(80, 24).unwrap(),
                events, shell, host, None, Some(&revision)).unwrap();
            let event = receiver.recv_timeout(Duration::from_secs(8)).unwrap();
            assert_eq!(event["status"], "running", "{alias}: {event}");
            assert_eq!(event["phase"], "local-command");
            assert_eq!(event["windowsPty"]["backend"], "conpty");

            let session = sessions.get(alias).unwrap();
            let deadline = Instant::now() + Duration::from_secs(20);
            let mut sent_host_key = false;
            let mut sent_password = false;
            let mut connected = false;
            let mut checked_roundtrip = false;
            let mut saw_error = false;
            let mut output = Vec::new();
            loop {
                let event = receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap_or_else(|error| panic!("{alias}: {error}: {}", String::from_utf8_lossy(&output)));
                match event["type"].as_str() {
                    Some("status") if event["status"] == "connected" => {
                        assert!(expected_error.is_none(), "{alias} connected unexpectedly: {event}");
                        assert_eq!((sent_host_key, sent_password), (expect_prompts, expect_prompts), "{alias}: {event}");
                        assert_eq!(event["phase"], "session-ready");
                        connected = true;
                        if !fast_success {
                            session.master.lock().unwrap().as_ref().unwrap().resize(105, 32).unwrap();
                            session.write_input(b"fixture-roundtrip\r").unwrap();
                        }
                    }
                    Some("status") if event["status"] == "disconnected" => break,
                    Some("status") if event["status"] == "error" && expected_error.is_some() => {
                        assert!(event["message"].as_str().unwrap().contains(expected_error.unwrap()), "{alias}: {event}");
                        saw_error = true;
                        break;
                    }
                    Some("status") => assert_eq!(event["status"], "running", "{alias}: {event}: {}", String::from_utf8_lossy(&output)),
                    Some("data") => {
                        assert_eq!(event["origin"], "remote");
                        let data = crate::ssh::decode_test_event_data(&event);
                        if data.windows(4).any(|bytes| bytes == b"\x1b[6n") {
                            session.write_input(b"\x1b[1;1R").unwrap();
                        }
                        output.extend(data);
                        session.output.lock().unwrap().acknowledge(event["sequence"].as_u64().unwrap()).unwrap();
                        session.output_ready.notify_all();
                        let text = String::from_utf8_lossy(&output);
                        if !sent_host_key && text.contains("Are you sure you want to continue connecting") {
                            sent_host_key = true;
                            session.write_input(b"yes\r").unwrap();
                        }
                        if !sent_password && text.contains("password:") {
                            sent_password = true;
                            session.write_input(b"fixture-password\r").unwrap();
                        }
                        if !checked_roundtrip && text.contains("FIXTURE_ROUNDTRIP_OK") {
                            checked_roundtrip = true;
                            if cancel_jump {
                                assert!(connected);
                                sessions.cancel(alias).unwrap().stop();
                            }
                        }
                    }
                    _ => panic!("{alias}: {event}"),
                }
            }
            assert_eq!(saw_error, expected_error.is_some());
            if fast_success {
                assert!(String::from_utf8_lossy(&output).contains("FIXTURE_FAST_SUCCESS"), "{alias}: {}", String::from_utf8_lossy(&output));
                assert!(!delayed || !connected, "{alias} published readiness after the SSH process had exited");
            } else {
                assert_eq!((connected, checked_roundtrip), (expected_error.is_none(), expected_error.is_none()), "{alias}: {}", String::from_utf8_lossy(&output));
            }
            assert!(sessions.get(alias).is_err());
            eprintln!("{} verified SSH fixture case {auth}", shell.label());
        }
    }
}

pub(super) fn start(
    launch: LaunchReservation,
    size: PtySize,
    events: Channel<SshEvent>,
    shell: LocalSshShell,
    host: SshHost,
    common_key_path: Option<&str>,
    config_revision: Option<&str>,
) -> Result<(), String> {
    let executable = shell.executable()?;
    let directory = home_directory().filter(|path| path.is_absolute() && path.is_dir())
        .ok_or("找不到本机用户目录。")?;
    let identity = identity_path(&host, common_key_path)?;
    let ssh_arguments = connection_arguments_with_config(&host, identity.as_deref())?;
    let local_proxy = crate::ssh_local_proxy::ProxyCommand::prepare(host.uses_local_proxy())?;
    launch.check_current()?;
    let files = tempfile::Builder::new().prefix("suterm-local-ssh-").tempdir()
        .map_err(|error| format!("无法创建 SSH 临时诊断目录：{error}"))?;
    let ssh = engine::prepare(files.path())?;
    let pinned_ssh = PinnedExecutable::open(&ssh).map_err(|error| format!("无法锁定内置 OpenSSH：{error}"))?;
    let log = files.path().join("connection.log");
    let mut arguments = ["-tt", "-v", "-E"].map(OsString::from).to_vec();
    arguments.push(log.as_os_str().to_owned());
    // Own the lifetime of this connection independently of external masters and the shell.
    arguments.extend(["-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ControlPersist=no",
        "-o", "ForkAfterAuthentication=no"].map(OsString::from));
    if let Some(proxy) = &local_proxy {
        arguments.extend(proxy.arguments());
    }
    arguments.extend(ssh_arguments);
    let report = trusted_status::Pipe::new()?;
    let shell_launch = shell_launch(shell, &ssh, arguments, &report)?;
    let command = ConsoleCommand {
        binary: &executable.path,
        arguments: match shell {
            LocalSshShell::Cmd => NativeArguments::Literal(CMD_COMMAND),
            _ => NativeArguments::Quoted(&shell_launch.arguments),
        },
        directory: &directory,
        environment: Some(&shell_launch.environment),
        label: shell.label(),
        origin: "remote",
        keep_packaged_process_tree_in_job: executable.packaged,
    };
    let started = SshEvent::Status {
        status: "running".into(), phase: Some("local-command".into()),
        message: format!("{}已启动，请在终端完成 SSH 认证", shell.label()), windows_pty: windows_pty(),
    };
    let running = local_powershell::start_console(launch, size, &events, command, started, || {
        if identity.is_none() {
            checked_config_revision(&host, config_revision)?;
        }
        Ok(())
    })?;
    thread::Builder::new().name("suterm-local-ssh-session".into())
        .spawn(move || {
            let _local_proxy = local_proxy;
            watch(running, report, pinned_ssh, &log, files, events);
        })
        .map_err(|error| format!("无法启动 SSH 会话监控：{error}"))?;
    Ok(())
}

fn watch(
    running: Running,
    mut report: trusted_status::Pipe,
    ssh: PinnedExecutable,
    log: &Path,
    _files: tempfile::TempDir,
    events: Channel<SshEvent>,
) {
    use trusted_status::PollError;
    #[cfg(test)]
    if let Some(delay) = std::env::var("SUTERM_LOCAL_SSH_FIXTURE_WATCH_DELAY_MS").ok().and_then(|value| value.parse().ok()) {
        thread::sleep(Duration::from_millis(delay));
    }
    let mut report_peer_exited = false;
    let mut peer_retry_started = None;
    let exit = loop {
        if running.session.cancelled.load(Ordering::Acquire) {
            break Ok(0);
        }
        match running.process.try_wait() {
            Ok(Some(code)) => break Ok(code),
            Ok(None) => {},
            Err(error) => break Err(format!("本机 Shell 状态读取失败：{error}")),
        }
        // The shell owns the actual SSH process. Only its job-owned OpenSSH image
        // may supply the capability-bound readiness report.
        let records = if report_peer_exited {
            Ok(Vec::new())
        } else {
            report.poll_verified(|pid| {
                match running.process.job_image(pid, &ssh) {
                    Ok(JobImage::Matches { exited: false }) => Ok(true),
                    Ok(JobImage::Mismatch) => Err(PollError::Report("SSH 私有报告进程的 Windows Job 或 SSH 文件身份不匹配。".into())),
                    Ok(JobImage::Matches { exited: true } | JobImage::Exited) => {
                        report_peer_exited = true;
                        Ok(false)
                    }
                    Err(error) => Err(PollError::ProcessImage(error)),
                }
            })
        };
        match records {
            Ok(records) => {
                peer_retry_started = None;
                for record in records {
                    let sent = match record.kind.as_str() {
                        "auth" => trusted_progress(&events, "running", "local-command", "SSH 认证成功，正在等待远端会话"),
                        "ready" => {
                            trusted_progress(&events, "connected", "session-ready", "SSH 认证成功，远端会话已就绪")
                        }
                        _ => true,
                    };
                    if !sent {
                        running.session.stop();
                        break;
                    }
                }
            }
            // A peer can exit before its image is queried. Never consume its
            // unverified report. The shell's exit code and SSH log are still available.
            Err(_) if report_peer_exited => {},
            Err(PollError::Report(error)) => break Err(error),
            Err(error) => {
                // The endpoint can close during the PID query and the process
                // can disappear between querying its PID and opening its image.
                // Give the shell a short window to return the actual SSH exit.
                let (context, error, transient) = match error {
                    PollError::ClientPid(error) => {
                        let transient = matches!(error.raw_os_error(), Some(109 | 232 | 233 | 536));
                        ("无法读取 SSH 私有报告进程标识", error, transient)
                    }
                    PollError::ProcessImage(error) => {
                        let transient = matches!(error.raw_os_error(), Some(5 | 31 | 87));
                        ("无法验证 SSH 私有报告进程", error, transient)
                    }
                    PollError::Report(error) => break Err(error),
                };
                if !transient || peer_retry_started.get_or_insert_with(Instant::now).elapsed() >= Duration::from_millis(500) {
                    break Err(format!("{context}：{error}"));
                }
            }
        }
        thread::sleep(Duration::from_millis(25));
    };
    let cancelled = running.session.cancelled.load(Ordering::Acquire);
    drop(running);
    drop(ssh);
    let (state, message) = match exit {
        _ if cancelled => ("disconnected", "SSH 会话已断开".into()),
        Err(error) => ("error", error),
        Ok(0) => ("disconnected", "SSH 进程已结束".into()),
        Ok(code) => {
            let mut diagnostics = Diagnostics::new();
            diagnostics.read(log);
            let details = diagnostics.errors.join("\r\n");
            let message = if details.is_empty() {
                format!("SSH 连接结束，退出码 {code}")
            } else {
                format!("SSH 连接结束，退出码 {code}\r\n{details}")
            };
            ("error", message)
        }
    };
    status(&events, state, message);
}
