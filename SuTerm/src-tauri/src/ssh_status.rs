//! Root-client events use a non-inheritable pipe and a per-attempt capability.
//! Terminal output and OpenSSH diagnostic text never grant session readiness.
use std::io;

#[derive(Debug, PartialEq)]
pub(super) struct Record {
    pub kind: String,
    pub detail: String,
}

pub(super) struct Decoder {
    capability: String,
    attempt: String,
    sequence: u64,
    pending: Vec<u8>,
    bytes: usize,
}

impl Decoder {
    pub fn new(capability: String, attempt: String) -> Self {
        Self {
            capability,
            attempt,
            sequence: 0,
            pending: Vec::new(),
            bytes: 0,
        }
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Record>, String> {
        self.bytes += bytes.len();
        if self.bytes > 512 * 1024 {
            return Err("SSH 私有报告超过 512 KiB 上限".into());
        }
        self.pending.extend_from_slice(bytes);
        let mut records = Vec::new();
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            if end > 32768 {
                return Err("SSH 私有报告记录过大".into());
            }
            let line =
                std::str::from_utf8(&self.pending[..end]).map_err(|_| "SSH 私有报告编码无效")?;
            let fields: Vec<_> = line.split('\t').collect();
            if fields.len() != 6
                || fields[0] != "1"
                || fields[1] != self.capability
                || fields[2] != self.attempt
            {
                return Err("SSH 私有报告身份无效".into());
            }
            let sequence = fields[3]
                .parse::<u64>()
                .map_err(|_| "SSH 私有报告序号无效")?;
            if sequence != self.sequence + 1 {
                return Err("SSH 私有报告序号过期或乱序".into());
            }
            let payload = fields[5].as_bytes();
            if payload.len() % 2 != 0 {
                return Err("SSH 私有报告数据无效".into());
            }
            let mut decoded = Vec::with_capacity(payload.len() / 2);
            for pair in payload.chunks_exact(2) {
                let hex = std::str::from_utf8(pair).map_err(|_| "SSH 私有报告数据无效")?;
                decoded.push(u8::from_str_radix(hex, 16).map_err(|_| "SSH 私有报告数据无效")?);
            }
            records.push(Record {
                kind: fields[4].into(),
                detail: String::from_utf8(decoded).map_err(|_| "SSH 私有报告编码无效")?,
            });
            self.sequence = sequence;
            self.pending.drain(..=end);
        }
        if self.pending.len() > 32768 {
            return Err("SSH 私有报告记录过大".into());
        }
        Ok(records)
    }
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::ffi::c_void;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateNamedPipeW(
            name: *const u16,
            mode: u32,
            pipe_mode: u32,
            instances: u32,
            out: u32,
            input: u32,
            timeout: u32,
            security: *const c_void,
        ) -> *mut c_void;
        fn ConnectNamedPipe(pipe: *mut c_void, overlapped: *mut c_void) -> i32;
        fn GetNamedPipeClientProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
        fn ReadFile(
            handle: *mut c_void,
            buffer: *mut u8,
            count: u32,
            read: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;
    }

    pub(crate) struct Pipe {
        handle: OwnedHandle,
        pub endpoint: String,
        pub capability: String,
        pub attempt: String,
        decoder: Decoder,
        verified: bool,
    }

    pub(crate) enum PollError {
        ClientPid(io::Error),
        ProcessImage(io::Error),
        Report(String),
    }

    impl From<String> for PollError {
        fn from(message: String) -> Self {
            Self::Report(message)
        }
    }

    impl Pipe {
        pub fn new() -> Result<Self, String> {
            let capability = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
            let attempt = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
            let endpoint = format!(r"\\.\pipe\suterm-root-{attempt}");
            let name: Vec<u16> = endpoint.encode_utf16().chain(Some(0)).collect();
            // First-instance and remote-client rejection prevent endpoint substitution.
            let raw = unsafe {
                CreateNamedPipeW(name.as_ptr(), 1 | 0x80000, 1 | 8, 1, 0, 65536, 0, null())
            };
            if raw as isize == -1 {
                return Err(format!(
                    "无法建立 SSH 私有报告管道：{}",
                    io::Error::last_os_error()
                ));
            }
            Ok(Self {
                handle: unsafe { OwnedHandle::from_raw_handle(raw) },
                endpoint,
                decoder: Decoder::new(capability.clone(), attempt.clone()),
                capability,
                attempt,
                verified: false,
            })
        }

        pub fn environment(&self) -> [(String, String); 3] {
            [
                ("SUTERM_REPORT_PIPE".into(), self.endpoint.clone()),
                ("SUTERM_REPORT_CAP".into(), self.capability.clone()),
                ("SUTERM_REPORT_ATTEMPT".into(), self.attempt.clone()),
            ]
        }

        pub fn poll(&mut self, expected_pid: u32) -> Result<Vec<Record>, String> {
            self.poll_verified(|pid| Ok(pid == expected_pid)).map_err(|error| match error {
                PollError::ClientPid(_) => "SSH 私有报告进程身份无效".into(),
                PollError::ProcessImage(error) => error.to_string(),
                PollError::Report(message) => message,
            })
        }

