use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const WINDOW_STATE_VERSION: u32 = 1;
const MIN_LOGICAL_WIDTH: f64 = 360.0;
const MIN_LOGICAL_HEIGHT: f64 = 560.0;
const DEFAULT_LOGICAL_WIDTH: f64 = 1680.0;
const DEFAULT_LOGICAL_HEIGHT: f64 = 1120.0;
const MIN_VALID_COORD: i32 = -25_000;
const MIN_VISIBLE_OVERLAP_W: i32 = 120;
const MIN_VISIBLE_OVERLAP_H: i32 = 48;
const SAVE_DEBOUNCE_MS: u64 = 250;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindowState {
    pub version: u32,
    pub width: u32,
    pub height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
    #[serde(default)]
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedWindowBounds {
    pub width: u32,
    pub height: u32,
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

fn overlap_area(
    ax: i32,
    ay: i32,
    aw: u32,
    ah: u32,
    bx: i32,
    by: i32,
    bw: u32,
    bh: u32,
) -> (i64, i32, i32) {
    let ax2 = ax.saturating_add(aw.min(i32::MAX as u32) as i32);
    let ay2 = ay.saturating_add(ah.min(i32::MAX as u32) as i32);
    let bx2 = bx.saturating_add(bw.min(i32::MAX as u32) as i32);
    let by2 = by.saturating_add(bh.min(i32::MAX as u32) as i32);

    let ox = (ax2.min(bx2)).saturating_sub(ax.max(bx)).max(0);
    let oy = (ay2.min(by2)).saturating_sub(ay.max(by)).max(0);
    ((ox as i64) * (oy as i64), ox, oy)
}

pub fn resolve_restored_bounds(
    saved: &PersistedWindowState,
    monitors: &[MonitorRect],
    min_width: u32,
    min_height: u32,
) -> ResolvedWindowBounds {
    let safe_min_w = min_width.max(320);
    let safe_min_h = min_height.max(400);

    let has_valid_pos = match (saved.x, saved.y) {
        (Some(x), Some(y)) => x > MIN_VALID_COORD && y > MIN_VALID_COORD,
        _ => false,
    };

    if has_valid_pos && !monitors.is_empty() {
        let sx = saved.x.unwrap_or(0);
        let sy = saved.y.unwrap_or(0);
        let sw = saved.width.max(safe_min_w);
        let sh = saved.height.max(safe_min_h);

        let mut best_mon: Option<&MonitorRect> = None;
        let mut best_area: i64 = 0;

        for mon in monitors {
            if mon.width == 0 || mon.height == 0 {
                continue;
            }
            let (area, ow, oh) =
                overlap_area(sx, sy, sw, sh, mon.x, mon.y, mon.width, mon.height);
            if ow >= MIN_VISIBLE_OVERLAP_W && oh >= MIN_VISIBLE_OVERLAP_H && area > best_area {
                best_area = area;
                best_mon = Some(mon);
            }
        }

        if let Some(mon) = best_mon {
            let max_w = mon.width.max(safe_min_w);
            let max_h = mon.height.max(safe_min_h);
            let width = sw.min(max_w);
            let height = sh.min(max_h);

            let mon_right = mon.x.saturating_add(mon.width.min(i32::MAX as u32) as i32);
            let mon_bottom = mon.y.saturating_add(mon.height.min(i32::MAX as u32) as i32);
            let min_x = mon
                .x
                .saturating_sub((width.min(i32::MAX as u32) as i32).saturating_sub(MIN_VISIBLE_OVERLAP_W));
            let max_x = mon_right.saturating_sub(MIN_VISIBLE_OVERLAP_W).max(min_x);
            let min_y = mon.y;
            let max_y = mon_bottom.saturating_sub(MIN_VISIBLE_OVERLAP_H).max(min_y);

            let clamped_x = sx.clamp(min_x, max_x);
            let clamped_y = sy.clamp(min_y, max_y);

            return ResolvedWindowBounds {
                width,
                height,
                position: Some((clamped_x, clamped_y)),
                maximized: saved.maximized,
            };
        }
    }

    let (width, height) = if let Some(primary) = monitors.iter().find(|m| m.width > 0 && m.height > 0) {
        let max_w = primary.width.max(safe_min_w);
        let max_h = primary.height.max(safe_min_h);
        (
            saved.width.max(safe_min_w).min(max_w),
            saved.height.max(safe_min_h).min(max_h),
        )
    } else {
        (saved.width.max(safe_min_w), saved.height.max(safe_min_h))
    };

    ResolvedWindowBounds {
        width,
        height,
        position: None,
        maximized: saved.maximized,
    }
}

fn read_state_file(path: &Path) -> Option<PersistedWindowState> {
    let bytes = std::fs::read(path).ok()?;
    let parsed: PersistedWindowState = serde_json::from_slice(&bytes).ok()?;
    if parsed.version != WINDOW_STATE_VERSION || parsed.width == 0 || parsed.height == 0 {
        return None;
    }
    Some(parsed)
}

fn write_state_atomic(path: &Path, state: &PersistedWindowState) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建窗口状态目录失败：{e}"))?;
    }
    let payload =
        serde_json::to_vec_pretty(state).map_err(|e| format!("序列化窗口状态失败：{e}"))?;
    let tmp_path = path.with_extension("json.tmp");
    std::fs::write(&tmp_path, payload).map_err(|e| format!("写入窗口状态临时文件失败：{e}"))?;
    std::fs::rename(&tmp_path, path).map_err(|e| format!("替换窗口状态文件失败：{e}"))?;
    Ok(())
}

