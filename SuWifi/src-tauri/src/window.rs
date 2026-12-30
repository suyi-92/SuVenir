use serde::Deserialize;
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use suwifi_core::{error::CoreError, setup::Result};
use tauri::{
    window::Color, Manager, PhysicalPosition, PhysicalRect, PhysicalSize, Theme, WebviewWindow,
};
use windows_sys::Win32::{
    Foundation::{E_INVALIDARG, HWND},
    Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR},
    UI::{
        Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW},
        WindowsAndMessaging::{SystemParametersInfoW, SPI_GETHIGHCONTRAST},
    },
};

const INITIAL_WIDTH: f64 = 1280.;
const INITIAL_HEIGHT: f64 = 820.;
const TITLEBAR_LOGICAL_HEIGHT: f64 = 32.;
const TITLEBAR_CONTROLS_LOGICAL_WIDTH: f64 = 132.;
const TITLEBAR_MIN_DRAG_LOGICAL_WIDTH: f64 = 64.;
const RESIZE_TOP_LOGICAL_BORDER: f64 = 8.;
static SHOWN: AtomicBool = AtomicBool::new(false);
static CLIENT_FRAME: AtomicBool = AtomicBool::new(false);
static CLOSE_HANDLER_READY: AtomicBool = AtomicBool::new(false);
static UI_OP_SEQ: AtomicU64 = AtomicU64::new(0);
static CHECK_QUEUED: AtomicBool = AtomicBool::new(false);
static REFIT: AtomicBool = AtomicBool::new(false);
static LAST_WORK_AREA: Mutex<Option<WorkArea>> = Mutex::new(None);
static FRAME_CACHE: Mutex<FrameCache> = Mutex::new(FrameCache::new());

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct FrameCache {
    theme: Option<(usize, Option<FrameTheme>)>,
    caption: Option<(usize, WindowFrameRequest)>,
    background: Option<(usize, Option<u32>)>,
}

