//! A Windows pseudoconsole with independent input/output pipes and a job-owned shell.
use super::*;

#[repr(C)]
#[derive(Clone, Copy)]
struct Coord {
    x: i16,
    y: i16,
}

#[link(name = "kernel32")]
extern "system" {
    fn CreatePseudoConsole(size: Coord, input: Handle, output: Handle, flags: u32, console: *mut isize) -> i32;
    fn ResizePseudoConsole(console: isize, size: Coord) -> i32;
    fn ClosePseudoConsole(console: isize);
}

fn check_hresult(result: i32) -> io::Result<()> {
    if result >= 0 { Ok(()) } else { Err(io::Error::other(format!("ConPTY HRESULT 0x{:08X}", result as u32))) }
}

pub(crate) struct PseudoConsole(isize);

impl PseudoConsole {
    pub(crate) fn open(cols: u16, rows: u16) -> io::Result<(Self, File, File)> {
        let (child_input, writer) = pipe()?;
        let (reader, child_output) = pipe()?;
        let mut handle = 0;
        unsafe {
            // ConPTY duplicates the pipe endpoints. The client receives only the console
            // attribute, with no inherited handles and no inherited-cursor query.
            checked(SetHandleInformation(writer.as_raw_handle(), 1, 0))?;
            checked(SetHandleInformation(child_output.as_raw_handle(), 1, 0))?;
            check_hresult(CreatePseudoConsole(
                Coord { x: cols as i16, y: rows as i16 },
                child_input.as_raw_handle(), child_output.as_raw_handle(), 0, &mut handle,
            ))?;
        }
        Ok((Self(handle), File::from(writer), reader))
    }

    pub(crate) fn spawn(
        &self,
        binary: &Path,
        arguments: NativeArguments<'_>,
        directory: &Path,
        environment: Option<&[(OsString, OsString)]>,
    ) -> io::Result<NativeProcess> {
        let mut attributes = AttributeList::with_attribute(0x20016, self.0 as _, size_of::<isize>())?;
        // If SuTerm is itself launched with redirected stdio, Windows otherwise
        // propagates those handles ahead of the attached pseudoconsole.
        let invalid = -1isize as Handle;
        let startup = StartupInfoEx {
            startup: StartupInfo {
                size: size_of::<StartupInfoEx>() as u32, flags: 0x100,
                input: invalid, output: invalid, error: invalid, ..unsafe { std::mem::zeroed() }
            },
            attributes: attributes.0.as_mut_ptr().cast(),
        };
        let block = environment.map(environment_block);
        NativeProcess::launch(binary, arguments, &startup, false, block.as_deref(), Some(directory), 0)
    }

    pub(crate) fn resize(&self, cols: u16, rows: u16) -> io::Result<()> {
        unsafe { check_hresult(ResizePseudoConsole(self.0, Coord { x: cols as i16, y: rows as i16 })) }
    }
}

impl Drop for PseudoConsole {
    fn drop(&mut self) { unsafe { ClosePseudoConsole(self.0); } }
}
