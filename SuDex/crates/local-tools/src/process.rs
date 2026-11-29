use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::watch;

pub const CREATE_NO_WINDOW_FLAG: u32 = 0x0800_0000;
pub const MAX_LIVE_STREAM_EMIT_BYTES: usize = 64 * 1024;
pub const MAX_SUBPROCESS_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
const SUBPROCESS_TAIL_PRESERVE_BYTES: usize = 32 * 1024;
pub type ProcessChunkCallback = Arc<dyn Fn(&str) + Send + Sync>;

pub(crate) fn powershell_host() -> &'static str {
    static HOST: std::sync::OnceLock<&str> = std::sync::OnceLock::new();
    HOST.get_or_init(|| {
        let mut probe = std::process::Command::new("pwsh.exe");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            probe.creation_flags(CREATE_NO_WINDOW_FLAG);
        }
        if probe
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
        {
            "pwsh.exe"
        } else {
            "powershell.exe"
        }
    })
}

pub(crate) fn powershell_script(command: &str) -> String {
    format!("$ProgressPreference = 'SilentlyContinue'\n$OutputEncoding = [Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n{command}")
}

struct AbortOnDrop(tokio::task::AbortHandle);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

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
pub(crate) use win_job::JobTreeGuard;

#[cfg(windows)]
pub(crate) async fn async_fallback_taskkill(pid: u32) {
    let mut cmd = Command::new("taskkill.exe");
    cmd.args(["/T", "/F", "/PID", &pid.to_string()])
        .creation_flags(CREATE_NO_WINDOW_FLAG)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let _ = tokio::time::timeout(Duration::from_millis(800), cmd.status()).await;
}

