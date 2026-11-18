use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tauri::{WebviewWindow, WindowEvent};
use windows::core::{implement, w, GUID, PCWSTR};
use windows::Win32::Foundation::{DISP_E_MEMBERNOTFOUND, DISP_E_UNKNOWNNAME, E_NOTIMPL, HWND};
use windows::Win32::System::Com::{
    IDispatch, IDispatch_Impl, ITypeInfo, DISPATCH_FLAGS, DISPATCH_METHOD, DISPPARAMS, EXCEPINFO,
};
use windows::Win32::System::Variant::{
    VariantClear, VARIANT, VARIANT_0, VARIANT_0_0, VARIANT_0_0_0, VT_DISPATCH, VT_I4,
};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

#[implement(IDispatch)]
struct TerminalFocus {
    source: isize,
    activation: Arc<AtomicU32>,
}

impl IDispatch_Impl for TerminalFocus_Impl {
    fn GetTypeInfoCount(&self) -> windows::core::Result<u32> {
        Ok(0)
    }

    fn GetTypeInfo(&self, _: u32, _: u32) -> windows::core::Result<ITypeInfo> {
        Err(E_NOTIMPL.into())
    }

    fn GetIDsOfNames(
        &self,
        _: *const GUID,
        name: *const PCWSTR,
        count: u32,
        _: u32,
        member: *mut i32,
    ) -> windows::core::Result<()> {
        if count != 1 || name.is_null() || member.is_null() {
            return Err(DISP_E_UNKNOWNNAME.into());
        }
        unsafe {
            let name = *name;
            if name.is_null() || !name.to_string()?.eq_ignore_ascii_case("Snapshot") {
                return Err(DISP_E_UNKNOWNNAME.into());
            }
            *member = 1;
        }
        Ok(())
    }

    fn Invoke(
        &self,
        member: i32,
        _: *const GUID,
        _: u32,
        flags: DISPATCH_FLAGS,
        params: *const DISPPARAMS,
        result: *mut VARIANT,
        _: *mut EXCEPINFO,
        _: *mut u32,
    ) -> windows::core::Result<()> {
        if member != 1
            || (flags.0 & DISPATCH_METHOD.0) == 0
            || params.is_null()
            || result.is_null()
            || unsafe { (*params).cArgs } != 0
        {
            return Err(DISP_E_MEMBERNOTFOUND.into());
        }
        // A synchronous renderer call must never call back into WebView2.
        // Compare the exact top-level HWND since tool windows have the same owner root.
        let generation = unsafe {
            if GetForegroundWindow() == HWND(self.source as *mut _) {
                (self.activation.load(Ordering::Relaxed) & i32::MAX as u32) as i32
            } else {
                -1
            }
        };
        unsafe {
            *result = VARIANT {
                Anonymous: VARIANT_0 {
                    Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                        vt: VT_I4,
                        Anonymous: VARIANT_0_0_0 { lVal: generation },
                        ..Default::default()
                    }),
                },
            };
        }
        Ok(())
    }
}

pub fn install(main: &WebviewWindow) -> tauri::Result<()> {
    let source = main.hwnd()?.0 as isize;
    let activation = Arc::new(AtomicU32::new(0));
    let focus_events = activation.clone();
    main.on_window_event(move |event| {
        if matches!(event, WindowEvent::Focused(false)) {
            focus_events.fetch_add(1, Ordering::Relaxed);
        }
    });
    main.with_webview(move |view| unsafe {
        let dispatch: IDispatch = TerminalFocus { source, activation }.into();
        let mut object = VARIANT {
            Anonymous: VARIANT_0 {
                Anonymous: ManuallyDrop::new(VARIANT_0_0 {
                    vt: VT_DISPATCH,
                    Anonymous: VARIANT_0_0_0 {
                        pdispVal: ManuallyDrop::new(Some(dispatch)),
                    },
                    ..Default::default()
                }),
            },
        };
        let installed = view.controller().CoreWebView2().and_then(|webview| {
            webview.AddHostObjectToScript(w!("sutermTerminalFocus"), &mut object)
        });
        let _ = VariantClear(&mut object);
        if let Err(error) = installed {
            eprintln!("无法初始化终端输入法窗口状态：{error}");
        }
    })
}