impl FrameCache {
    const fn new() -> Self {
        Self {
            theme: None,
            caption: None,
            background: None,
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
struct WorkArea {
    size: PhysicalSize<u32>,
    scale: f64,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum FrameTheme {
    Light,
    Dark,
}

#[derive(Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowFrameRequest {
    theme: Option<FrameTheme>,
    background: Option<u32>,
    foreground: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EvalFailureCloseDecision {
    PreserveWindow,
    HideToTray,
}

pub fn decide_eval_failure_close(
    deploying: bool,
    tray_synced: bool,
    close_action: Option<crate::preferences::CloseAction>,
    _protect_close: bool,
) -> EvalFailureCloseDecision {
    // F-02: Once a live frontend document owns close handling, an eval failure means Rust lacks fresh
    // evidence that the current document is free of unsaved edits. Never destructively destroy on eval
    // failure; only non-destructively hide to tray when tray policy is synchronized and idle.
    if !deploying && tray_synced && close_action == Some(crate::preferences::CloseAction::Tray) {
        return EvalFailureCloseDecision::HideToTray;
    }
    EvalFailureCloseDecision::PreserveWindow
}

pub fn authorize(label: &str) -> Result<()> {
    if label == "main" {
        Ok(())
    } else {
        Err(CoreError::new("forbidden", "仅主窗口可以执行此操作。"))
    }
}

fn startup_frame(
    preset: &str,
    mode: &str,
    system_dark: bool,
    contrast: bool,
) -> WindowFrameRequest {
    let theme = match mode {
        "light" => Some(FrameTheme::Light),
        "dark" => Some(FrameTheme::Dark),
        _ => None,
    };
    let dark = theme.map_or(system_dark, |value| value == FrameTheme::Dark);
    let (background, foreground) = match (preset, dark) {
        ("pure", false) => (0xffffff, 0x0d1117),
        ("pure", true) => (0x08090b, 0xf3f5f7),
        ("silk", false) => (0xeaeef6, 0x141625),
        ("silk", true) => (0x0c0d16, 0xf2f3fa),
        ("botanical", false) => (0xe9e4d8, 0x1f241f),
        ("botanical", true) => (0x0e120f, 0xeff1ec),
        ("glass", false) => (0xf1f6fd, 0x0f172a),
        ("glass", true) => (0x0f131f, 0xf1f5ff),
        (_, false) => (0xece6db, 0x1c1917),
        (_, true) => (0x121110, 0xf3efe8),
    };
    WindowFrameRequest {
        theme,
        background: (!contrast).then_some(background),
        foreground: (!contrast).then_some(foreground),
    }
}

fn colorref(rgb: Option<u32>) -> Result<u32> {
    match rgb {
        None => Ok(u32::MAX),
        Some(c @ 0..=0xffffff) => Ok(c.swap_bytes() >> 8),
        _ => Err(CoreError::new("invalidColor", "窗口颜色必须为 24 位 RGB。")),
    }
}

fn should_update_theme(
    previous: Option<(usize, Option<FrameTheme>)>,
    hwnd: usize,
    next: Option<FrameTheme>,
) -> bool {
    previous != Some((hwnd, next))
}

fn should_update_background(
    previous: Option<(usize, Option<u32>)>,
    hwnd: usize,
    next: Option<u32>,
) -> bool {
    previous != Some((hwnd, next))
}

fn cached_caption_for(
    cached: Option<(usize, WindowFrameRequest)>,
    hwnd: usize,
) -> Option<WindowFrameRequest> {
    cached.and_then(|(cached_hwnd, req)| (cached_hwnd == hwnd).then_some(req))
}

fn caption_colors(req: WindowFrameRequest) -> Result<[(u32, u32); 2]> {
    Ok([
        (DWMWA_CAPTION_COLOR as u32, colorref(req.background)?),
        (DWMWA_TEXT_COLOR as u32, colorref(req.foreground)?),
    ])
}

fn run_apply_frame(
    hwnd_key: usize,
    req: WindowFrameRequest,
    mut read_cache: impl FnMut() -> FrameCache,
    mut update_cache: impl FnMut(fn(&mut FrameCache, usize, WindowFrameRequest)),
    set_theme_fn: impl FnOnce(Option<FrameTheme>) -> Result<()>,
    set_caption_fn: impl FnOnce([(u32, u32); 2]) -> Result<()>,
    set_bg_fn: impl FnOnce(Option<u32>) -> Result<()>,
) -> Result<()> {
    let colors = caption_colors(req)?;
    if should_update_theme(read_cache().theme, hwnd_key, req.theme) {
        set_theme_fn(req.theme)?;
        update_cache(|cache, hwnd, frame| cache.theme = Some((hwnd, frame.theme)));
    }
    set_caption_fn(colors)?;
    update_cache(|cache, hwnd, frame| cache.caption = Some((hwnd, frame)));
    if should_update_background(read_cache().background, hwnd_key, req.background) {
        set_bg_fn(req.background)?;
        update_cache(|cache, hwnd, frame| cache.background = Some((hwnd, frame.background)));
    }
    Ok(())
}

pub fn apply_frame(window: &WebviewWindow, req: WindowFrameRequest) -> Result<()> {
    let error = |e: tauri::Error| CoreError::new("window", e.to_string());
    let hwnd = window.hwnd().map_err(error)?;
    let hwnd_key = hwnd.0 as usize;
    run_apply_frame(
        hwnd_key,
        req,
        || *FRAME_CACHE.lock().unwrap(),
        |mutate| mutate(&mut FRAME_CACHE.lock().unwrap(), hwnd_key, req),
        |theme| {
            window
                .set_theme(theme.map(|value| match value {
                    FrameTheme::Light => Theme::Light,
                    FrameTheme::Dark => Theme::Dark,
                }))
                .map_err(error)
        },
        |colors| set_caption(hwnd.0, colors),
        |bg| {
            let background = bg.map(|c| Color((c >> 16) as u8, (c >> 8) as u8, c as u8, 255));
            window.set_background_color(background).map_err(error)
        },
    )
}

fn set_caption(hwnd: HWND, colors: [(u32, u32); 2]) -> Result<()> {
    for (attr, value) in colors {
        let status = unsafe {
            DwmSetWindowAttribute(
                hwnd,
                attr,
                (&raw const value).cast(),
                size_of::<u32>() as u32,
            )
        };
        if status < 0 && status != E_INVALIDARG {
            return Err(CoreError::new(
                "window",
                format!("设置标题栏颜色失败 ({status:#x})"),
            ));
        }
    }
    Ok(())
}

fn run_reapply_caption(
    hwnd_key: usize,
    read_caption: impl FnOnce() -> Option<(usize, WindowFrameRequest)>,
    set_caption_fn: impl FnOnce([(u32, u32); 2]) -> Result<()>,
) {
    let cached = read_caption();
    if let Some(req) = cached_caption_for(cached, hwnd_key) {
        let _ = caption_colors(req).and_then(set_caption_fn);
    }
}

pub fn reapply_caption(main: &WebviewWindow) {
    if let Ok(hwnd) = main.hwnd() {
        run_reapply_caption(
            hwnd.0 as usize,
            || FRAME_CACHE.lock().unwrap().caption,
            |colors| set_caption(hwnd.0, colors),
        );
    }
}

pub fn restore(main: &WebviewWindow) {
    if !main.is_visible().unwrap_or(true) {
        let _ = main.show();
    }
    if main.is_minimized().unwrap_or(false) {
        let _ = main.unminimize();
    }
    let _ = main.set_focus();
    reapply_caption(main);
}

pub fn mark_client_frame() {
    CLIENT_FRAME.store(true, Ordering::Release);
}

pub fn mark_close_handler_ready() {
    CLOSE_HANDLER_READY.store(true, Ordering::Release);
}

pub fn reset_close_handler_ready() {
    CLOSE_HANDLER_READY.store(false, Ordering::Release);
}

pub fn is_close_handler_ready() -> bool {
    CLOSE_HANDLER_READY.load(Ordering::Acquire)
}

pub fn next_ui_op_id() -> u64 {
    UI_OP_SEQ.fetch_add(1, Ordering::Relaxed) + 1
}

fn should_apply_startup_preferences(shown: bool, client_frame: bool) -> bool {
    !shown && !client_frame
}

pub fn show_when_ready(window: &WebviewWindow) {
    if !SHOWN.swap(true, Ordering::AcqRel) && window.show().is_err() {
        SHOWN.store(false, Ordering::Release);
    }
}

// Tauri embeds only the largest ICO frame for the window. Use the native caption size.
pub fn caption_icon(scale: f64) -> Option<tauri::image::Image<'static>> {
    let icons =
        ico::IconDir::read(std::io::Cursor::new(include_bytes!("../icons/icon.ico"))).ok()?;
    let size = (16. * scale).round() as u32;
    let entry = icons
        .entries()
        .iter()
        .min_by_key(|icon| icon.width().abs_diff(size))?;
    let image = entry.decode().ok()?;
    Some(tauri::image::Image::new_owned(
        image.rgba_data().to_vec(),
        image.width(),
        image.height(),
    ))
}

pub fn setup(window: &WebviewWindow) -> tauri::Result<()> {
    let dark = matches!(window.theme(), Ok(Theme::Dark));
    let mut hc = HIGHCONTRASTW {
        cbSize: size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    let contrast = unsafe {
        SystemParametersInfoW(SPI_GETHIGHCONTRAST, hc.cbSize, (&raw mut hc).cast(), 0) != 0
    } && hc.dwFlags & HCF_HIGHCONTRASTON != 0;
    let _ = apply_frame(window, startup_frame("paper", "system", dark, contrast));
    if let Some(icon) = caption_icon(window.scale_factor()?) {
        let _ = window.set_icon(icon);
    }
    fit(window, true, true)?;
    let main = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1500)).await;
        show_when_ready(&main);
    });
    let main = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(Some(prefs)) = crate::preferences::read() {
            let frame = startup_frame(&prefs.preset, &prefs.mode, dark, contrast);
            let app = main.app_handle().clone();
            let _ = app.run_on_main_thread(move || {
                if should_apply_startup_preferences(
                    SHOWN.load(Ordering::Acquire),
                    CLIENT_FRAME.load(Ordering::Acquire),
                ) {
                    let _ = apply_frame(&main, frame);
                }
            });
        }
    });
    Ok(())
}

