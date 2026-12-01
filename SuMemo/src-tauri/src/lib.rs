use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sumemo_core::SuMemoStore;
use sumemo_protocol::{
    AppSettings, CreateFolderInput, CreateItemInput, Folder, Item, NoteColor,
    OpenStickyInput, PatchStickyInput, PinLayer, RenameFolderInput, SearchHit, StateChangedEvent,
    StickyWidgetType, StickyWindowConfig, ThemeChangedEvent, UpdateItemInput, WorkspaceSnapshot,
};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, RunEvent, Size, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

const EVENT_STATE_CHANGED: &str = "sumemo://state-changed";
const EVENT_THEME_CHANGED: &str = "sumemo://theme-changed";
const COLLAPSED_STICKY_HEIGHT: f64 = 40.0;

#[derive(Clone, Copy, Debug)]
struct PassthroughHotspot {
    enabled: bool,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    interactive_now: bool,
}

impl Default for PassthroughHotspot {
    fn default() -> Self {
        Self {
            enabled: false,
            // Default fallback zone near top-right header controls until exact button rect arrives
            x: 212.0,
            y: 4.0,
            width: 34.0,
            height: 30.0,
            interactive_now: false,
        }
    }
}

struct AppState {
    store: Arc<SuMemoStore>,
    quitting: AtomicBool,
    tray: Mutex<Option<TrayIcon>>,
    passthrough_hotspots: Arc<Mutex<HashMap<String, PassthroughHotspot>>>,
}

#[derive(Default)]
struct PendingBounds {
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
}

fn default_db_path() -> PathBuf {
    if let Ok(custom) = std::env::var("SUMEMO_DB_PATH") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        return PathBuf::from(local_app_data)
            .join("SuMemo")
            .join("sumemo.db");
    }
    std::env::temp_dir().join("SuMemo").join("sumemo.db")
}

fn sticky_label(id: &str) -> String {
    format!("sticky-{id}")
}

fn emit_state_changed(
    app: &AppHandle,
    revision: u64,
    origin_window_id: Option<String>,
    reason: &str,
) {
    let _ = app.emit(
        EVENT_STATE_CHANGED,
        StateChangedEvent {
            revision,
            origin_window_id,
            reason: reason.to_string(),
        },
    );
}

fn cursor_inside_hotspot(window: &WebviewWindow, spot: &PassthroughHotspot, cx: i32, cy: i32) -> bool {
    let Ok(pos) = window.inner_position() else {
        return false;
    };
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let pad = 4.0;
    let left = pos.x + ((spot.x - pad) * scale).floor() as i32;
    let top = pos.y + ((spot.y - pad) * scale).floor() as i32;
    let right = pos.x + ((spot.x + spot.width + pad) * scale).ceil() as i32;
    let bottom = pos.y + ((spot.y + spot.height + pad) * scale).ceil() as i32;
    cx >= left && cx <= right && cy >= top && cy <= bottom
}

fn sync_sticky_cursor_passthrough(
    app: &AppHandle,
    window: &WebviewWindow,
    sticky_id: &str,
    click_through: bool,
) {
    let Some(state) = app.try_state::<AppState>() else {
        let _ = window.set_ignore_cursor_events(click_through);
        return;
    };
    let Ok(mut map) = state.passthrough_hotspots.lock() else {
        let _ = window.set_ignore_cursor_events(click_through);
        return;
    };
    let entry = map.entry(sticky_id.to_string()).or_default();
    entry.enabled = click_through;
    if !click_through {
        entry.interactive_now = false;
        let _ = window.set_ignore_cursor_events(false);
        return;
    }
    let inside_now = sumemo_win32::cursor_screen_pos_and_lbutton()
        .map(|(cx, cy, _)| cursor_inside_hotspot(window, entry, cx, cy))
        .unwrap_or(false);
    entry.interactive_now = inside_now;
    let _ = window.set_ignore_cursor_events(!inside_now);
}

#[cfg(windows)]
fn apply_native_sticky_props(app: &AppHandle, window: &WebviewWindow, cfg: &StickyWindowConfig) {
    if let Ok(hwnd) = window.hwnd() {
        let raw = hwnd.0 as isize;
        let _ = sumemo_win32::apply_pin_layer(raw, cfg.pin_layer);
    }
    // Background transparency is rendered per-pixel via WebView2 `.transparent(true)` + CSS `--sm-bg-alpha`
    // so text, icons, and checkboxes remain 100% crisp and opaque at every background opacity level.
    sync_sticky_cursor_passthrough(app, window, &cfg.id, cfg.click_through);
}

