use super::*;
use crate::tool_jobs::process::{local_console::PseudoConsole, NativeArguments, NativeProcess};
use std::ffi::{c_void, OsString};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::ptr::null_mut;
use std::sync::OnceLock;
use std::time::{Instant, SystemTime};
use windows_core::PCWSTR;

pub(super) fn windows_powershell_binary() -> Option<PathBuf> {
    std::env::var_os("SystemRoot").map(PathBuf::from)
        .map(|path| path.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"))
        .filter(|path| path.is_absolute() && path.is_file())
}

pub(super) fn powershell7_binary() -> Option<PathBuf> {
    let installed = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]
        .into_iter().filter_map(std::env::var_os)
        .flat_map(|path| [r"PowerShell\7\pwsh.exe", r"PowerShell\7-preview\pwsh.exe"].map(|binary| PathBuf::from(&path).join(binary)));
    let search = std::env::var_os("PATH").unwrap_or_default();
    let portable = std::env::split_paths(&search).map(|path| path.join("pwsh.exe"));
    installed.chain(portable)
        .find(|path| path.is_absolute() && is_native_powershell7(path))
}

fn is_native_powershell7(path: &Path) -> bool {
    if file_product_major(path) != Some(7) {
        return false;
    }
    // Resolve symlinks before checking for a package. Local SSH selects registered
    // Store installs separately and uses a process policy for them.
    path.canonicalize().is_ok_and(|real_path| !real_path.with_file_name("AppxManifest.xml").is_file())
}

const ERROR_INSUFFICIENT_BUFFER: i32 = 122;

#[link(name = "kernel32")]
extern "system" {
    fn GetPackagesByPackageFamily(
        family: *const u16, count: *mut u32, names: *mut *mut u16,
        length: *mut u32, buffer: *mut u16,
    ) -> i32;
    fn GetPackagePathByFullName(name: *const u16, length: *mut u32, path: *mut u16) -> i32;
}

pub(super) fn store_powershell7_binary() -> Option<PathBuf> {
    // Use the current user's registered Microsoft package even if its execution
    // alias is disabled. Windows supplies its real install path.
    let family: Vec<_> = "Microsoft.PowerShell_8wekyb3d8bbwe".encode_utf16().chain(Some(0)).collect();
    let (mut count, mut length) = (0, 0);
    if unsafe { GetPackagesByPackageFamily(family.as_ptr(), &mut count, null_mut(), &mut length, null_mut()) }
        != ERROR_INSUFFICIENT_BUFFER
    {
        return None;
    }
    let mut names = vec![null_mut(); count as usize];
    let mut buffer = vec![0u16; length as usize];
    if unsafe { GetPackagesByPackageFamily(family.as_ptr(), &mut count, names.as_mut_ptr(), &mut length, buffer.as_mut_ptr()) } != 0 {
        return None;
    }
    names.into_iter().take(count as usize)
        .filter(|name| !name.is_null())
        .filter_map(|name| {
            let full_name = unsafe { PCWSTR(name).to_string() }.ok()?;
            let mut fields = full_name.split('_');
            let mut version = fields.nth(1)?.split('.');
            let version: [u16; 4] = [
                version.next()?.parse().ok()?, version.next()?.parse().ok()?,
                version.next()?.parse().ok()?, version.next()?.parse().ok()?,
            ];
            // Resource and bundle registrations do not contain the engine.
            if fields.nth(1)? != "" { return None; }
            let binary = package_install_path(name)?.join("pwsh.exe");
            (binary.is_absolute() && file_product_major(&binary) == Some(7)).then_some((version, binary))
        })
        .max_by_key(|(version, _)| *version)
        .map(|(_, binary)| binary)
}

fn package_install_path(name: *const u16) -> Option<PathBuf> {
    let mut length = 0;
    if unsafe { GetPackagePathByFullName(name, &mut length, null_mut()) } != ERROR_INSUFFICIENT_BUFFER {
        return None;
    }
    let mut path = vec![0u16; length as usize];
    if unsafe { GetPackagePathByFullName(name, &mut length, path.as_mut_ptr()) } != 0 {
        return None;
    }
    let end = path.iter().position(|&unit| unit == 0)?;
    Some(PathBuf::from(OsString::from_wide(&path[..end])))
}

