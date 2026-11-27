//! Suspended launch puts the child process tree in our Job before it can run.
use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io;
use std::mem::size_of;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::ptr::{null, null_mut};

type Handle = *mut c_void;
#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: Handle,
    inherit: i32,
}
#[repr(C)]
struct StartupInfo {
    size: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    chars_x: u32,
    chars_y: u32,
    fill: u32,
    flags: u32,
    show: u16,
    reserved_length: u16,
    reserved_data: *mut u8,
    input: Handle,
    output: Handle,
    error: Handle,
}
#[repr(C)]
struct ProcessInformation {
    process: Handle,
    thread: Handle,
    pid: u32,
    tid: u32,
}
#[repr(C)]
struct StartupInfoEx {
    startup: StartupInfo,
    attributes: *mut c_void,
}
#[repr(C)]
#[derive(Default)]
struct BasicLimits {
    process_time: i64,
    job_time: i64,
    flags: u32,
    min_working: usize,
    max_working: usize,
    active_processes: u32,
    affinity: usize,
    priority: u32,
    scheduling: u32,
}
#[repr(C)]
#[derive(Default)]
struct ExtendedLimits {
    basic: BasicLimits,
    io: [u64; 6],
    process_memory: usize,
    job_memory: usize,
    peak_process_memory: usize,
    peak_job_memory: usize,
}
#[repr(C)]
#[derive(Default)]
struct Accounting {
    times: [i64; 4],
    page_faults: u32,
    total: u32,
    active: u32,
    terminated: u32,
}

#[repr(C)]
#[derive(Default, PartialEq, Eq)]
struct FileIdentity {
    volume: u64,
    file_id: [u8; 16],
}

#[repr(C)]
struct ProcessPowerThrottlingState {
    version: u32,
    control_mask: u32,
    state_mask: u32,
}

const PROCESS_POWER_THROTTLING_CURRENT_VERSION: u32 = 1;
const PROCESS_POWER_THROTTLING_EXECUTION_SPEED: u32 = 0x1;
const PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION: u32 = 0x4;
const PROCESS_POWER_THROTTLING_CLASS: u32 = 4;

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentProcess() -> Handle;
    fn SetProcessInformation(
        process: Handle,
        class: u32,
        information: *const c_void,
        size: u32,
    ) -> i32;
    fn CreateJobObjectW(attributes: *const SecurityAttributes, name: *const u16) -> Handle;
    fn SetInformationJobObject(
        job: Handle,
        class: u32,
        information: *const c_void,
        size: u32,
    ) -> i32;
    fn QueryInformationJobObject(
        job: Handle,
        class: u32,
        information: *mut c_void,
        size: u32,
        returned: *mut u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: Handle, process: Handle) -> i32;
    fn TerminateJobObject(job: Handle, code: u32) -> i32;
    fn CreatePipe(
        read: *mut Handle,
        write: *mut Handle,
        attributes: *const SecurityAttributes,
        size: u32,
    ) -> i32;
    fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
    fn CreateProcessW(
        application: *const u16,
        command: *mut u16,
        process_attributes: Handle,
        thread_attributes: Handle,
        inherit: i32,
        flags: u32,
        environment: *const c_void,
        directory: *const u16,
        startup: *const StartupInfo,
        process: *mut ProcessInformation,
    ) -> i32;
    fn ResumeThread(thread: Handle) -> u32;
    fn TerminateProcess(process: Handle, code: u32) -> i32;
    fn WaitForSingleObject(handle: Handle, milliseconds: u32) -> u32;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn IsProcessInJob(process: Handle, job: Handle, result: *mut i32) -> i32;
    fn QueryFullProcessImageNameW(process: Handle, flags: u32, name: *mut u16, length: *mut u32) -> i32;
    fn GetFileInformationByHandleEx(file: Handle, class: u32, information: *mut FileIdentity, size: u32) -> i32;
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *const c_void,
        size: usize,
        previous: *mut c_void,
        returned: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
}
#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(algorithm: Handle, buffer: *mut u8, length: u32, flags: u32) -> i32;
}