#[cfg(not(windows))]
fn apply_native_sticky_props(app: &AppHandle, window: &WebviewWindow, cfg: &StickyWindowConfig) {
    let _ = window.set_always_on_top(cfg.pin_layer == PinLayer::AlwaysOnTop);
    sync_sticky_cursor_passthrough(app, window, &cfg.id, cfg.click_through);
}

fn reveal_window_safely(window: &WebviewWindow, focus: bool) {
    let _ = window.unminimize();
    let _ = window.show();
    if focus {
        let _ = window.set_focus();
    }
}

/// IMPORTANT (Windows WebView2):
/// Never call this from a synchronous `#[tauri::command]` or UI thread callback directly;
/// always execute from an `async fn` command or `tauri::async_runtime::spawn` so creating
/// a new WebView2 window cannot deadlock the Windows message pump.
fn open_or_sync_sticky_window(
    app: &AppHandle,
    store: Arc<SuMemoStore>,
    cfg: &StickyWindowConfig,
    focus: bool,
) -> Result<(), String> {
    let label = sticky_label(&cfg.id);
    if let Some(existing) = app.get_webview_window(&label) {
        let target_h = if cfg.collapsed {
            COLLAPSED_STICKY_HEIGHT
        } else {
            cfg.height
        };
        let _ = existing.set_size(Size::Logical(LogicalSize::new(cfg.width, target_h)));
        apply_native_sticky_props(app, &existing, cfg);
        if cfg.visible {
            reveal_window_safely(
                &existing,
                focus && !cfg.click_through && cfg.pin_layer != PinLayer::DesktopEmbed,
            );
        } else {
            let _ = existing.hide();
        }
        return Ok(());
    }

    if !cfg.visible {
        return Ok(());
    }

    let target_h = if cfg.collapsed {
        COLLAPSED_STICKY_HEIGHT
    } else {
        cfg.height
    };
    let url = format!("sticky.html?windowId={}", cfg.id);

    // Resolve initial position: negative coords mean "dock cleanly on right side of primary work area"
    let (init_x, init_y, init_w, init_h) = if cfg.x < 0.0 || cfg.y < 0.0 {
        if let Some(mon) = app
            .get_webview_window("main")
            .and_then(|m| m.current_monitor().ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten())
        {
            let scale = mon.scale_factor().max(0.5);
            let work = mon.work_area();
            let wx = work.position.x as f64 / scale;
            let wy = work.position.y as f64 / scale;
            let ww = work.size.width as f64 / scale;
            let wh = work.size.height as f64 / scale;
            let w = cfg.width.min((ww - 40.0).max(260.0));
            let h = target_h.min((wh - 64.0).max(320.0));
            let x = (wx + ww - w - 24.0).max(wx + 16.0);
            let y = wy + ((wh - h) * 0.42).max(24.0);
            (x, y, w, h)
        } else {
            (160.0, 96.0, cfg.width, target_h)
        }
    } else {
        (cfg.x, cfg.y, cfg.width, target_h)
    };

    // Start hidden and reveal once StickyApp mounts (with a 450ms fallback reveal) to prevent white flash.
    // `.transparent(true)` + `.shadow(false)` enables true per-pixel alpha so background can go 0%–100%
    // transparent while keeping text 100% opaque without rectangular Win32 shadow artifacts.
    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title(&cfg.title)
        .inner_size(init_w, init_h)
        .min_inner_size(240.0, COLLAPSED_STICKY_HEIGHT)
        .position(init_x, init_y)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(true)
        .skip_taskbar(true)
        .always_on_top(cfg.pin_layer == PinLayer::AlwaysOnTop)
        .visible(false)
        .build()
        .map_err(|e| format!("Failed to create sticky window {label}: {e}"))?;

    let _ = win.set_position(Position::Logical(LogicalPosition::new(init_x, init_y)));
    apply_native_sticky_props(app, &win, cfg);

    // Fallback reveal in case frontend ready call is delayed.
    let reveal_handle = app.clone();
    let reveal_label = label.clone();
    let should_focus = focus && !cfg.click_through && cfg.pin_layer != PinLayer::DesktopEmbed;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(450)).await;
        if let Some(w) = reveal_handle.get_webview_window(&reveal_label) {
            if !w.is_visible().unwrap_or(false) {
                reveal_window_safely(&w, should_focus);
            }
        }
    });

    // Debounced position/size persistence so dragging stays 60fps without blocking SQLite.
    let sticky_id = cfg.id.clone();
    let app_handle = app.clone();
    let win_for_events = win.clone();
    let save_seq = Arc::new(AtomicU64::new(0));
    let pending_bounds = Arc::new(Mutex::new(PendingBounds::default()));

    win.on_window_event(move |event| match event {
        WindowEvent::Moved(pos) => {
            if let Ok(scale) = win_for_events.scale_factor() {
                let lx = pos.x as f64 / scale.max(0.5);
                let ly = pos.y as f64 / scale.max(0.5);
                if let Ok(mut b) = pending_bounds.lock() {
                    b.x = Some(lx);
                    b.y = Some(ly);
                }
                let seq = save_seq.fetch_add(1, Ordering::SeqCst) + 1;
                let seq_ref = Arc::clone(&save_seq);
                let bounds_ref = Arc::clone(&pending_bounds);
                let store_ref = Arc::clone(&store);
                let id_ref = sticky_id.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_millis(280)).await;
                    if seq_ref.load(Ordering::SeqCst) != seq {
                        return;
                    }
                    let (x, y, width, height) = match bounds_ref.lock() {
                        Ok(mut b) => (b.x.take(), b.y.take(), b.width.take(), b.height.take()),
                        Err(_) => return,
                    };
                    let _ = store_ref.patch_sticky_window(PatchStickyInput {
                        id: id_ref.clone(),
                        title: None,
                        color_token: None,
                        x,
                        y,
                        width,
                        height,
                        monitor_id: None,
                        pin_layer: None,
                        click_through: None,
                        edge_dock: None,
                        opacity: None,
                        collapsed: None,
                        visible: None,
                        tabs_json: None,
                        origin_window_id: Some(sticky_label(&id_ref)),
                    });
                });
            }
        }
        WindowEvent::Resized(size) => {
            if size.width > 0 && size.height > 0 {
                if let Ok(scale) = win_for_events.scale_factor() {
                    let lw = size.width as f64 / scale.max(0.5);
                    let lh = size.height as f64 / scale.max(0.5);
                    if lh >= 100.0 {
                        if let Ok(mut b) = pending_bounds.lock() {
                            b.width = Some(lw);
                            b.height = Some(lh);
                        }
                        let seq = save_seq.fetch_add(1, Ordering::SeqCst) + 1;
                        let seq_ref = Arc::clone(&save_seq);
                        let bounds_ref = Arc::clone(&pending_bounds);
                        let store_ref = Arc::clone(&store);
                        let id_ref = sticky_id.clone();
                        tauri::async_runtime::spawn(async move {
                            tokio::time::sleep(Duration::from_millis(280)).await;
                            if seq_ref.load(Ordering::SeqCst) != seq {
                                return;
                            }
                            let (x, y, width, height) = match bounds_ref.lock() {
                                Ok(mut b) => {
                                    (b.x.take(), b.y.take(), b.width.take(), b.height.take())
                                }
                                Err(_) => return,
                            };
                            let _ = store_ref.patch_sticky_window(PatchStickyInput {
                                id: id_ref.clone(),
                                title: None,
                                color_token: None,
                                x,
                                y,
                                width,
                                height,
                                monitor_id: None,
                                pin_layer: None,
                                click_through: None,
                                edge_dock: None,
                                opacity: None,
                                collapsed: None,
                                visible: None,
                                tabs_json: None,
                                origin_window_id: Some(sticky_label(&id_ref)),
                            });
                        });
                    }
                }
            }
        }
        WindowEvent::Destroyed => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                if let Ok(mut map) = state.passthrough_hotspots.lock() {
                    map.remove(&sticky_id);
                }
            }
            let store_ref = Arc::clone(&store);
            let id_ref = sticky_id.clone();
            let app_ref = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok((_, rev)) = store_ref.patch_sticky_window(PatchStickyInput {
                    id: id_ref.clone(),
                    title: None,
                    color_token: None,
                    x: None,
                    y: None,
                    width: None,
                    height: None,
                    monitor_id: None,
                    pin_layer: None,
                    click_through: None,
                    edge_dock: None,
                    opacity: None,
                    collapsed: None,
                    visible: Some(false),
                    tabs_json: None,
                    origin_window_id: Some(sticky_label(&id_ref)),
                }) {
                    emit_state_changed(
                        &app_ref,
                        rev,
                        Some(sticky_label(&id_ref)),
                        "sticky_closed",
                    );
                }
            });
        }
        _ => {}
    });

    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        reveal_window_safely(&main, true);
        #[cfg(windows)]
        if let Ok(hwnd) = main.hwnd() {
            sumemo_win32::bring_hwnd_to_foreground(hwnd.0 as isize);
        }
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if main.is_visible().unwrap_or(false) && main.is_focused().unwrap_or(false) {
            let _ = main.hide();
        } else {
            show_main_window(app);
        }
    }
}