#[link(name = "version")]
extern "system" {
    fn GetFileVersionInfoSizeW(path: *const u16, handle: *mut u32) -> u32;
    fn GetFileVersionInfoW(path: *const u16, handle: u32, length: u32, data: *mut c_void) -> i32;
    fn VerQueryValueW(data: *const c_void, key: *const u16, value: *mut *mut c_void, length: *mut u32) -> i32;
}

fn file_product_version(path: &Path) -> Option<(u16, u16, u16, u16)> {
    // Store execution aliases are zero-byte stubs. A native PowerShell 7
    // selection must have a real executable that inherits this console and job.
    if !path.metadata().ok().is_some_and(|metadata| metadata.is_file() && metadata.len() > 0) {
        return None;
    }
    let path: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut ignored = 0;
    let length = unsafe { GetFileVersionInfoSizeW(path.as_ptr(), &mut ignored) };
    if !(20..=128 * 1024).contains(&length) {
        return None;
    }
    let mut data = vec![0u32; (length as usize).div_ceil(4)];
    if unsafe { GetFileVersionInfoW(path.as_ptr(), 0, length, data.as_mut_ptr().cast()) } == 0 {
        return None;
    }
    let mut value = null_mut();
    let mut size = 0;
    // VS_FIXEDFILEINFO: dwProductVersionMS is DWORD[4], dwProductVersionLS is DWORD[5].
    if unsafe { VerQueryValueW(data.as_ptr().cast(), [b'\\' as u16, 0].as_ptr(), &mut value, &mut size) } == 0 || size < 24 {
        return None;
    }
    let ms = unsafe { value.cast::<u32>().add(4).read_unaligned() };
    let ls = unsafe { value.cast::<u32>().add(5).read_unaligned() };
    Some(((ms >> 16) as u16, (ms & 0xffff) as u16, (ls >> 16) as u16, (ls & 0xffff) as u16))
}

fn file_product_major(path: &Path) -> Option<u32> {
    file_product_version(path).map(|(major, ..)| u32::from(major))
}

#[derive(PartialEq, Eq)]
struct EngineFile {
    path: PathBuf,
    modified: SystemTime,
    length: u64,
}

pub(super) fn engine_version(binary: &Path, stopped: &AtomicBool) -> Option<String> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (EngineFile, String)>>> = OnceLock::new();
    let metadata = binary.metadata().ok()?;
    let identity = EngineFile {
        path: binary.to_owned(),
        modified: metadata.modified().ok()?,
        length: metadata.len(),
    };
    let cache = CACHE.get_or_init(Default::default);
    if let Some((_, version)) = cache.lock().ok()?.get(binary).filter(|(file, _)| file == &identity) {
        return Some(version.clone());
    }
    // Windows PowerShell's exe reports the OS version, and its registry value
    // omits servicing updates. Ask the selected engine without running profiles.
    if stopped.load(Ordering::Acquire) { return None; }
    let args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        "[Console]::Write($PSVersionTable.PSVersion.ToString())"].map(OsString::from);
    let env: Vec<_> = std::env::vars_os().collect();
    let (probe, stdout, _stderr) = NativeProcess::spawn(binary, &args, &env).ok()?;
    let deadline = Instant::now() + Duration::from_secs(4);
    while !stopped.load(Ordering::Acquire) && Instant::now() < deadline {
        match probe.try_wait().ok()? {
            Some(0) => {
                drop(probe); // Also closes any descendant holding a pipe handle.
                let mut version = String::new();
                stdout.take(97).read_to_string(&mut version).ok()?;
                let version = version.trim();
                if version.len() > 96 || !version.starts_with(|ch: char| ch.is_ascii_digit())
                    || !version.bytes().all(|b| b.is_ascii_alphanumeric() || b".-+".contains(&b))
                {
                    return None;
                }
                cache.lock().ok()?.insert(binary.to_owned(), (identity, version.to_owned()));
                return Some(version.to_owned());
            }
            Some(_) => return None,
            None => thread::sleep(Duration::from_millis(25)),
        }
    }
    None // The job handle owns the probe tree, including on cancellation.
}

