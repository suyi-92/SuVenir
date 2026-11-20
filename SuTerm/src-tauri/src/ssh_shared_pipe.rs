use std::{ffi::c_void, fs::File, io::{self, Read, Write}, os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle}, ptr::{null, null_mut}, thread, time::{Duration, Instant}};

#[link(name = "kernel32")]
extern "system" {
    fn CreateNamedPipeW(name: *const u16, mode: u32, pipe_mode: u32, instances: u32, output: u32, input: u32, timeout: u32, security: *const c_void) -> *mut c_void;
    fn ConnectNamedPipe(pipe: *mut c_void, overlapped: *mut c_void) -> i32;
    fn GetNamedPipeClientProcessId(pipe: *mut c_void, pid: *mut u32) -> i32;
    fn SetNamedPipeHandleState(pipe: *mut c_void, mode: *const u32, max: *const u32, timeout: *const u32) -> i32;
    fn DisconnectNamedPipe(pipe: *mut c_void) -> i32;
    fn CancelIoEx(pipe: *mut c_void, overlapped: *mut c_void) -> i32;
}

pub struct Pipe { file: File, read_mode: u32 }
impl Pipe {
    pub fn create(name: &str) -> Result<Self, String> { Self::create_mode(name, false) }
    pub fn create_messages(name: &str) -> Result<Self, String> { Self::create_mode(name, true) }
    fn create_mode(name: &str, messages: bool) -> Result<Self, String> {
        let wide: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
        // First instance, local clients only, non-inheritable, byte mode.
        let raw = unsafe { CreateNamedPipeW(wide.as_ptr(), 3 | 0x80000, 1 | 8 | if messages { 6 } else { 0 }, 1, 256 * 1024, 256 * 1024, 0, null()) };
        if raw as isize == -1 { return Err(format!("无法创建 SSH channel 管道：{}", io::Error::last_os_error())); }
        Ok(Self { file: File::from(unsafe { OwnedHandle::from_raw_handle(raw) }), read_mode: if messages { 2 } else { 0 } })
    }
    pub fn connect(&self, expected_pid: u32, cancelled: impl Fn() -> bool) -> Result<(), String> {
        let started = Instant::now();
        let mut peer_closed = false;
        loop {
            if cancelled() { return Err("SSH channel 已取消".into()); }
            let connected = unsafe { ConnectNamedPipe(self.file.as_raw_handle(), null_mut()) };
            let error = io::Error::last_os_error().raw_os_error();
            if connected != 0 || error == Some(535) { break; }
            if error == Some(232) { peer_closed = true; break; }
            if error != Some(536) { return Err(format!("SSH channel 连接失败：{}", io::Error::last_os_error())); }
            if started.elapsed() > Duration::from_secs(24 * 60 * 60) { return Err("SSH channel 认证等待已超时".into()); }
            thread::sleep(Duration::from_millis(10));
        }
        let mut pid = 0;
        if unsafe { GetNamedPipeClientProcessId(self.file.as_raw_handle(), &mut pid) } == 0 || pid != expected_pid { return Err("SSH channel 对端进程身份不符".into()); }
        let mode = self.read_mode;
        if unsafe { SetNamedPipeHandleState(self.file.as_raw_handle(), &mode, null(), null()) } == 0
            && !(peer_closed && io::Error::last_os_error().raw_os_error() == Some(232)) {
            return Err(io::Error::last_os_error().to_string());
        }
        Ok(())
    }
    pub fn reader(&self) -> io::Result<File> { self.file.try_clone() }
    pub fn close(&self) {
        unsafe { CancelIoEx(self.file.as_raw_handle(), null_mut()); DisconnectNamedPipe(self.file.as_raw_handle()); }
    }
}
impl Read for &Pipe { fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> { (&self.file).read(bytes) } }
impl Write for &Pipe {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> { (&self.file).write(bytes) }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}