fn spawn_quick_sticky_note_async(app: AppHandle, store: Arc<SuMemoStore>) {
    tauri::async_runtime::spawn(async move {
        let created_item = store.create_item(CreateItemInput {
            kind: Some(sumemo_protocol::ItemKind::Note),
            title: String::new(),
            content_md: Some(String::new()),
            folder_id: Some("inbox".to_string()),
            color_token: Some(NoteColor::Amber),
            origin_window_id: Some("system".to_string()),
            ..Default::default()
        });
        if let Ok((item, _)) = created_item {
            if let Ok((cfg, rev)) = store.upsert_sticky_window(OpenStickyInput {
                id: None,
                widget_type: StickyWidgetType::Note,
                target_item_id: Some(item.id),
                target_folder_id: None,
                title: Some("便签贴".to_string()),
                color_token: Some(NoteColor::Amber),
                x: None,
                y: None,
                width: Some(330.0),
                height: Some(400.0),
                pin_layer: None,
                opacity: Some(0.90),
                tabs_json: None,
                origin_window_id: Some("system".to_string()),
            }) {
                let _ = open_or_sync_sticky_window(&app, store, &cfg, true);
                emit_state_changed(&app, rev, Some("system".to_string()), "quick_sticky_opened");
            }
        }
    });
}

