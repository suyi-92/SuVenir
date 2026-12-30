use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
};

pub fn claim(name: &str) -> std::io::Result<Option<OwnedHandle>> {
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    let handle = unsafe { CreateEventW(std::ptr::null(), 0, 0, name.as_ptr()) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    let existing = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
    let event = unsafe { OwnedHandle::from_raw_handle(handle) };
    if existing {
        if unsafe { SetEvent(event.as_raw_handle()) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
        return Ok(None);
    }
    Ok(Some(event))
}

pub fn listen(event: OwnedHandle, main: tauri::WebviewWindow) {
    std::thread::spawn(move || {
        while unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0 {
            crate::window::restore(&main);
        }
    });
}