fn dimensions(
    work: u32,
    frame: u32,
    scale: f64,
    initial: f64,
    minimum: f64,
    current: Option<u32>,
) -> (u32, u32) {
    let available = work.saturating_sub(frame).max(1);
    let clamp = |logical: f64| ((logical * scale).round() as u32).clamp(1, available);
    let min = clamp(minimum);
    (
        current
            .unwrap_or_else(|| clamp(initial))
            .clamp(min, available),
        min,
    )
}

fn intersects(a: &PhysicalRect<i32, u32>, b: &PhysicalRect<i32, u32>) -> bool {
    let dx = i64::from(a.position.x) - i64::from(b.position.x);
    let dy = i64::from(a.position.y) - i64::from(b.position.y);
    dx < i64::from(b.size.width)
        && dx > -i64::from(a.size.width)
        && dy < i64::from(b.size.height)
        && dy > -i64::from(a.size.height)
}

fn merge_intervals(mut spans: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    spans.sort_unstable_by_key(|span| span.0);
    let mut merged: Vec<(i64, i64)> = Vec::with_capacity(spans.len());
    for (start, end) in spans {
        if end <= start {
            continue;
        }
        if let Some(last) = merged.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        merged.push((start, end));
    }
    merged
}

fn titlebar_accessible(
    rect: &PhysicalRect<i32, u32>,
    scale: f64,
    areas: &[PhysicalRect<i32, u32>],
) -> bool {
    if rect.size.width == 0 || rect.size.height == 0 || areas.is_empty() {
        return false;
    }
    let scale = scale.max(1.);
    let top_inset = ((RESIZE_TOP_LOGICAL_BORDER * scale).round() as i64)
        .min(i64::from(rect.size.height).saturating_sub(1));
    let bar_h =
        ((TITLEBAR_LOGICAL_HEIGHT * scale).round() as i64).clamp(1, i64::from(rect.size.height));
    let bar_top = i64::from(rect.position.y);
    let operable_top = bar_top + top_inset;
    let bar_bottom = bar_top + bar_h;
    let rect_left = i64::from(rect.position.x);
    let rect_right = rect_left + i64::from(rect.size.width);
    let controls_w = ((TITLEBAR_CONTROLS_LOGICAL_WIDTH * scale).round() as i64)
        .clamp(1, i64::from(rect.size.width));
    let controls_left = rect_right - controls_w;
    let drag_right = controls_left;
    let min_drag_w = ((TITLEBAR_MIN_DRAG_LOGICAL_WIDTH * scale).round() as i64)
        .clamp(1, (drag_right - rect_left).max(1));

    let spans = merge_intervals(
        areas
            .iter()
            .filter_map(|area| {
                let a_top = i64::from(area.position.y);
                let a_bottom = a_top + i64::from(area.size.height);
                (bar_top >= a_top && operable_top < a_bottom && bar_bottom <= a_bottom).then(|| {
                    let a_left = i64::from(area.position.x);
                    (a_left, a_left + i64::from(area.size.width))
                })
            })
            .collect(),
    );

    let has_drag = spans
        .iter()
        .any(|&(start, end)| drag_right.min(end) - rect_left.max(start) >= min_drag_w);
    let has_controls = spans
        .iter()
        .any(|&(start, end)| controls_left >= start && rect_right <= end);
    has_drag && has_controls
}