fn spawn_board_sticky_async(app: AppHandle, store: Arc<SuMemoStore>) {
    tauri::async_runtime::spawn(async move {
        if let Ok((cfg, rev)) = store.upsert_sticky_window(OpenStickyInput {
            id: Some("sticky_board_main".to_string()),
            widget_type: StickyWidgetType::Board,
            target_item_id: None,
            target_folder_id: None,
            title: Some("SuMemo 多标签大贴条".to_string()),
            color_token: Some(NoteColor::Default),
            x: None,
            y: None,
            width: Some(380.0),
            height: Some(680.0),
            pin_layer: None,
            opacity: Some(0.90),
            tabs_json: None,
            origin_window_id: Some("system".to_string()),
        }) {
            let _ = open_or_sync_sticky_window(&app, store, &cfg, true);
            emit_state_changed(&app, rev, Some("system".to_string()), "board_sticky_opened");
        }
    });
}

#[tauri::command]
async fn sumemo_window_ready(window: WebviewWindow) {
    let label = window.label().to_string();
    let focus = label == "main" || label.starts_with("sticky-");
    reveal_window_safely(&window, focus);
}

#[tauri::command]
async fn sumemo_start_dragging(window: Window) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|e| format!("start_dragging failed: {e}"))
}

#[tauri::command]
async fn sumemo_minimize_window(window: Window) -> Result<(), String> {
    window
        .minimize()
        .map_err(|e| format!("minimize failed: {e}"))
}

#[tauri::command]
async fn sumemo_toggle_maximize(window: Window) -> Result<bool, String> {
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        window
            .unmaximize()
            .map_err(|e| format!("unmaximize failed: {e}"))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| format!("maximize failed: {e}"))?;
        Ok(true)
    }
}

#[tauri::command]
async fn sumemo_close_window(app: AppHandle, state: State<'_, AppState>, window: Window) -> Result<(), String> {
    if window.label() == "main" {
        let close_to_tray = state
            .store
            .get_settings()
            .map(|s| s.close_to_tray)
            .unwrap_or(true);
        if close_to_tray {
            let _ = window.hide();
        } else {
            state.quitting.store(true, Ordering::SeqCst);
            app.exit(0);
        }
        return Ok(());
    }
    window
        .close()
        .map_err(|e| format!("close failed: {e}"))
}

#[tauri::command]
fn sumemo_snapshot(state: State<'_, AppState>) -> Result<WorkspaceSnapshot, String> {
    state.store.snapshot()
}

#[tauri::command]
fn sumemo_create_item(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateItemInput,
) -> Result<Item, String> {
    let origin = input.origin_window_id.clone();
    let (item, rev) = state.store.create_item(input)?;
    emit_state_changed(&app, rev, origin, "item_created");
    Ok(item)
}

#[tauri::command]
fn sumemo_update_item(
    app: AppHandle,
    state: State<'_, AppState>,
    input: UpdateItemInput,
) -> Result<Item, String> {
    let origin = input.origin_window_id.clone();
    let (item, rev) = state.store.update_item(input)?;
    emit_state_changed(&app, rev, origin, "item_updated");
    Ok(item)
}

#[tauri::command]
fn sumemo_trash_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let rev = state.store.trash_item(&id)?;
    emit_state_changed(&app, rev, origin_window_id, "item_trashed");
    Ok(())
}

#[tauri::command]
fn sumemo_restore_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let rev = state.store.restore_item(&id)?;
    emit_state_changed(&app, rev, origin_window_id, "item_restored");
    Ok(())
}