pub(super) fn detect_powershell_version(shell: LocalSshShell, binary: &Path) -> Option<String> {
    let stopped = AtomicBool::new(false);
    if let Some(version) = engine_version(binary, &stopped) {
        return Some(version);
    }
    let (major, minor, build, rev) = file_product_version(binary)?;
    match shell {
        LocalSshShell::PowerShell7 if major == 7 => Some(format!("{major}.{minor}.{build}")),
        LocalSshShell::WindowsPowerShell => {
            if major == 5 {
                Some(format!("{major}.{minor}.{build}.{rev}"))
            } else if build > 0 {
                Some(format!("5.1.{build}.{rev}"))
            } else {
                Some("5.1".into())
            }
        }
        _ => None,
    }
}

#[derive(Clone)]
struct JobKiller(Arc<NativeProcess>);

impl std::fmt::Debug for JobKiller {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("ConsoleJob").field(&self.0.pid).finish()
    }
}

impl ChildKiller for JobKiller {
    fn kill(&mut self) -> std::io::Result<()> { self.0.terminate(); Ok(()) }
    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> { Box::new(self.clone()) }
}

pub(super) struct Running {
    pub process: Arc<NativeProcess>,
    pub session: Arc<SshSession>,
    reader: Option<thread::JoinHandle<()>>,
    info_stopped: Arc<AtomicBool>,
    info: Option<thread::JoinHandle<()>>,
    launch: LaunchReservation,
}

impl Drop for Running {
    fn drop(&mut self) {
        self.info_stopped.store(true, Ordering::Release);
        self.session.drain_output();
        let _ = self.process.wait_tree();
        // ClosePseudoConsole flushes to the pipe. Keep draining on the reader
        // thread until the console closes, before releasing stdin or joining.
        if let Ok(mut console) = self.session.master.lock() { console.take(); }
        if let Ok(mut writer) = self.session.writer.lock() { writer.take(); }
        if let Some(reader) = self.reader.take() { let _ = reader.join(); }
        if let Some(info) = self.info.take() { let _ = info.join(); }
        self.launch.state.remove_active(&self.launch.id, &self.session);
    }
}

pub(super) fn start(
    launch: LaunchReservation, size: PtySize, shell: Option<LocalSshShell>, events: Channel<SshEvent>,
) -> Result<(), String> {
    let shell = shell.unwrap_or(LocalSshShell::PowerShell);
    let executable = shell.executable()?;
    let (binary, packaged) = (executable.path, executable.packaged);
    let (arguments, probe_engine): (&[&str], bool) = match shell {
        LocalSshShell::PowerShell | LocalSshShell::WindowsPowerShell | LocalSshShell::PowerShell7 => (&["-NoLogo"], true),
        LocalSshShell::Cmd => (&[], false),
        LocalSshShell::GitBash => (&["--login", "-i"], false),
    };
    let arguments = arguments.iter().copied().map(OsString::from).collect::<Vec<_>>();
    let directory = home_directory().filter(|path| path.is_absolute() && path.is_dir())
        .ok_or("找不到本机用户目录。")?;
    let command = ConsoleCommand {
        binary: &binary,
        arguments: NativeArguments::Quoted(&arguments),
        directory: &directory,
        environment: None,
        label: shell.label(),
        origin: "localShell",
        keep_packaged_process_tree_in_job: packaged,
    };
    start_shell(launch, size, events, command, probe_engine)
}