fn needs_clamp(
    outer_rect: &PhysicalRect<i32, u32>,
    client_rect: &PhysicalRect<i32, u32>,
    area: &PhysicalRect<i32, u32>,
    scale: f64,
    areas: &[PhysicalRect<i32, u32>],
) -> bool {
    outer_rect.size.width > area.size.width
        || outer_rect.size.height > area.size.height
        || !titlebar_accessible(client_rect, scale, areas)
}

fn needs_refit(previous: Option<WorkArea>, current: WorkArea, forced: bool) -> bool {
    forced || previous != Some(current)
}

fn fit(window: &WebviewWindow, initial: bool, scale_changed: bool) -> tauri::Result<()> {
    // Tao applies minimum constraints by resizing, which would undo maximization.
    if window.is_maximized()? || window.is_minimized()? {
        REFIT.store(true, Ordering::Release);
        return Ok(());
    }
    let Some(monitor) = window.current_monitor()?.or(window.primary_monitor()?) else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let outer = window.outer_size()?;
    let inner = window.inner_size()?;
    let rect = PhysicalRect {
        position: window.outer_position()?,
        size: outer,
    };
    let client_rect = PhysicalRect {
        position: window.inner_position().unwrap_or(rect.position),
        size: inner,
    };
    let monitors = window.available_monitors()?;
    let mut areas = Vec::with_capacity(monitors.len() + 1);
    areas.push(*area);
    for candidate in &monitors {
        let work_rect = *candidate.work_area();
        if !areas
            .iter()
            .any(|item| item.position == work_rect.position && item.size == work_rect.size)
        {
            areas.push(work_rect);
        }
    }
    let outside = !areas.iter().any(|candidate| intersects(&rect, candidate));
    let clamp = needs_clamp(&rect, &client_rect, area, scale, &areas);
    let work = WorkArea {
        size: area.size,
        scale,
    };
    if !needs_refit(
        *LAST_WORK_AREA.lock().unwrap(),
        work,
        initial || scale_changed || outside || clamp,
    ) {
        return Ok(());
    }
    let frame_x = outer.width.saturating_sub(inner.width);
    let frame_y = outer.height.saturating_sub(inner.height);
    let (width, min_width) = dimensions(
        area.size.width,
        frame_x,
        scale,
        INITIAL_WIDTH,
        920.,
        (!initial).then_some(inner.width),
    );
    let (height, min_height) = dimensions(
        area.size.height,
        frame_y,
        scale,
        INITIAL_HEIGHT,
        640.,
        (!initial).then_some(inner.height),
    );
    window.set_min_size(Some(PhysicalSize::new(min_width, min_height)))?;
    *LAST_WORK_AREA.lock().unwrap() = Some(work);
    let target = PhysicalSize::new(width, height);
    if target != inner {
        window.set_size(target)?;
    }
    if !initial && !outside && !clamp && target == inner {
        return Ok(());
    }
    let position = |current: i32, start: i32, space: u32| {
        if initial || outside {
            start + (space / 2) as i32
        } else {
            current.clamp(start, start + space as i32)
        }
    };
    let next = PhysicalPosition::new(
        position(
            rect.position.x,
            area.position.x,
            area.size.width.saturating_sub(width + frame_x),
        ),
        position(
            rect.position.y,
            area.position.y,
            area.size.height.saturating_sub(height + frame_y),
        ),
    );
    if next != rect.position {
        window.set_position(next)?;
    }
    Ok(())
}

pub fn pending_restore() -> bool {
    REFIT.load(Ordering::Acquire)
}

pub fn recheck(window: &tauri::Window, scale_changed: bool) {
    if scale_changed {
        REFIT.store(true, Ordering::Release);
    }
    if CHECK_QUEUED.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = window.app_handle().clone();
    // WM_DPICHANGED applies its suggested rectangle after delivering the event.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let _ = app.clone().run_on_main_thread(move || {
            CHECK_QUEUED.store(false, Ordering::Release);
            if let Some(main) = app.get_webview_window("main") {
                let _ = fit(&main, false, REFIT.swap(false, Ordering::AcqRel));
            }
        });
    });
}

#[cfg(test)]
#[path = "../../tests/native/desktop_window.rs"]
mod tests;