#[tauri::command]
fn sumemo_purge_item(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let rev = state.store.purge_item(&id)?;
    emit_state_changed(&app, rev, origin_window_id, "item_purged");
    Ok(())
}

#[tauri::command]
fn sumemo_empty_trash(
    app: AppHandle,
    state: State<'_, AppState>,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let rev = state.store.empty_trash()?;
    emit_state_changed(&app, rev, origin_window_id, "trash_emptied");
    Ok(())
}

#[tauri::command]
fn sumemo_create_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateFolderInput,
) -> Result<Folder, String> {
    let origin = input.origin_window_id.clone();
    let (folder, rev) = state.store.create_folder(input)?;
    emit_state_changed(&app, rev, origin, "folder_created");
    Ok(folder)
}

#[tauri::command]
fn sumemo_rename_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    input: RenameFolderInput,
) -> Result<Folder, String> {
    let origin = input.origin_window_id.clone();
    let (folder, rev) = state.store.rename_folder(input)?;
    emit_state_changed(&app, rev, origin, "folder_renamed");
    Ok(folder)
}

#[tauri::command]
fn sumemo_delete_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let rev = state.store.delete_folder(&id)?;
    emit_state_changed(&app, rev, origin_window_id, "folder_deleted");
    Ok(())
}

#[tauri::command]
fn sumemo_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, String> {
    state.store.search(&query, limit.unwrap_or(30))
}

#[tauri::command]
async fn sumemo_open_sticky(
    app: AppHandle,
    state: State<'_, AppState>,
    input: OpenStickyInput,
) -> Result<StickyWindowConfig, String> {
    let origin = input.origin_window_id.clone();
    let (cfg, rev) = state.store.upsert_sticky_window(input)?;
    open_or_sync_sticky_window(&app, Arc::clone(&state.store), &cfg, true)?;
    emit_state_changed(&app, rev, origin, "sticky_opened");
    Ok(cfg)
}

#[tauri::command]
async fn sumemo_patch_sticky(
    app: AppHandle,
    state: State<'_, AppState>,
    patch: PatchStickyInput,
) -> Result<StickyWindowConfig, String> {
    let origin = patch.origin_window_id.clone();
    let just_unlocked = patch.click_through == Some(false);
    if just_unlocked {
        if let Ok(mut map) = state.passthrough_hotspots.lock() {
            let entry = map.entry(patch.id.clone()).or_default();
            entry.enabled = false;
            entry.interactive_now = false;
        }
        if let Some(win) = app.get_webview_window(&sticky_label(&patch.id)) {
            let _ = win.set_ignore_cursor_events(false);
        }
    }
    let (cfg, rev) = state.store.patch_sticky_window(patch)?;
    open_or_sync_sticky_window(&app, Arc::clone(&state.store), &cfg, just_unlocked)?;
    emit_state_changed(&app, rev, origin, "sticky_patched");
    Ok(cfg)
}

