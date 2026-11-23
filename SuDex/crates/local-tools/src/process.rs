use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::watch;

pub const CREATE_NO_WINDOW_FLAG: u32 = 0x0800_0000;
pub const MAX_SUBPROCESS_OUTPUT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone)]
pub struct ManagedProcessResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE,
    };

    pub struct JobTreeGuard {
        raw_handle: isize,
        root_pid: Option<u32>,
        job_attached: bool,
    }

    unsafe impl Send for JobTreeGuard {}
    unsafe impl Sync for JobTreeGuard {}

    impl JobTreeGuard {
        pub fn create_and_attach(pid: u32) -> Self {
            unsafe {
                let Ok(job) = CreateJobObjectW(None, PCWSTR::null()) else {
                    return Self {
                        raw_handle: 0,
                        root_pid: Some(pid),
                        job_attached: false,
                    };
                };

                let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let limit_ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
                .is_ok();

                let mut attached = false;
                if limit_ok {
                    if let Ok(proc_handle) =
                        OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
                    {
                        attached = AssignProcessToJobObject(job, proc_handle).is_ok();
                        let _ = CloseHandle(proc_handle);
                    }
                }

                Self {
                    raw_handle: job.0 as isize,
                    root_pid: Some(pid),
                    job_attached: attached,
                }
            }
        }

        /// Non-blocking Win32 Job Object termination. Keeps the job handle open until
        /// `close_handle()` (or `Drop`) runs after `child.wait()`, and returns
        /// `(terminated_via_job, fallback_pid)` so fallback `taskkill.exe` can run
        /// asynchronously only when needed without blocking any Tokio worker thread.
        pub fn terminate_job_nonblocking(&mut self) -> (bool, Option<u32>) {
            let pid = self.root_pid.take();
            if self.raw_handle != 0 && self.job_attached {
                let ok = unsafe {
                    let h = HANDLE(self.raw_handle as *mut c_void);
                    TerminateJobObject(h, 1).is_ok()
                };
                if ok {
                    return (true, None);
                }
            }
            (false, pid)
        }

        pub fn close_handle(&mut self) {
            if self.raw_handle != 0 {
                unsafe {
                    let h = HANDLE(self.raw_handle as *mut c_void);
                    let _ = CloseHandle(h);
                }
                self.raw_handle = 0;
            }
        }

        pub fn disarm_normal_exit(&mut self) {
            self.root_pid = None;
        }
    }

    impl Drop for JobTreeGuard {
        fn drop(&mut self) {
            if self.raw_handle != 0 {
                unsafe {
                    let h = HANDLE(self.raw_handle as *mut c_void);
                    if self.root_pid.is_some() && self.job_attached {
                        let _ = TerminateJobObject(h, 1);
                    }
                    let _ = CloseHandle(h);
                }
                self.raw_handle = 0;
            }
        }
    }
}

#[cfg(windows)]
async fn async_fallback_taskkill(pid: u32) {
    let mut cmd = Command::new("taskkill.exe");
    cmd.args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW_FLAG)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let _ = tokio::time::timeout(Duration::from_millis(800), cmd.status()).await;
}

async fn read_bounded_stream<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> String {
    let mut collected = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut truncated = false;

    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                if collected.len() < max_bytes {
                    let remain = max_bytes - collected.len();
                    let take = n.min(remain);
                    collected.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }

    let mut text = String::from_utf8_lossy(&collected).into_owned();
    if truncated {
        text.push_str("\n...[输出超过 64 KiB 上限，后续字节已截断]");
    }
    text
}

async fn wait_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

pub async fn run_managed_process(
    program: &str,
    args: &[String],
    cwd: &Path,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<ManagedProcessResult, String> {
    if *cancel_rx.borrow() {
        return Ok(ManagedProcessResult {
            exit_code: None,
            stdout: String::new(),
            stderr: String::new(),
            timed_out: false,
            cancelled: true,
        });
    }

    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法后台启动子进程 `{program}`：{e}"))?;

    #[cfg(windows)]
    let mut job_guard = child.id().map(win_job::JobTreeGuard::create_and_attach);

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        match stdout_pipe {
            Some(s) => read_bounded_stream(s, MAX_SUBPROCESS_OUTPUT_BYTES).await,
            None => String::new(),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr_pipe {
            Some(s) => read_bounded_stream(s, MAX_SUBPROCESS_OUTPUT_BYTES).await,
            None => String::new(),
        }
    });

    enum Outcome {
        Exited(Result<std::process::ExitStatus, std::io::Error>),
        TimedOut,
        Cancelled,
    }

    let outcome = tokio::select! {
        _ = wait_cancelled(cancel_rx) => Outcome::Cancelled,
        _ = tokio::time::sleep(timeout) => Outcome::TimedOut,
        status = child.wait() => Outcome::Exited(status),
    };

    match outcome {
        Outcome::Exited(status_res) => {
            #[cfg(windows)]
            if let Some(ref mut g) = job_guard {
                g.disarm_normal_exit();
                g.close_handle();
            }
            let status = status_res.map_err(|e| format!("等待子进程退出失败：{e}"))?;
            let stdout = tokio::time::timeout(Duration::from_millis(600), stdout_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            let stderr = tokio::time::timeout(Duration::from_millis(600), stderr_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            Ok(ManagedProcessResult {
                exit_code: status.code(),
                stdout,
                stderr,
                timed_out: false,
                cancelled: false,
            })
        }
        Outcome::TimedOut => {
            #[cfg(windows)]
            if let Some(ref mut g) = job_guard {
                let (killed_by_job, fallback_pid) = g.terminate_job_nonblocking();
                if !killed_by_job {
                    if let Some(pid) = fallback_pid {
                        async_fallback_taskkill(pid).await;
                    }
                }
            }
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
            #[cfg(windows)]
            if let Some(ref mut g) = job_guard {
                g.close_handle();
            }
            let stdout = tokio::time::timeout(Duration::from_millis(250), stdout_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            let stderr = tokio::time::timeout(Duration::from_millis(250), stderr_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            Ok(ManagedProcessResult {
                exit_code: None,
                stdout,
                stderr,
                timed_out: true,
                cancelled: false,
            })
        }
        Outcome::Cancelled => {
            #[cfg(windows)]
            if let Some(ref mut g) = job_guard {
                let (killed_by_job, fallback_pid) = g.terminate_job_nonblocking();
                if !killed_by_job {
                    if let Some(pid) = fallback_pid {
                        async_fallback_taskkill(pid).await;
                    }
                }
            }
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
            #[cfg(windows)]
            if let Some(ref mut g) = job_guard {
                g.close_handle();
            }
            let stdout = tokio::time::timeout(Duration::from_millis(200), stdout_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            let stderr = tokio::time::timeout(Duration::from_millis(200), stderr_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            Ok(ManagedProcessResult {
                exit_code: None,
                stdout,
                stderr,
                timed_out: false,
                cancelled: true,
            })
        }
    }
}
