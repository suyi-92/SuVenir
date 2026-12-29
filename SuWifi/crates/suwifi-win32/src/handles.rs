use crate::{
    error::{check, NativeResult},
    wlan::loader::Api,
};
use std::{
    cell::Cell,
    ptr::{null, null_mut},
};
use windows_sys::Win32::Foundation::HANDLE;

pub(crate) struct WlanHandle {
    pub raw: HANDLE,
    pub api: Api,
    pub invalid: Cell<bool>,
}

impl WlanHandle {
    pub fn open() -> NativeResult<Self> {
        let api = Api::load()?;
        let mut raw = null_mut();
        check(unsafe { (api.open)(2, null(), &mut 0, &mut raw) })?;
        if raw.is_null() {
            return Err(6);
        }
        Ok(Self {
            raw,
            api,
            invalid: Cell::new(false),
        })
    }

    pub fn buffer<T>(
        &self,
        call: impl FnOnce(*mut *mut T) -> u32,
    ) -> NativeResult<WlanBuffer<'_, T>> {
        let mut raw = null_mut();
        check(call(&mut raw))?;
        if raw.is_null() {
            return Err(13);
        }
        Ok(WlanBuffer {
            raw,
            api: &self.api,
        })
    }
}

impl Drop for WlanHandle {
    fn drop(&mut self) {
        unsafe {
            (self.api.close)(self.raw, null());
        }
    }
}

pub(crate) struct WlanBuffer<'a, T> {
    pub raw: *mut T,
    api: &'a Api,
}
impl<T> Drop for WlanBuffer<'_, T> {
    fn drop(&mut self) {
        unsafe {
            (self.api.free)(self.raw.cast());
        }
    }
}

impl<T> WlanBuffer<'_, T> {
    // All three WLAN list structures have a two-DWORD prefix and a variable tail.
    pub unsafe fn rows<R>(&self) -> NativeResult<&[R]> {
        let count = unsafe { *self.raw.cast::<u32>() } as usize;
        if count > 65536 {
            return Err(13);
        }
        Ok(unsafe { std::slice::from_raw_parts(self.raw.byte_add(8).cast(), count) })
    }
}

pub(crate) struct NotificationGuard<'a> {
    pub handle: &'a WlanHandle,
    pub registered: bool,
}
impl Drop for NotificationGuard<'_> {
    fn drop(&mut self) {
        if self.registered {
            let code = unsafe {
                (self.handle.api.register)(self.handle.raw, 0, 0, None, null(), null(), &mut 0)
            };
            if code != 0 {
                self.handle.invalid.set(true);
            }
        }
    }
}