fn start_shell(
    launch: LaunchReservation, size: PtySize, events: Channel<SshEvent>,
    command: ConsoleCommand<'_>, probe_engine: bool,
) -> Result<(), String> {
    let label = command.label;
    let name = command.binary.file_name().unwrap_or_default().to_string_lossy();
    let ready = SshEvent::Status {
        status: "connected".into(), phase: Some("process".into()),
        message: format!("{label} 已启动（{name}）"), windows_pty: windows_pty(),
    };
    let engine = probe_engine.then(|| command.binary.to_owned());
    let mut running = start_console(launch, size, &events, command, ready, || Ok(()))?;
    if let Some(engine) = engine {
        let info_events = events.clone();
        let info_stopped = running.info_stopped.clone();
        running.info = thread::Builder::new().name("suterm-powershell-version".into()).spawn(move || {
            if let Some(shell_version) = engine_version(&engine, &info_stopped) {
                if !info_stopped.load(Ordering::Acquire) {
                    let _ = info_events.send(SshEvent::LocalShellInfo { shell_version });
                }
            }
        }).ok();
    }
    thread::Builder::new().name("suterm-local-shell-session".into()).spawn(move || {
        let (state, message) = loop {
            match running.process.try_wait() {
                Ok(Some(code)) => break ("disconnected", format!("{label} 已退出，退出码 {code}")),
                Ok(None) => thread::sleep(Duration::from_millis(25)),
                Err(error) => break ("error", format!("{label} 状态读取失败：{error}")),
            }
        };
        drop(running);
        status(&events, state, message);
    }).map_err(|error| error.to_string())?;
    Ok(())
}

pub(super) struct ConsoleCommand<'a> {
    pub binary: &'a Path,
    pub arguments: NativeArguments<'a>,
    pub directory: &'a Path,
    pub environment: Option<&'a [(OsString, OsString)]>,
    pub label: &'static str,
    pub origin: &'static str,
    pub keep_packaged_process_tree_in_job: bool,
}