#[tauri::command]
async fn sumemo_close_sticky(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    remove_record: Option<bool>,
    origin_window_id: Option<String>,
) -> Result<(), String> {
    let label = sticky_label(&id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    let rev = if remove_record.unwrap_or(false) {
        state.store.delete_sticky_window(&id)?
    } else {
        state
            .store
            .patch_sticky_window(PatchStickyInput {
                id,
                title: None,
                color_token: None,
                x: None,
                y: None,
                width: None,
                height: None,
                monitor_id: None,
                pin_layer: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                collapsed: None,
                visible: Some(false),
                tabs_json: None,
                origin_window_id: origin_window_id.clone(),
            })?
            .1
    };
    emit_state_changed(&app, rev, origin_window_id, "sticky_closed");
    Ok(())
}

#[tauri::command]
async fn sumemo_show_all_stickies(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let windows = state.store.list_sticky_windows()?;
    for cfg in windows {
        let (updated, _) = state.store.patch_sticky_window(PatchStickyInput {
            id: cfg.id.clone(),
            title: None,
            color_token: None,
            x: None,
            y: None,
            width: None,
            height: None,
            monitor_id: None,
            pin_layer: None,
            click_through: None,
            edge_dock: None,
            opacity: None,
            collapsed: None,
            visible: Some(true),
            tabs_json: None,
            origin_window_id: Some("system".to_string()),
        })?;
        open_or_sync_sticky_window(&app, Arc::clone(&state.store), &updated, false)?;
    }
    emit_state_changed(
        &app,
        state.store.current_revision(),
        Some("system".to_string()),
        "stickies_shown",
    );
    Ok(())
}

#[tauri::command]
fn sumemo_set_passthrough_hotspot(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if width <= 0.0 || height <= 0.0 {
        return Ok(());
    }
    if let Ok(mut map) = state.passthrough_hotspots.lock() {
        let entry = map.entry(id.clone()).or_default();
        entry.x = x;
        entry.y = y;
        entry.width = width;
        entry.height = height;
        if entry.enabled {
            if let Some(win) = app.get_webview_window(&sticky_label(&id)) {
                let inside = sumemo_win32::cursor_screen_pos_and_lbutton()
                    .map(|(cx, cy, _)| cursor_inside_hotspot(&win, entry, cx, cy))
                    .unwrap_or(false);
                if inside != entry.interactive_now {
                    entry.interactive_now = inside;
                    let _ = win.set_ignore_cursor_events(!inside);
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn sumemo_unlock_all_click_through(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let (windows, rev) = state.store.unlock_all_click_through()?;
    for cfg in windows {
        if let Some(win) = app.get_webview_window(&sticky_label(&cfg.id)) {
            apply_native_sticky_props(&app, &win, &cfg);
        }
    }
    emit_state_changed(
        &app,
        rev,
        Some("system".to_string()),
        "click_through_unlocked",
    );
    Ok(())
}

#[tauri::command]
fn sumemo_update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
    origin_window_id: Option<String>,
) -> Result<AppSettings, String> {
    let (saved, rev) = state.store.update_settings(settings)?;
    let _ = app.emit(
        EVENT_THEME_CHANGED,
        ThemeChangedEvent {
            theme_preset: saved.theme_preset.clone(),
            theme_mode: saved.theme_mode.clone(),
            origin_window_id: origin_window_id.clone(),
        },
    );
    emit_state_changed(&app, rev, origin_window_id, "settings_updated");
    Ok(saved)
}

#[tauri::command]
async fn sumemo_show_main_window(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn sumemo_storage_path(state: State<'_, AppState>) -> String {
    state
        .store
        .db_path()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| default_db_path().display().to_string())
}

#[tauri::command]
fn sumemo_open_storage_dir(state: State<'_, AppState>) -> Result<(), String> {
    let target = state
        .store
        .db_path()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(default_db_path);
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", target.display()))
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {e}"))?;
    }
    Ok(())
}

fn setup_tray(app: &AppHandle, store: Arc<SuMemoStore>) -> Result<TrayIcon, String> {
    let open_main = MenuItem::with_id(app, "open_main", "打开 SuMemo 工作台", true, None::<&str>)
        .map_err(|e| format!("Tray menu item error: {e}"))?;
    let new_sticky = MenuItem::with_id(
        app,
        "new_sticky",
        "新建单张桌面便签 (Alt+N)",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Tray menu item error: {e}"))?;
    let open_board = MenuItem::with_id(
        app,
        "open_board",
        "打开多标签大贴条",
        true,
        None::<&str>,
    )
    .map_err(|e| format!("Tray menu item error: {e}"))?;
    let show_stickies = MenuItem::with_id(app, "show_stickies", "显示全部桌面贴片", true, None::<&str>)
        .map_err(|e| format!("Tray menu item error: {e}"))?;
    let unlock_click =
        MenuItem::with_id(app, "unlock_click", "解除全部鼠标穿透", true, None::<&str>)
            .map_err(|e| format!("Tray menu item error: {e}"))?;
    let sep =
        PredefinedMenuItem::separator(app).map_err(|e| format!("Tray separator error: {e}"))?;
    let quit = MenuItem::with_id(app, "quit", "退出 SuMemo", true, None::<&str>)
        .map_err(|e| format!("Tray menu item error: {e}"))?;

    let menu = Menu::with_items(
        app,
        &[&open_main, &new_sticky, &open_board, &show_stickies, &unlock_click, &sep, &quit],
    )
    .map_err(|e| format!("Tray menu build error: {e}"))?;

    let tray_icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
        .map_err(|e| format!("Failed to decode tray icon PNG: {e}"))?;

    let store_menu = Arc::clone(&store);
    TrayIconBuilder::with_id("sumemo-tray")
        .icon(tray_icon)
        .tooltip("SuMemo — 桌面便签与待办工作台")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "open_main" => show_main_window(app),
            "new_sticky" => spawn_quick_sticky_note_async(app.clone(), Arc::clone(&store_menu)),
            "open_board" => spawn_board_sticky_async(app.clone(), Arc::clone(&store_menu)),
            "show_stickies" => {
                let app_clone = app.clone();
                let store_clone = Arc::clone(&store_menu);
                tauri::async_runtime::spawn(async move {
                    if let Ok(windows) = store_clone.list_sticky_windows() {
                        for cfg in windows {
                            if let Ok((updated, _)) =
                                store_clone.patch_sticky_window(PatchStickyInput {
                                    id: cfg.id.clone(),
                                    title: None,
                                    color_token: None,
                                    x: None,
                                    y: None,
                                    width: None,
                                    height: None,
                                    monitor_id: None,
                                    pin_layer: None,
                                    click_through: None,
                                    edge_dock: None,
                                    opacity: None,
                                    collapsed: None,
                                    visible: Some(true),
                                    tabs_json: None,
                                    origin_window_id: Some("tray".to_string()),
                                })
                            {
                                let _ = open_or_sync_sticky_window(
                                    &app_clone,
                                    Arc::clone(&store_clone),
                                    &updated,
                                    false,
                                );
                            }
                        }
                    }
                });
            }
            "unlock_click" => {
                let app_clone = app.clone();
                let store_clone = Arc::clone(&store_menu);
                tauri::async_runtime::spawn(async move {
                    if let Ok((windows, rev)) = store_clone.unlock_all_click_through() {
                        for cfg in windows {
                            if let Some(win) = app_clone.get_webview_window(&sticky_label(&cfg.id)) {
                                apply_native_sticky_props(&app_clone, &win, &cfg);
                            }
                        }
                        emit_state_changed(
                            &app_clone,
                            rev,
                            Some("tray".to_string()),
                            "click_through_unlocked",
                        );
                    }
                });
            }
            "quit" => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.quitting.store(true, Ordering::SeqCst);
                }
                app.exit(0);
            }
            _ => {}
        })
        .build(app)
        .map_err(|e| format!("Failed to build tray icon: {e}"))
}

fn fit_main_window_to_monitor(main: &WebviewWindow) {
    let default_w = 1680.0_f64;
    let default_h = 1120.0_f64;
    if let Ok(Some(mon)) = main.current_monitor().or_else(|_| main.primary_monitor()) {
        let scale = mon.scale_factor().max(0.5);
        let work = mon.work_area();
        let max_w = ((work.size.width as f64) / scale - 48.0).max(760.0);
        let max_h = ((work.size.height as f64) / scale - 48.0).max(540.0);
        let target_w = default_w.min(max_w);
        let target_h = default_h.min(max_h);
        let _ = main.set_size(Size::Logical(LogicalSize::new(target_w, target_h)));
        let _ = main.center();
    }
}

pub fn run() {
    let allow_multi = std::env::var("SUMEMO_ALLOW_MULTI_INSTANCE")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    let _single_instance_guard = if allow_multi {
        None
    } else {
        match sumemo_win32::try_acquire_single_instance(
            sumemo_win32::DEFAULT_SINGLE_INSTANCE_MUTEX,
        ) {
            sumemo_win32::SingleInstanceAcquisition::Primary(guard) => Some(guard),
            sumemo_win32::SingleInstanceAcquisition::SecondaryAlreadyRunning => {
                let _ = sumemo_win32::notify_existing_instance();
                return;
            }
        }
    };

    let db_path = default_db_path();
    let store = Arc::new(
        SuMemoStore::open(&db_path).expect("Failed to initialize SuMemo SQLite database"),
    );

    let store_for_exit = Arc::clone(&store);
    let hotspots = Arc::new(Mutex::new(HashMap::<String, PassthroughHotspot>::new()));
    let hotspots_for_watcher = Arc::clone(&hotspots);

    let app = tauri::Builder::default()
        .manage(AppState {
            store: Arc::clone(&store),
            quitting: AtomicBool::new(false),
            tray: Mutex::new(None),
            passthrough_hotspots: hotspots,
        })
        .invoke_handler(tauri::generate_handler![
            sumemo_window_ready,
            sumemo_start_dragging,
            sumemo_minimize_window,
            sumemo_toggle_maximize,
            sumemo_close_window,
            sumemo_snapshot,
            sumemo_create_item,
            sumemo_update_item,
            sumemo_trash_item,
            sumemo_restore_item,
            sumemo_purge_item,
            sumemo_empty_trash,
            sumemo_create_folder,
            sumemo_rename_folder,
            sumemo_delete_folder,
            sumemo_search,
            sumemo_open_sticky,
            sumemo_patch_sticky,
            sumemo_close_sticky,
            sumemo_show_all_stickies,
            sumemo_set_passthrough_hotspot,
            sumemo_unlock_all_click_through,
            sumemo_update_settings,
            sumemo_show_main_window,
            sumemo_storage_path,
            sumemo_open_storage_dir,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Ok(tray_icon) = setup_tray(&handle, Arc::clone(&store)) {
                if let Some(state) = handle.try_state::<AppState>() {
                    if let Ok(mut guard) = state.tray.lock() {
                        *guard = Some(tray_icon);
                    }
                }
            }

            // Fallback reveal for main window in case JS mount takes slightly longer.
            let reveal_main = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(450)).await;
                if let Some(main) = reveal_main.get_webview_window("main") {
                    if !main.is_visible().unwrap_or(false) {
                        reveal_window_safely(&main, true);
                    }
                }
            });

            if let Some(main) = app.get_webview_window("main") {
                fit_main_window_to_monitor(&main);
                let main_handle = handle.clone();
                let store_close = Arc::clone(&store);
                main.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let quitting = main_handle
                            .try_state::<AppState>()
                            .map(|s| s.quitting.load(Ordering::SeqCst))
                            .unwrap_or(false);
                        let close_to_tray = store_close
                            .get_settings()
                            .map(|s| s.close_to_tray)
                            .unwrap_or(true);
                        if !quitting && close_to_tray {
                            api.prevent_close();
                            if let Some(w) = main_handle.get_webview_window("main") {
                                let _ = w.hide();
                            }
                        } else {
                            if let Some(state) = main_handle.try_state::<AppState>() {
                                state.quitting.store(true, Ordering::SeqCst);
                            }
                            main_handle.exit(0);
                        }
                    }
                });
            }

            // Restore visible sticky windows asynchronously AFTER main window initialization
            let restore_handle = handle.clone();
            let restore_store = Arc::clone(&store);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(320)).await;
                if let Ok(windows) = restore_store.list_sticky_windows() {
                    for cfg in windows {
                        if cfg.visible {
                            let _ = open_or_sync_sticky_window(
                                &restore_handle,
                                Arc::clone(&restore_store),
                                &cfg,
                                false,
                            );
                        }
                    }
                }
            });

            // Keep the passthrough toggle button clickable at all times even when a sticky's body
            // is in Win32 click-through (WS_EX_TRANSPARENT) mode; zero syscalls when none active.
            let watcher_app = handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(35)).await;
                    let has_any_enabled = hotspots_for_watcher
                        .lock()
                        .map(|m| m.values().any(|v| v.enabled))
                        .unwrap_or(false);
                    if !has_any_enabled {
                        continue;
                    }
                    let Some((cx, cy, lbutton_down)) = sumemo_win32::cursor_screen_pos_and_lbutton() else {
                        continue;
                    };
                    if let Ok(mut map) = hotspots_for_watcher.lock() {
                        for (id, spot) in map.iter_mut() {
                            if !spot.enabled {
                                continue;
                            }
                            let Some(win) = watcher_app.get_webview_window(&sticky_label(id)) else {
                                continue;
                            };
                            if !win.is_visible().unwrap_or(false) {
                                continue;
                            }
                            let inside = cursor_inside_hotspot(&win, spot, cx, cy);
                            if !spot.interactive_now && inside && !lbutton_down {
                                spot.interactive_now = true;
                                let _ = win.set_ignore_cursor_events(false);
                            } else if spot.interactive_now && !inside && !lbutton_down {
                                spot.interactive_now = false;
                                let _ = win.set_ignore_cursor_events(true);
                            }
                        }
                    }
                }
            });

            // Start global single-instance activation receiver so launching `sumemo.exe` again
            // wakes and focuses this existing workbench instead of spawning duplicate windows/stickies.
            if !allow_multi {
                let activate_app = handle.clone();
                sumemo_win32::start_single_instance_listener(move || {
                    let app_for_ui = activate_app.clone();
                    let _ = activate_app.run_on_main_thread(move || {
                        show_main_window(&app_for_ui);
                    });
                });
            }

            // Start native Windows global hotkeys (Alt+N quick sticky, Ctrl+Shift+M toggle main)
            let hk_app_new = handle.clone();
            let hk_store_new = Arc::clone(&store);
            let hk_app_toggle = handle.clone();
            sumemo_win32::start_global_hotkeys(
                move || {
                    spawn_quick_sticky_note_async(hk_app_new.clone(), Arc::clone(&hk_store_new));
                },
                move || {
                    toggle_main_window(&hk_app_toggle);
                },
            );

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building SuMemo desktop application");

    app.run(move |app_handle, event| {
        if let RunEvent::ExitRequested { api, code, .. } = event {
            let quitting = app_handle
                .try_state::<AppState>()
                .map(|s| s.quitting.load(Ordering::SeqCst))
                .unwrap_or(false);
            let close_to_tray = store_for_exit
                .get_settings()
                .map(|s| s.close_to_tray)
                .unwrap_or(true);
            if !quitting && code.is_none() && close_to_tray {
                api.prevent_exit();
            }
        }
    });
}