fn checked(value: i32) -> io::Result<()> {
    if value == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

fn quoted(value: &OsStr) -> Vec<u16> {
    let mut output = vec![b'"' as u16];
    let mut slashes = 0;
    for unit in value.encode_wide() {
        if unit == b'\\' as u16 {
            slashes += 1;
            continue;
        }
        let count = if unit == b'"' as u16 {
            slashes * 2 + 1
        } else {
            slashes
        };
        output.extend(std::iter::repeat_n(b'\\' as u16, count));
        output.push(unit);
        slashes = 0;
    }
    output.extend(std::iter::repeat_n(b'\\' as u16, slashes * 2));
    output.push(b'"' as u16);
    output
}

pub(crate) fn windows_arguments(arguments: &[OsString]) -> OsString {
    let mut command = Vec::new();
    for argument in arguments {
        if !command.is_empty() {
            command.push(b' ' as u16);
        }
        command.extend(quoted(argument));
    }
    OsString::from_wide(&command)
}

pub(crate) enum NativeArguments<'a> {
    Quoted(&'a [OsString]),
    Literal(&'static str),
}

fn environment_block(environment: &[(OsString, OsString)]) -> Vec<u16> {
    let mut block = Vec::new();
    for (name, value) in environment {
        block.extend(name.encode_wide());
        block.push(b'=' as u16);
        block.extend(value.encode_wide());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    block
}

fn pipe() -> io::Result<(File, OwnedHandle)> {
    let attributes = SecurityAttributes {
        length: size_of::<SecurityAttributes>() as u32,
        descriptor: null_mut(),
        inherit: 1,
    };
    let (mut read, mut write) = (null_mut(), null_mut());
    unsafe {
        checked(CreatePipe(&mut read, &mut write, &attributes, 4096))?;
        let read = OwnedHandle::from_raw_handle(read);
        let write = OwnedHandle::from_raw_handle(write);
        checked(SetHandleInformation(read.as_raw_handle(), 1, 0))?;
        Ok((File::from(read), write))
    }
}

pub(crate) fn disable_power_throttling(process: Handle) {
    let both = ProcessPowerThrottlingState {
        version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        control_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED
            | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        state_mask: 0,
    };
    let ok = unsafe {
        SetProcessInformation(
            process,
            PROCESS_POWER_THROTTLING_CLASS,
            &both as *const _ as *const c_void,
            size_of::<ProcessPowerThrottlingState>() as u32,
        )
    };
    if ok == 0 {
        let execution_only = ProcessPowerThrottlingState {
            version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
            control_mask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            state_mask: 0,
        };
        unsafe {
            let _ = SetProcessInformation(
                process,
                PROCESS_POWER_THROTTLING_CLASS,
                &execution_only as *const _ as *const c_void,
                size_of::<ProcessPowerThrottlingState>() as u32,
            );
        }
    }
}

pub(crate) fn disable_current_process_power_throttling() {
    disable_power_throttling(unsafe { GetCurrentProcess() });
}

pub fn capability() -> io::Result<String> {
    let mut bytes = [0u8; 32];
    if unsafe { BCryptGenRandom(null_mut(), bytes.as_mut_ptr(), bytes.len() as u32, 2) } < 0 {
        return Err(io::Error::other("无法生成工具认证凭据"));
    }
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub struct NativeProcess {
    process: OwnedHandle,
    job: OwnedHandle,
    pub pid: u32,
}

pub(crate) enum JobImage {
    Matches { exited: bool },
    Mismatch,
    Exited,
}

pub(crate) struct PinnedExecutable(File);

impl PinnedExecutable {
    pub(crate) fn open(path: &Path) -> io::Result<Self> {
        // Share reads with the loader and deny writes/deletion while the job is alive.
        Ok(Self(File::options().read(true).share_mode(1).open(path)?))
    }

    pub(crate) fn sha256_and_len(&self) -> io::Result<(u64, [u8; 32])> {
        use sha2::{Digest, Sha256};
        use std::io::{Read, Seek, SeekFrom};
        let mut reader = self.0.try_clone()?;
        reader.seek(SeekFrom::Start(0))?;
        let mut hasher = Sha256::new();
        let mut total = 0u64;
        let mut buffer = [0u8; 65536];
        loop {
            let count = reader.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            total += count as u64;
            hasher.update(&buffer[..count]);
        }
        Ok((total, hasher.finalize().into()))
    }

    fn matches(&self, image: &Path) -> io::Result<bool> {
        fn identity(file: &File) -> io::Result<FileIdentity> {
            let mut information = FileIdentity::default();
            unsafe {
                checked(GetFileInformationByHandleEx(
                    file.as_raw_handle(), 18, &mut information, size_of::<FileIdentity>() as u32,
                ))?;
            }
            Ok(information)
        }
        // The kernel reports the physical image path when launch went through a junction.
        let actual = File::open(image)?;
        Ok(identity(&self.0)? == identity(&actual)?)
    }
}

struct AttributeList(Vec<usize>);
impl AttributeList {
    fn handles(handles: &[Handle]) -> io::Result<Self> {
        let mut list = Self::new(1)?;
        list.set(0x20002, handles.as_ptr().cast(), std::mem::size_of_val(handles))?;
        Ok(list)
    }

    fn new(count: u32) -> io::Result<Self> {
        unsafe {
            let mut bytes = 0;
            InitializeProcThreadAttributeList(null_mut(), count, 0, &mut bytes);
            let mut storage = vec![0; bytes.div_ceil(size_of::<usize>())];
            checked(InitializeProcThreadAttributeList(
                storage.as_mut_ptr() as _,
                count,
                0,
                &mut bytes,
            ))?;
            Ok(Self(storage))
        }
    }

    fn set(&mut self, attribute: usize, value: *const c_void, size: usize) -> io::Result<()> {
        unsafe {
            checked(UpdateProcThreadAttribute(
                self.0.as_mut_ptr() as _,
                0,
                attribute,
                value,
                size,
                null_mut(),
                null_mut(),
            ))
        }
    }
}
impl Drop for AttributeList {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.0.as_mut_ptr() as _);
        }
    }
}

impl NativeProcess {
    fn launch(
        binary: &Path,
        arguments: NativeArguments<'_>,
        startup: &StartupInfoEx,
        inherit: bool,
        block: Option<&[u16]>,
        directory: Option<&Path>,
        flags: u32,
    ) -> io::Result<Self> {
        unsafe {
            let raw_job = CreateJobObjectW(null(), null());
            if raw_job.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(raw_job);
            let limits = ExtendedLimits {
                basic: BasicLimits { flags: 0x2000, ..Default::default() },
                ..Default::default()
            };
            checked(SetInformationJobObject(job.as_raw_handle(), 9, &limits as *const _ as _, size_of::<ExtendedLimits>() as u32))?;
            let mut command = quoted(binary.as_os_str());
            match arguments {
                NativeArguments::Quoted(arguments) => {
                    for argument in arguments {
                        command.push(b' ' as u16);
                        command.extend(quoted(argument));
                    }
                }
                NativeArguments::Literal(arguments) => {
                    command.push(b' ' as u16);
                    command.extend(arguments.encode_utf16());
                }
            }
            command.push(0);
            let directory = directory.map(|path| wide(path.as_os_str()));
            let mut info: ProcessInformation = std::mem::zeroed();
            checked(CreateProcessW(
                wide(binary.as_os_str()).as_ptr(), command.as_mut_ptr(), null_mut(), null_mut(),
                i32::from(inherit), flags | 0x80000 | 0x400 | 0x4,
                block.map_or(null(), |block| block.as_ptr().cast()),
                directory.as_ref().map_or(null(), |path| path.as_ptr()),
                &startup.startup, &mut info,
            ))?;
            let process = OwnedHandle::from_raw_handle(info.process);
            let thread = OwnedHandle::from_raw_handle(info.thread);
            if let Err(error) = checked(AssignProcessToJobObject(job.as_raw_handle(), process.as_raw_handle())) {
                TerminateProcess(process.as_raw_handle(), 1);
                WaitForSingleObject(process.as_raw_handle(), u32::MAX);
                return Err(error);
            }
            disable_power_throttling(process.as_raw_handle());
            if ResumeThread(thread.as_raw_handle()) == u32::MAX {
                let error = io::Error::last_os_error();
                TerminateJobObject(job.as_raw_handle(), 1);
                WaitForSingleObject(process.as_raw_handle(), u32::MAX);
                return Err(error);
            }
            Ok(Self { process, job, pid: info.pid })
        }
    }

    pub fn spawn(
        binary: &Path,
        arguments: &[OsString],
        environment: &[(OsString, OsString)],
    ) -> io::Result<(Self, File, File)> {
        let (child, input, stdout, stderr) = Self::spawn_pipes(binary, arguments, environment, false)?;
        drop(input);
        Ok((child, stdout, stderr))
    }

    /// Raw bidirectional pipes for a subsystem; never a terminal byte decoder.
    #[allow(dead_code)]
    pub fn spawn_duplex(
        binary: &Path,
        arguments: &[OsString],
        environment: &[(OsString, OsString)],
    ) -> io::Result<(Self, File, File, File)> {
        let (child, input, stdout, stderr) = Self::spawn_pipes(binary, arguments, environment, true)?;
        Ok((child, input.expect("duplex input"), stdout, stderr))
    }

    fn spawn_pipes(
        binary: &Path,
        arguments: &[OsString],
        environment: &[(OsString, OsString)],
        duplex: bool,
    ) -> io::Result<(Self, Option<File>, File, File)> {
        unsafe {
            let (stdout, output_write) = pipe()?;
            let (stderr, error_write) = pipe()?;
            let (input, input_write) = pipe()?;
            checked(SetHandleInformation(input.as_raw_handle(), 1, 1))?;
            let input_writer = if duplex {
                checked(SetHandleInformation(input_write.as_raw_handle(), 1, 0))?;
                Some(File::from(input_write))
            } else {
                drop(input_write);
                None
            };
            let block = environment_block(environment);
            let handles = [
                input.as_raw_handle(),
                output_write.as_raw_handle(),
                error_write.as_raw_handle(),
            ];
            let mut attributes = AttributeList::handles(&handles)?;
            let startup = StartupInfoEx {
                startup: StartupInfo {
                    size: size_of::<StartupInfoEx>() as u32,
                    flags: 0x100,
                    input: input.as_raw_handle(),
                    output: output_write.as_raw_handle(),
                    error: error_write.as_raw_handle(),
                    ..std::mem::zeroed()
                },
                attributes: attributes.0.as_mut_ptr() as _,
            };
            let child = Self::launch(binary, NativeArguments::Quoted(arguments), &startup, true, Some(&block), None, 0x08000000)?;
            Ok((child, input_writer, stdout, stderr))
        }
    }


    pub fn verifies_member_image(&self, pid: u32, expected: &Path) -> io::Result<bool> {
        Ok(matches!(self.job_image(pid, &PinnedExecutable::open(expected)?)?, JobImage::Matches { .. }))
    }

    pub(crate) fn job_image(&self, pid: u32, expected: &PinnedExecutable) -> io::Result<JobImage> {
        // PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE lets us distinguish
        // an image-query failure caused by a terminated peer from a live mismatch.
        let raw = unsafe { OpenProcess(0x101000, 0, pid) };
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let process = unsafe { OwnedHandle::from_raw_handle(raw) };
        let result = self.query_member_image(&process, expected);
        match result {
            Ok(true) => match unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } {
                0 => Ok(JobImage::Matches { exited: true }),
                258 => Ok(JobImage::Matches { exited: false }),
                _ => Err(io::Error::last_os_error()),
            },
            Ok(false) => Ok(JobImage::Mismatch),
            Err(_) if unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } == 0 => Ok(JobImage::Exited),
            Err(error) => Err(error),
        }
    }

    fn query_member_image(&self, process: &OwnedHandle, expected: &PinnedExecutable) -> io::Result<bool> {
        let mut member = 0;
        let mut units = vec![0u16; 32768];
        let mut length = units.len() as u32;
        unsafe {
            checked(IsProcessInJob(process.as_raw_handle(), self.job.as_raw_handle(), &mut member))?;
            if member == 0 {
                return Ok(false);
            }
            checked(QueryFullProcessImageNameW(process.as_raw_handle(), 0, units.as_mut_ptr(), &mut length))?;
        }
        let image = OsString::from_wide(&units[..length as usize]);
        expected.matches(Path::new(&image))
    }
    pub fn try_wait(&self) -> io::Result<Option<u32>> {
        match unsafe { WaitForSingleObject(self.process.as_raw_handle(), 0) } {
            0 => {
                let mut code = 0;
                unsafe {
                    checked(GetExitCodeProcess(self.process.as_raw_handle(), &mut code))?;
                }
                Ok(Some(code))
            }
            258 => Ok(None),
            _ => Err(io::Error::last_os_error()),
        }
    }
    pub fn terminate(&self) {
        unsafe {
            TerminateJobObject(self.job.as_raw_handle(), 1);
        }
    }
    pub fn wait_tree(&self) -> io::Result<()> {
        unsafe {
            checked(TerminateJobObject(self.job.as_raw_handle(), 1))?;
            loop {
                let mut accounting = Accounting::default();
                checked(QueryInformationJobObject(
                    self.job.as_raw_handle(),
                    1,
                    &mut accounting as *mut _ as _,
                    size_of::<Accounting>() as u32,
                    null_mut(),
                ))?;
                if accounting.active == 0 {
                    return Ok(());
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
    }
}

#[path = "local_console.rs"]
pub(crate) mod local_console;

impl Drop for NativeProcess {
    fn drop(&mut self) {
        let _ = self.wait_tree();
    }
}