pub(super) fn start_console(
    launch: LaunchReservation,
    size: PtySize,
    events: &Channel<SshEvent>,
    command: ConsoleCommand<'_>,
    started: SshEvent,
    check_config: impl FnOnce() -> Result<(), String>,
) -> Result<Running, String> {
    launch.check_current()?;
    let (console, writer, reader) = PseudoConsole::open(size.cols, size.rows)
        .map_err(|error| format!("无法创建 Windows 终端：{error}"))?;
    check_config()?;
    launch.check_current()?;
    let process = Arc::new(console.spawn(command.binary, command.arguments, command.directory, command.environment, command.keep_packaged_process_tree_in_job)
        .map_err(|error| format!("无法启动{}：{error}", command.label))?);
    let session = Arc::new(SshSession {
        writer: Mutex::new(Some(Box::new(writer))),
        master: Mutex::new(Some(console)),
        killer: Mutex::new(Box::new(JobKiller(process.clone()))),
        shared: None,
        cancelled: AtomicBool::new(false),
        output: Mutex::new(OutputWindow::default()),
        emission: Mutex::new(()), output_ready: Condvar::new(),
    });
    let mut running = Running {
        process, session: session.clone(), reader: None,
        info_stopped: Arc::new(AtomicBool::new(false)), info: None, launch,
    };
    if let Err(error) = running.launch.register(&session) {
        drop(reader);
        return Err(error);
    }
    if events.send(started).is_err() {
        drop(reader);
        return Err(format!("{}面板已关闭。", command.label));
    }
    let output = events.clone();
    let origin = command.origin;
    running.reader = Some(thread::Builder::new().name("suterm-console-output".into()).spawn(move || {
        forward_output_with_sources(Box::new(reader), session, output, |length| Ok(vec![(length, origin)]));
    }).map_err(|error| error.to_string())?);
    Ok(running)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::sync::mpsc;
    use std::time::Instant;

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, id: u32) -> *mut c_void;
        fn WaitForSingleObject(handle: *mut c_void, milliseconds: u32) -> u32;
    }

    struct Fixture {
        sessions: SshSessions,
        events: mpsc::Receiver<serde_json::Value>,
        output: Vec<u8>,
        version: Option<String>,
        directory: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> (Self, Channel<SshEvent>) {
            let sessions = SshSessions::default();
            let directory = tempfile::tempdir().unwrap();
            let (tx, rx) = mpsc::channel();
            let channel = Channel::new(move |body| {
                let _ = tx.send(body.deserialize::<serde_json::Value>().unwrap());
                Ok(())
            });
            (Self { sessions, events: rx, output: Vec::new(), version: None, directory }, channel)
        }

        fn expect_started(&self) {
            let ready = self.events.recv_timeout(Duration::from_secs(8)).unwrap();
            assert_eq!(ready["status"], "connected");
            assert_eq!(ready["windowsPty"]["backend"], "conpty");
        }

        fn open() -> Self {
            let (mut fixture, channel) = Self::new();
            let arguments = ["-NoProfile", "-NoLogo", "-NoExit", "-Command",
                "Remove-Module PSReadLine -ErrorAction SilentlyContinue; function prompt { 'PS> ' }; [Console]::WriteLine('LOCAL_READY_'+$PSVersionTable.PSVersion)"]
                .map(OsString::from);
            let launch = fixture.sessions.reserve("local-test", 0).unwrap();
            let executable = LocalSshShell::PowerShell.executable().unwrap();
            let command = ConsoleCommand {
                binary: &executable.path,
                arguments: NativeArguments::Quoted(&arguments),
                directory: fixture.directory.path(),
                environment: None,
                label: LocalSshShell::PowerShell.label(),
                origin: "localShell",
                keep_packaged_process_tree_in_job: executable.packaged,
            };
            start_shell(launch, terminal_size(80, 24).unwrap(), channel, command, true).unwrap();
            fixture.expect_started();
            fixture.wait_for("VERSION_REPORTED");
            let version = fixture.version.clone().unwrap();
            fixture.wait_for(&format!("LOCAL_READY_{version}"));
            println!("Interactive PowerShell engine version verified: {version}");
            fixture
        }

        fn write(&self, data: &str) {
            self.sessions.get("local-test").unwrap().write_input(data.as_bytes()).unwrap();
        }

        fn wait_for(&mut self, marker: &str) {
            let deadline = Instant::now() + Duration::from_secs(20);
            while !String::from_utf8_lossy(&self.output).contains(marker) {
                let event = self.events.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                    .unwrap_or_else(|_| panic!("missing {marker}, output: {}", String::from_utf8_lossy(&self.output)));
                match event["type"].as_str() {
                    Some("localShellInfo") => {
                        self.version = Some(event["shellVersion"].as_str().unwrap().to_owned());
                        self.output.extend_from_slice(b"VERSION_REPORTED");
                    }
                    Some("data") => {
                        assert_eq!(event["origin"], "localShell");
                        let bytes = crate::ssh::decode_test_event_data(&event);
                        self.output.extend_from_slice(&bytes);
                        if let Ok(session) = self.sessions.get("local-test") {
                            session.output.lock().unwrap().acknowledge(event["sequence"].as_u64().unwrap()).unwrap();
                            session.output_ready.notify_all();
                            if bytes.windows(4).any(|window| window == b"\x1b[6n") {
                                session.write_input(b"\x1b[1;1R").unwrap();
                            }
                        }
                    }
                    Some("status") if event["status"] == "disconnected" => {
                        self.output.extend_from_slice(event["message"].as_str().unwrap_or_default().as_bytes());
                        self.output.extend_from_slice(b"SESSION_ENDED");
                    }
                    _ => panic!("unexpected local event: {event}"),
                }
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) { self.sessions.shutdown_and_wait(Duration::from_secs(8)); }
    }

    #[test]
    fn direct_local_cmd_and_git_bash_run_without_an_ssh_process() {
        for (shell, command, marker) in [
            (LocalSshShell::Cmd, "for %A in (CMD) do @echo LOCAL_%A_DONE\r", "LOCAL_CMD_DONE"),
            (LocalSshShell::GitBash, "printf '%s%s\\n' LOCAL_ BASH_DONE\r", "LOCAL_BASH_DONE"),
        ] {
            if matches!(shell, LocalSshShell::GitBash) && shell.executable().is_err() {
                println!("Git Bash unavailable on this machine");
                continue;
            }
            let (mut fixture, channel) = Fixture::new();
            let launch = fixture.sessions.reserve("local-test", 0).unwrap();
            start(launch, terminal_size(80, 24).unwrap(), Some(shell), channel).unwrap();
            fixture.expect_started();
            fixture.write(command);
            fixture.wait_for(marker);
            fixture.write("exit 7\r");
            fixture.wait_for("SESSION_ENDED");
            assert!(String::from_utf8_lossy(&fixture.output).contains("退出码 7"));
            assert!(fixture.version.is_none());
            assert!(fixture.sessions.get("local-test").is_err());
        }
    }

    #[test]
    fn local_powershell_interactive_resize_interrupt_and_last_output() {
        let mut fixture = Fixture::open();
        fixture.sessions.get("local-test").unwrap().master.lock().unwrap().as_ref().unwrap().resize(106, 32).unwrap();
        fixture.write("[Console]::WriteLine(('SIZE_{0}x{1}_中文' -f [Console]::WindowWidth,[Console]::WindowHeight))\r");
        fixture.wait_for("SIZE_106x32_中文");
        fixture.write("[Console]::WriteLine('ABOUT_'+'TO_SLEEP'); Start-Sleep 45\r");
        fixture.wait_for("ABOUT_TO_SLEEP");
        fixture.output.clear();
        fixture.write("\x03");
        fixture.wait_for("PS> ");
        fixture.write("[Console]::WriteLine('FINAL_'+'OUTPUT'); exit 7\r");
        fixture.wait_for("SESSION_ENDED");
        assert!(String::from_utf8_lossy(&fixture.output).contains("FINAL_OUTPUT"));
        assert!(fixture.sessions.get("local-test").is_err());
    }

    #[test]
    fn local_powershell_refresh_reaps_descendants_and_rejects_pending_launch() {
        let mut fixture = Fixture::open();
        // The child inherits the parent's job. Hold a process handle before refreshing
        // to verify termination independently of the registry and avoid PID reuse.
        fixture.write("$p=Start-Process (Get-Process -Id $PID).Path -ArgumentList '-NoProfile -NonInteractive -Command Start-Sleep 60' -NoNewWindow -PassThru; [IO.File]::WriteAllText((Join-Path $PWD 'child.pid'),[string]$p.Id); [Console]::WriteLine('CHILD_'+'STARTED')\r");
        fixture.wait_for("CHILD_STARTED");
        let pid = std::fs::read_to_string(fixture.directory.path().join("child.pid")).unwrap().parse().unwrap();
        let child = unsafe { OpenProcess(0x100000, 0, pid) };
        assert!(!child.is_null());
        let child = unsafe { OwnedHandle::from_raw_handle(child) };
        assert_eq!(unsafe { WaitForSingleObject(child.as_raw_handle(), 0) }, 258);
        let pending = fixture.sessions.reserve("pending", 0).unwrap();
        fixture.sessions.reset_page();
        assert!(pending.check_current().is_err());
        drop(pending);
        fixture.wait_for("SESSION_ENDED");
        assert_eq!(unsafe { WaitForSingleObject(child.as_raw_handle(), 0) }, 0);
        assert!(fixture.sessions.get("local-test").is_err());
    }

    #[test]
    fn collect_local_shells_orders_powershell7_first_and_reports_concrete_versions() {
        let shells = crate::ssh::collect_local_shells();
        let json = serde_json::to_value(&shells).unwrap();
        let arr = json.as_array().unwrap();
        assert_eq!(arr[0]["id"], "powerShell7");
        assert_eq!(arr[1]["id"], "windowsPowerShell");
        println!("Detected local shells: {json}");
        for item in &arr[..2] {
            if item["available"] == true {
                let ver = item["version"].as_str().expect("PowerShell entry must carry concrete version");
                assert!(ver.contains('.'), "expected dotted concrete version, got {ver}");
            }
        }
    }
}
