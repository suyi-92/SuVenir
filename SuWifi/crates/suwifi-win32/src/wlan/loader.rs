use crate::error::NativeResult;
use std::{ffi::c_void, ptr::null_mut};
use windows_sys::{
    core::{w, GUID},
    Win32::{
        Foundation::{FreeLibrary, GetLastError, HANDLE, HMODULE},
        NetworkManagement::WiFi::*,
        System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32},
    },
};

struct Library(HMODULE);
impl Drop for Library {
    fn drop(&mut self) {
        unsafe {
            FreeLibrary(self.0);
        }
    }
}

type Reserved = *const c_void;
macro_rules! wlan_api {
    ($($field:ident => $name:ident($($arg:ty),*) -> $ret:ty),+ $(,)?) => {
        pub(crate) struct Api {
            _library: Option<Library>,
            $(pub $field: unsafe extern "system" fn($($arg),*) -> $ret,)+
        }
        impl Api {
            pub fn load() -> NativeResult<Self> {
                unsafe {
                    let module = LoadLibraryExW(w!("wlanapi.dll"), null_mut(), LOAD_LIBRARY_SEARCH_SYSTEM32);
                    if module.is_null() {
                        return Err(GetLastError());
                    }
                    let library = Library(module);
                    Ok(Self {
                        $($field: {
                            let name = concat!(stringify!($name), "\0");
                            let proc = GetProcAddress(module, name.as_ptr()).ok_or(127u32)?;
                            std::mem::transmute::<
                                unsafe extern "system" fn() -> isize,
                                unsafe extern "system" fn($($arg),*) -> $ret
                            >(proc)
                        },)+
                        _library: Some(library),
                    })
                }
            }
            #[cfg(test)]
            pub fn fake() -> Self {
                Self {
                    _library: None,
                    $($field: {
                        unsafe extern "system" fn unused($(_: $arg),*) -> $ret { Default::default() }
                        unused
                    },)+
                }
            }
        }
    }
}

wlan_api! {
    open => WlanOpenHandle(u32, Reserved, *mut u32, *mut HANDLE) -> u32,
    close => WlanCloseHandle(HANDLE, Reserved) -> u32,
    free => WlanFreeMemory(Reserved) -> (),
    interfaces => WlanEnumInterfaces(HANDLE, Reserved, *mut *mut WLAN_INTERFACE_INFO_LIST) -> u32,
    profiles => WlanGetProfileList(HANDLE, *const GUID, Reserved, *mut *mut WLAN_PROFILE_INFO_LIST) -> u32,
    profile => WlanGetProfile(HANDLE, *const GUID, *const u16, Reserved, *mut *mut u16, *mut u32, *mut u32) -> u32,
    set_profile => WlanSetProfile(HANDLE, *const GUID, u32, *const u16, *const u16, i32, Reserved, *mut u32) -> u32,
    delete_profile => WlanDeleteProfile(HANDLE, *const GUID, *const u16, Reserved) -> u32,
    networks => WlanGetAvailableNetworkList(HANDLE, *const GUID, u32, Reserved, *mut *mut WLAN_AVAILABLE_NETWORK_LIST) -> u32,
    register => WlanRegisterNotification(HANDLE, u32, i32, WLAN_NOTIFICATION_CALLBACK, Reserved, Reserved, *mut u32) -> u32,
    scan => WlanScan(HANDLE, *const GUID, *const DOT11_SSID, *const WLAN_RAW_DATA, Reserved) -> u32,
    connect => WlanConnect(HANDLE, *const GUID, *const WLAN_CONNECTION_PARAMETERS, Reserved) -> u32,
    query => WlanQueryInterface(HANDLE, *const GUID, i32, Reserved, *mut u32, *mut *mut c_void, *mut i32) -> u32,
}