pub struct WindowStateManager {
    path: PathBuf,
    inner: Mutex<Option<PersistedWindowState>>,
    save_seq: AtomicU64,
}

impl WindowStateManager {
    pub fn load(path: PathBuf) -> Self {
        let initial = read_state_file(&path);
        Self {
            path,
            inner: Mutex::new(initial),
            save_seq: AtomicU64::new(0),
        }
    }

    fn min_physical_dimensions(scale_factor: f64) -> (u32, u32) {
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        let min_w = (MIN_LOGICAL_WIDTH * scale).round().max(MIN_LOGICAL_WIDTH) as u32;
        let min_h = (MIN_LOGICAL_HEIGHT * scale).round().max(MIN_LOGICAL_HEIGHT) as u32;
        (min_w, min_h)
    }

    fn default_physical_dimensions(scale_factor: f64) -> (u32, u32) {
        let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
            scale_factor
        } else {
            1.0
        };
        let def_w = (DEFAULT_LOGICAL_WIDTH * scale).round().max(MIN_LOGICAL_WIDTH) as u32;
        let def_h = (DEFAULT_LOGICAL_HEIGHT * scale).round().max(MIN_LOGICAL_HEIGHT) as u32;
        (def_w, def_h)
    }

    pub fn restore_to_window(&self, window: &tauri::WebviewWindow) {
        let saved = match self.inner.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => None,
        };
        let Some(saved) = saved else {
            return;
        };

        let scale = window.scale_factor().unwrap_or(1.0);
        let (min_w, min_h) = Self::min_physical_dimensions(scale);

        let mut monitors = Vec::new();
        if let Ok(Some(primary)) = window.primary_monitor() {
            monitors.push(MonitorRect {
                x: primary.position().x,
                y: primary.position().y,
                width: primary.size().width,
                height: primary.size().height,
            });
        }
        if let Ok(available) = window.available_monitors() {
            for mon in available {
                let rect = MonitorRect {
                    x: mon.position().x,
                    y: mon.position().y,
                    width: mon.size().width,
                    height: mon.size().height,
                };
                if !monitors.contains(&rect) {
                    monitors.push(rect);
                }
            }
        }

        let resolved = resolve_restored_bounds(&saved, &monitors, min_w, min_h);
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(
            resolved.width,
            resolved.height,
        )));
        if let Some((x, y)) = resolved.position {
            let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
                x, y,
            )));
        } else {
            let _ = window.center();
        }
        if resolved.maximized {
            let _ = window.maximize();
        }
    }

    pub fn seed_if_empty(&self, window: &tauri::WebviewWindow) {
        let already_seeded = match self.inner.lock() {
            Ok(guard) => guard.is_some(),
            Err(_) => true,
        };
        if !already_seeded {
            let _ = self.capture_from_window(window);
        }
    }

    /// Captures current normal bounds and maximized flag from `window`.
    /// Returns `true` if the tracked state changed.
    pub fn capture_from_window(&self, window: &tauri::WebviewWindow) -> bool {
        if window.is_minimized().unwrap_or(false) {
            return false;
        }
        let scale = window.scale_factor().unwrap_or(1.0);
        let (min_w, min_h) = Self::min_physical_dimensions(scale);
        let is_maximized = window.is_maximized().unwrap_or(false);

        let mut guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return false,
        };

        if is_maximized {
            let next = match guard.as_ref() {
                Some(prev) => PersistedWindowState {
                    version: WINDOW_STATE_VERSION,
                    width: prev.width,
                    height: prev.height,
                    x: prev.x,
                    y: prev.y,
                    maximized: true,
                },
                None => {
                    let (def_w, def_h) = Self::default_physical_dimensions(scale);
                    PersistedWindowState {
                        version: WINDOW_STATE_VERSION,
                        width: def_w,
                        height: def_h,
                        x: None,
                        y: None,
                        maximized: true,
                    }
                }
            };
            if guard.as_ref() == Some(&next) {
                return false;
            }
            *guard = Some(next);
            return true;
        }

        let Ok(size) = window.inner_size() else {
            return false;
        };
        if size.width < min_w || size.height < min_h {
            return false;
        }

        let (x, y) = match window.outer_position() {
            Ok(pos) if pos.x > MIN_VALID_COORD && pos.y > MIN_VALID_COORD => {
                (Some(pos.x), Some(pos.y))
            }
            _ => {
                let prev_xy = guard.as_ref().map(|p| (p.x, p.y)).unwrap_or((None, None));
                prev_xy
            }
        };

        let next = PersistedWindowState {
            version: WINDOW_STATE_VERSION,
            width: size.width,
            height: size.height,
            x,
            y,
            maximized: false,
        };

        if guard.as_ref() == Some(&next) {
            return false;
        }
        *guard = Some(next);
        true
    }

    pub fn schedule_debounced_save(self: &Arc<Self>) {
        let seq = self.save_seq.fetch_add(1, Ordering::AcqRel) + 1;
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(SAVE_DEBOUNCE_MS)).await;
            if mgr.save_seq.load(Ordering::Acquire) == seq {
                mgr.flush_sync();
            }
        });
    }

    pub fn flush_sync(&self) {
        let snapshot = match self.inner.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => None,
        };
        if let Some(state) = snapshot {
            let _ = write_state_atomic(&self.path, &state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_valid_in_monitor_bounds_and_clamps_titlebar_inside_top_edge() {
        let monitors = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1440,
        }];
        let saved = PersistedWindowState {
            version: WINDOW_STATE_VERSION,
            width: 1800,
            height: 1120,
            x: Some(220),
            y: Some(-24),
            maximized: false,
        };
        let resolved = resolve_restored_bounds(&saved, &monitors, 540, 840);
        assert_eq!(resolved.width, 1800);
        assert_eq!(resolved.height, 1120);
        assert_eq!(resolved.position, Some((220, 0)));
        assert!(!resolved.maximized);
    }

    #[test]
    fn falls_back_to_centered_when_saved_monitor_was_unplugged() {
        let monitors = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let saved = PersistedWindowState {
            version: WINDOW_STATE_VERSION,
            width: 2200,
            height: 1300,
            x: Some(3200),
            y: Some(120),
            maximized: true,
        };
        let resolved = resolve_restored_bounds(&saved, &monitors, 360, 560);
        assert_eq!(resolved.width, 1920);
        assert_eq!(resolved.height, 1080);
        assert_eq!(resolved.position, None);
        assert!(resolved.maximized);
    }

    #[test]
    fn ignores_windows_minimized_iconic_coordinates() {
        let monitors = vec![MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        }];
        let saved = PersistedWindowState {
            version: WINDOW_STATE_VERSION,
            width: 1400,
            height: 920,
            x: Some(-32000),
            y: Some(-32000),
            maximized: false,
        };
        let resolved = resolve_restored_bounds(&saved, &monitors, 360, 560);
        assert_eq!(resolved.width, 1400);
        assert_eq!(resolved.height, 920);
        assert_eq!(resolved.position, None);
    }

    #[test]
    fn atomic_persistence_roundtrip_works() {
        let dir = std::env::temp_dir().join(format!(
            "sudex-winstate-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("window-state-v1.json");
        let state = PersistedWindowState {
            version: WINDOW_STATE_VERSION,
            width: 1680,
            height: 1020,
            x: Some(140),
            y: Some(88),
            maximized: true,
        };
        write_state_atomic(&path, &state).expect("atomic write succeeds");
        let loaded = read_state_file(&path).expect("read state succeeds");
        assert_eq!(loaded, state);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