pub fn decode_process_bytes_smart(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(valid) = std::str::from_utf8(bytes) {
        return valid.to_string();
    }
    #[cfg(windows)]
    {
        // Decode line-by-line so mixed UTF-8 (PowerShell) and CP_ACP/GBK (native Win32 tools)
        // streams preserve both encodings without corrupting UTF-8 lines.
        let mut out = String::with_capacity(bytes.len());
        let mut start = 0usize;
        for (i, &b) in bytes.iter().enumerate() {
            if b == b'\n' {
                let slice = &bytes[start..=i];
                out.push_str(&decode_single_span_windows(slice));
                start = i + 1;
            }
        }
        if start < bytes.len() {
            out.push_str(&decode_single_span_windows(&bytes[start..]));
        }
        return out;
    }
    #[cfg(not(windows))]
    {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(windows)]
fn decode_single_span_windows(slice: &[u8]) -> String {
    if let Ok(valid) = std::str::from_utf8(slice) {
        return valid.to_string();
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            dw_flags: u32,
            lp_multi_byte_str: *const u8,
            cb_multi_byte: i32,
            lp_wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }
    const CP_ACP: u32 = 0;
    if slice.len() <= i32::MAX as usize {
        unsafe {
            let needed = MultiByteToWideChar(
                CP_ACP,
                0,
                slice.as_ptr(),
                slice.len() as i32,
                std::ptr::null_mut(),
                0,
            );
            if needed > 0 {
                let mut wide = vec![0u16; needed as usize];
                let written = MultiByteToWideChar(
                    CP_ACP,
                    0,
                    slice.as_ptr(),
                    slice.len() as i32,
                    wide.as_mut_ptr(),
                    needed,
                );
                if written > 0 {
                    wide.truncate(written as usize);
                    return String::from_utf16_lossy(&wide);
                }
            }
        }
    }
    String::from_utf8_lossy(slice).into_owned()
}

pub(crate) fn drain_valid_utf8_prefix(pending: &mut Vec<u8>) -> String {
    if pending.is_empty() {
        return String::new();
    }
    if let Ok(valid) = std::str::from_utf8(pending) {
        let out = valid.to_string();
        pending.clear();
        return out;
    }
    // If there is a newline boundary, decode completed lines smartly (UTF-8 or Windows ACP)
    // so 2-byte DBCS characters (e.g. GBK/CP936) are never split across chunk boundaries!
    if let Some(last_nl) = pending.iter().rposition(|&b| b == b'\n') {
        let complete_lines: Vec<u8> = pending.drain(..=last_nl).collect();
        return decode_process_bytes_smart(&complete_lines);
    }
    // No newline yet: if buffer is small, wait for next read in case a multi-byte UTF-8 or DBCS
    // sequence spans the 4 KiB chunk boundary; if a single line exceeds 1 KiB without newline, flush safely.
    match std::str::from_utf8(pending) {
        Ok(_) => unreachable!(),
        Err(err) => {
            if err.error_len().is_none() {
                let valid_len = err.valid_up_to();
                if valid_len > 0 {
                    let prefix = std::str::from_utf8(&pending[..valid_len])
                        .unwrap_or_default()
                        .to_string();
                    pending.drain(..valid_len);
                    return prefix;
                }
                return String::new();
            }
            if pending.len() >= 1024 {
                let flushed: Vec<u8> = std::mem::take(pending);
                return decode_process_bytes_smart(&flushed);
            }
            String::new()
        }
    }
}

pub(crate) fn format_stream_delta(chunk: &str, is_stderr: bool, at_line_start: &mut bool) -> String {
    if !is_stderr {
        return chunk.to_string();
    }
    let mut formatted = String::with_capacity(chunk.len() + 16);
    for ch in chunk.chars() {
        if *at_line_start {
            formatted.push_str("[stderr] ");
            *at_line_start = false;
        }
        formatted.push(ch);
        if ch == '\n' {
            *at_line_start = true;
        }
    }
    formatted
}

async fn read_bounded_stream_streaming<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
    is_stderr: bool,
    on_chunk: Option<ProcessChunkCallback>,
    emit_lock: Arc<Mutex<()>>,
) -> String {
    let mut collected = Vec::with_capacity(4096);
    let mut tail_ring: Vec<u8> = Vec::new();
    let mut total_bytes_seen: usize = 0;
    let mut live_emitted_bytes: usize = 0;
    let mut pending_utf8: Vec<u8> = Vec::with_capacity(16);
    let mut chunk = [0u8; 4096];
    let mut capture_truncated = false;
    let mut emitted_live_cap_notice = false;
    let mut at_line_start = true;

    let emit_text = |text: &str| {
        if text.is_empty() {
            return;
        }
        if let Some(ref cb) = on_chunk {
            let _guard = emit_lock.lock();
            cb(text);
        }
    };

    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let raw_slice = &chunk[..n];
                total_bytes_seen = total_bytes_seen.saturating_add(n);

                if collected.len() < max_bytes {
                    let remain = max_bytes - collected.len();
                    let take = n.min(remain);
                    collected.extend_from_slice(&raw_slice[..take]);
                    if take < n {
                        capture_truncated = true;
                        let overflow = &raw_slice[take..];
                        tail_ring.extend_from_slice(overflow);
                        if tail_ring.len() > SUBPROCESS_TAIL_PRESERVE_BYTES {
                            let drop_n = tail_ring.len() - SUBPROCESS_TAIL_PRESERVE_BYTES;
                            tail_ring.drain(..drop_n);
                        }
                    }
                } else {
                    capture_truncated = true;
                    tail_ring.extend_from_slice(raw_slice);
                    if tail_ring.len() > SUBPROCESS_TAIL_PRESERVE_BYTES {
                        let drop_n = tail_ring.len() - SUBPROCESS_TAIL_PRESERVE_BYTES;
                        tail_ring.drain(..drop_n);
                    }
                }

                if live_emitted_bytes < MAX_LIVE_STREAM_EMIT_BYTES {
                    let remain_live = MAX_LIVE_STREAM_EMIT_BYTES - live_emitted_bytes;
                    let take_live = n.min(remain_live);
                    live_emitted_bytes += take_live;
                    pending_utf8.extend_from_slice(&raw_slice[..take_live]);
                    let decoded = drain_valid_utf8_prefix(&mut pending_utf8);
                    if !decoded.is_empty() {
                        let outbound = format_stream_delta(&decoded, is_stderr, &mut at_line_start);
                        emit_text(&outbound);
                    }
                    if take_live < n && !emitted_live_cap_notice {
                        emitted_live_cap_notice = true;
                        if !pending_utf8.is_empty() {
                            let tail = decode_process_bytes_smart(&pending_utf8);
                            pending_utf8.clear();
                            let outbound =
                                format_stream_delta(&tail, is_stderr, &mut at_line_start);
                            emit_text(&outbound);
                        }
                        emit_text("\n...[实时流预览已达 64 KiB，后续日志继续在后台完整采集中]");
                    }
                } else if !emitted_live_cap_notice {
                    emitted_live_cap_notice = true;
                    emit_text("\n...[实时流预览已达 64 KiB，后续日志继续在后台完整采集中]");
                }
            }
            Err(_) => break,
        }
    }

    if !pending_utf8.is_empty() {
        let tail = decode_process_bytes_smart(&pending_utf8);
        pending_utf8.clear();
        let outbound = format_stream_delta(&tail, is_stderr, &mut at_line_start);
        emit_text(&outbound);
    }

    let mut text = decode_process_bytes_smart(&collected);
    if capture_truncated {
        let omitted = total_bytes_seen
            .saturating_sub(collected.len())
            .saturating_sub(tail_ring.len());
        text.push_str(&format!(
            "\n...[单流输出共 {total_bytes_seen} 字节，超出 2 MiB 采集上限，中段省略 {omitted} 字节，以下保留末尾诊断]...\n"
        ));
        if !tail_ring.is_empty() {
            text.push_str(&decode_process_bytes_smart(&tail_ring));
        }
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
    run_managed_process_streaming(program, args, cwd, timeout, cancel_rx, None).await
}