        pub fn poll_verified(
            &mut self,
            verify_peer: impl FnOnce(u32) -> Result<bool, PollError>,
        ) -> Result<Vec<Record>, PollError> {
            let raw = self.handle.as_raw_handle();
            if !self.verified {
                let connected = unsafe { ConnectNamedPipe(raw, null_mut()) };
                let error = io::Error::last_os_error().raw_os_error();
                if connected == 0 && !matches!(error, Some(535 | 232)) {
                    // ERROR_PIPE_CONNECTED or ERROR_NO_DATA can both retain a
                    // connected peer and its buffered bytes after that peer exits.
                    // Pin its PID below before reading either case.
                    if error == Some(536) {
                        return Ok(Vec::new());
                    }
                    return Err(format!(
                        "SSH 私有报告连接失败：{}",
                        io::Error::last_os_error()
                    ).into());
                }
                let mut pid = 0;
                if unsafe { GetNamedPipeClientProcessId(raw, &mut pid) } == 0 {
                    return Err(PollError::ClientPid(io::Error::last_os_error()));
                }
                if !verify_peer(pid)? {
                    return Err(PollError::Report("SSH 私有报告进程身份无效".into()));
                }
                self.verified = true;
            }
            let mut records = Vec::new();
            for _ in 0..16 {
                let mut bytes = [0u8; 4096];
                let mut count = 0;
                if unsafe {
                    ReadFile(
                        raw,
                        bytes.as_mut_ptr(),
                        bytes.len() as u32,
                        &mut count,
                        null_mut(),
                    )
                } == 0
                {
                    let error = io::Error::last_os_error().raw_os_error();
                    if matches!(error, Some(232 | 109)) {
                        break;
                    }
                    return Err(format!(
                        "SSH 私有报告读取失败：{}",
                        io::Error::last_os_error()
                    ).into());
                }
                if count == 0 {
                    break;
                }
                records.extend(self.decoder.push(&bytes[..count as usize])?);
            }
            Ok(records)
        }

        pub fn drain_exited(&mut self, expected_pid: u32) -> Result<Vec<Record>, String> {
            let mut records = Vec::new();
            loop {
                let before = self.decoder.bytes;
                records.extend(self.poll(expected_pid)?);
                if self.decoder.bytes == before {
                    break;
                }
                // Decoder's total byte budget bounds the number of drain passes.
            }
            if !self.decoder.pending.is_empty() {
                return Err("SSH 私有报告在根进程结束时不完整".into());
            }
            Ok(records)
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::ffi::OsString;
        use std::thread;
        use std::time::{Duration, Instant};

        #[test]
        fn exited_root_is_pid_verified_before_its_buffered_report_is_drained() {
            let directory = tempfile::tempdir().unwrap();
            let binary = crate::ssh::engine::prepare(directory.path()).unwrap();
            let mut pipe = Pipe::new().unwrap();
            let arguments: Vec<OsString> = ["-G", "-F", "none", "127.0.0.1"]
                .into_iter()
                .map(Into::into)
                .collect();
            let mut environment: Vec<_> = std::env::vars_os()
                .filter(|(name, _)| {
                    !name
                        .to_string_lossy()
                        .to_ascii_uppercase()
                        .starts_with("SUTERM_")
                })
                .collect();
            environment.extend(
                pipe.environment()
                    .into_iter()
                    .map(|(name, value)| (name.into(), value.into())),
            );
            environment.sort_by_key(|(name, _)| name.to_string_lossy().to_ascii_uppercase());
            let (process, mut stdout, mut stderr) =
                crate::tool_jobs::process::NativeProcess::spawn(&binary, &arguments, &environment)
                    .unwrap();
            let output = thread::spawn(move || std::io::copy(&mut stdout, &mut std::io::sink()));
            let errors = thread::spawn(move || std::io::copy(&mut stderr, &mut std::io::sink()));
            let started = Instant::now();
            let code = loop {
                if let Some(code) = process.try_wait().unwrap() {
                    break code;
                }
                assert!(
                    started.elapsed() < Duration::from_secs(5),
                    "isolated -G did not exit"
                );
                thread::sleep(Duration::from_millis(5));
            };
            assert_eq!(code, 0);
            assert!(!pipe.verified);
            let records = pipe.drain_exited(process.pid).unwrap();
            assert!(pipe.verified);
            assert!(records.iter().any(|record| record.kind == "version"));
            assert!(records.iter().any(|record| record.kind == "config-end"));
            process.wait_tree().unwrap();
            output.join().unwrap().unwrap();
            errors.join().unwrap().unwrap();
        }
    }
}

#[cfg(windows)]
pub(super) use native::{Pipe, PollError};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reports_are_attempt_bound_ordered_and_chunk_safe() {
        let mut decoder = Decoder::new("cap".into(), "attempt".into());
        assert!(decoder
            .push(b"1\tcap\tattempt\t1\tauth\t6f")
            .unwrap()
            .is_empty());
        assert_eq!(
            decoder.push(b"6b\n").unwrap(),
            vec![Record {
                kind: "auth".into(),
                detail: "ok".into()
            }]
        );
        assert!(decoder.push(b"1\tcap\tattempt\t1\tready\t\n").is_err());
        assert!(Decoder::new("cap".into(), "new".into())
            .push(b"1\tcap\told\t1\tauth\t\n")
            .is_err());
        assert!(Decoder::new("cap".into(), "attempt".into())
            .push(b"1\tforged\tattempt\t1\tready\t\n")
            .is_err());
    }
}
