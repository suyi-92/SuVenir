use webview2_com::{
    take_pwstr, ContextMenuRequestedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ContextMenuRequestedEventArgs, ICoreWebView2_11,
    },
};
use windows_core::{Interface, BOOL, PWSTR};

/// Keep Windows' own text editing commands and their selection/undo semantics.
/// The app supplies object menus via the DOM before WebView2 raises this event.
fn filter(args: &ICoreWebView2ContextMenuRequestedEventArgs) -> windows_core::Result<()> {
    unsafe {
        let mut editable = BOOL::default();
        let target = args.ContextMenuTarget()?;
        target.IsEditable(&mut editable)?;
        let mut selection = BOOL::default();
        target.HasSelection(&mut selection)?;
        if !editable.as_bool() && !selection.as_bool() {
            return args.SetHandled(true);
        }
        let items = args.MenuItems()?;
        let mut count = 0;
        items.Count(&mut count)?;
        for index in (0..count).rev() {
            let mut name = PWSTR::null();
            items.GetValueAtIndex(index)?.Name(&mut name)?;
            if !matches!(
                take_pwstr(name).as_str(),
                "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"
            ) {
                items.RemoveValueAtIndex(index)?;
            }
        }
        items.Count(&mut count)?;
        if count == 0 {
            args.SetHandled(true)?;
        }
        Ok(())
    }
}

pub fn install(window: &tauri::WebviewWindow) {
    if let Err(error) = window.with_webview(|view| unsafe {
        let register = || -> windows_core::Result<()> {
            let webview: ICoreWebView2_11 = view.controller().CoreWebView2()?.cast()?;
            let handler = ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    filter(&args)?;
                }
                Ok(())
            }));
            let mut token = 0;
            webview.add_ContextMenuRequested(&handler, &mut token)
        };
        if let Err(error) = register() {
            eprintln!("WebView2 编辑菜单初始化失败：{error}");
        }
    }) {
        eprintln!("无法设置窗口编辑菜单：{error}");
    }
}