pub async fn run_managed_process_streaming(
    program: &str,
    args: &[String],
    cwd: &Path,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
    on_chunk: Option<ProcessChunkCallback>,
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
    let emit_lock = Arc::new(Mutex::new(()));

    let stdout_cb = on_chunk.clone();
    let stdout_lock = Arc::clone(&emit_lock);
    let stdout_task = tokio::spawn(async move {
        match stdout_pipe {
            Some(s) => {
                read_bounded_stream_streaming(
                    s,
                    MAX_SUBPROCESS_OUTPUT_BYTES,
                    false,
                    stdout_cb,
                    stdout_lock,
                )
                .await
            }
            None => String::new(),
        }
    });
    let stdout_abort = AbortOnDrop(stdout_task.abort_handle());
    let stderr_cb = on_chunk;
    let stderr_lock = emit_lock;
    let stderr_task = tokio::spawn(async move {
        match stderr_pipe {
            Some(s) => {
                read_bounded_stream_streaming(
                    s,
                    MAX_SUBPROCESS_OUTPUT_BYTES,
                    true,
                    stderr_cb,
                    stderr_lock,
                )
                .await
            }
            None => String::new(),
        }
    });
    let stderr_abort = AbortOnDrop(stderr_task.abort_handle());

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
            let stdout = match tokio::time::timeout(Duration::from_millis(600), stdout_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stdout_abort.0.abort();
                    String::new()
                }
            };
            let stderr = match tokio::time::timeout(Duration::from_millis(600), stderr_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stderr_abort.0.abort();
                    String::new()
                }
            };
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
            let stdout = match tokio::time::timeout(Duration::from_millis(250), stdout_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stdout_abort.0.abort();
                    String::new()
                }
            };
            let stderr = match tokio::time::timeout(Duration::from_millis(250), stderr_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stderr_abort.0.abort();
                    String::new()
                }
            };
            // Ensure no orphan reader tasks can keep invoking `on_chunk` after returning.
            stdout_abort.0.abort();
            stderr_abort.0.abort();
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
            let stdout = match tokio::time::timeout(Duration::from_millis(200), stdout_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stdout_abort.0.abort();
                    String::new()
                }
            };
            let stderr = match tokio::time::timeout(Duration::from_millis(200), stderr_task).await {
                Ok(Ok(s)) => s,
                Ok(Err(_)) => String::new(),
                Err(_) => {
                    stderr_abort.0.abort();
                    String::new()
                }
            };
            stdout_abort.0.abort();
            stderr_abort.0.abort();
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
