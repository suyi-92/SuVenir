use super::*;

#[test]
fn second_launch_notifies_first_before_listener_starts() {
    use crate::instance::claim;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject};
    let name = format!(r"Local\SuWifi.Test.{}", uuid::Uuid::new_v4());
    let first = claim(&name).unwrap().unwrap();
    assert!(claim(&name).unwrap().is_none());
    assert_eq!(
        unsafe { WaitForSingleObject(first.as_raw_handle(), 0) },
        WAIT_OBJECT_0
    );
    drop(first);
    assert!(claim(&name).unwrap().is_some());
}

#[test]
fn caption_uses_independent_icon_frames() {
    for size in [16, 24, 32, 48, 64, 128, 256] {
        let icon = caption_icon(f64::from(size) / 16.).unwrap();
        assert_eq!((icon.width(), icon.height()), (size, size));
        let (pixels, _) = icon.rgba().as_chunks::<4>();
        assert!(pixels.iter().any(|p| p[3] > 0 && p[3] < 255));
    }
    let scaled_125 = caption_icon(1.25).unwrap();
    assert!(matches!(scaled_125.width(), 16 | 24));
}

#[test]
fn geometry_uses_physical_work_area_after_frame_and_scale() {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../src-tauri/tauri.conf.json")).unwrap();
    let window = &config["app"]["windows"][0];
    assert_eq!(window["width"].as_f64(), Some(INITIAL_WIDTH));
    assert_eq!(window["height"].as_f64(), Some(INITIAL_HEIGHT));
    assert_eq!(window["minWidth"], 920);
    assert_eq!(window["minHeight"], 640);
    assert_eq!(window["decorations"], false);
    let width = |work, scale| dimensions(work, 16, scale, INITIAL_WIDTH, 920., None);
    let height = |work, scale| dimensions(work, 40, scale, INITIAL_HEIGHT, 640., None);
    assert_eq!(width(1920, 1.), (1280, 920));
    assert_eq!(height(1080, 1.), (820, 640));
    assert_eq!(width(3000, 1.5), (1920, 1380));
    assert_eq!(height(1080, 1.5), (1040, 960));
    assert_eq!(height(600, 1.5), (560, 560));
    assert_eq!(width(800, 1.), (784, 784));
    let moved = |width| dimensions(1920, 16, 1.5, INITIAL_WIDTH, 920., Some(width));
    assert_eq!(moved(1510), (1510, 1380));
    assert_eq!(moved(1200), (1380, 1380));
    assert_eq!(moved(2520), (1904, 1380));
    let rect = |x, y| PhysicalRect {
        position: PhysicalPosition::new(x, y),
        size: PhysicalSize::new(800, 600),
    };
    assert!(!intersects(&rect(-800, 0), &rect(0, 0)));
    assert!(intersects(&rect(-799, 599), &rect(0, 0)));
    assert!(!intersects(&rect(20, -600), &rect(0, 0)));
}

#[test]
fn moved_at_same_dpi_refits_small_work_area_and_inaccessible_caption() {
    let rect = |x, y, w, h| PhysicalRect {
        position: PhysicalPosition::new(x, y),
        size: PhysicalSize::new(w, h),
    };
    let small = rect(1920, 40, 1366, 768);
    let moved = rect(1930, 60, 1680, 1120);
    assert!(intersects(&moved, &small) && needs_clamp(&moved, &moved, &small, 1., &[small]));
    assert_eq!(
        dimensions(1366, 16, 1., INITIAL_WIDTH, 920., Some(1664)),
        (1350, 920)
    );
    let high = rect(1950, 30, 1100, 700);
    assert!(needs_clamp(&high, &high, &small, 1., &[small]));
    let ok = rect(1950, 60, 1100, 700);
    assert!(!needs_clamp(&ok, &ok, &small, 1., &[small]));

    // F-06: bottom-edge 1px overlap, left/right inaccessible controls, partial bottom drag, and multi-monitor spans.
    let fhd = rect(0, 0, 1920, 1080);
    let same = |r, areas: &[PhysicalRect<i32, u32>]| needs_clamp(&r, &r, &fhd, 1., areas);
    assert!(same(rect(100, 1079, 1280, 820), &[fhd]));
    assert!(same(rect(100, 1049, 1280, 820), &[fhd]));
    assert!(!same(rect(100, 1048, 1280, 820), &[fhd]));
    assert!(!same(rect(320, 600, 1280, 820), &[fhd]));
    assert!(same(rect(-1100, 100, 1280, 820), &[fhd]));
    assert!(same(rect(1850, 100, 1280, 820), &[fhd]));

    // R3-07: titlebar reachability uses inner client_rect rather than outer_rect with invisible Win32 resize borders.
    let right_flush_outer = rect(648, 600, 1280, 820);
    let right_flush_client = rect(656, 600, 1264, 812);
    assert!(needs_clamp(
        &right_flush_outer,
        &right_flush_outer,
        &fhd,
        1.,
        &[fhd]
    ));
    assert!(!needs_clamp(
        &right_flush_outer,
        &right_flush_client,
        &fhd,
        1.,
        &[fhd]
    ));
    let left_narrow_outer = rect(-1084, 100, 1280, 820);
    let left_narrow_client = rect(-1076, 100, 1264, 812);
    assert!(!needs_clamp(
        &left_narrow_outer,
        &left_narrow_outer,
        &fhd,
        1.,
        &[fhd]
    ));
    assert!(needs_clamp(
        &left_narrow_outer,
        &left_narrow_client,
        &fhd,
        1.,
        &[fhd]
    ));

    let right_mon = rect(1920, 0, 1920, 1080);
    assert!(!same(rect(1500, 100, 1280, 820), &[fhd, right_mon]));
    // F-06A: window controls [1854, 1986) straddling the seam between two aligned monitors remain 100% operable.
    assert!(!same(rect(706, 100, 1280, 820), &[fhd, right_mon]));
    let staggered_right = rect(1920, 200, 1920, 880);
    assert!(same(rect(1500, 100, 1280, 820), &[fhd, staggered_right]));
    // F-06B: fixed top-left (600, 100) widened from 1280 to 1600 pushes controls into staggered void.
    assert!(!same(rect(600, 100, 1280, 820), &[fhd, staggered_right]));
    assert!(same(rect(600, 100, 1600, 820), &[fhd, staggered_right]));
}

#[test]
fn same_dpi_round_trip_restores_minimum_without_resizing_legal_windows() {
    let large = WorkArea {
        size: PhysicalSize::new(2560, 1400),
        scale: 1.5,
    };
    let small = WorkArea {
        size: PhysicalSize::new(1366, 728),
        ..large
    };
    let mut previous = None;
    for (work, minimum) in [
        (large, (1380, 960)),
        (small, (1342, 668)),
        (large, (1380, 960)),
    ] {
        assert!(needs_refit(previous, work, false));
        let (width, min_width) = dimensions(
            work.size.width,
            24,
            work.scale,
            INITIAL_WIDTH,
            920.,
            Some(1480),
        );
        let (height, min_height) = dimensions(
            work.size.height,
            60,
            work.scale,
            INITIAL_HEIGHT,
            640.,
            Some(1000),
        );
        assert_eq!((min_width, min_height), minimum);
        if work == large {
            assert_eq!((width, height), (1480, 1000));
        }
        previous = Some(work);
        assert!(!needs_refit(previous, work, false));
    }
    assert!(needs_refit(
        previous,
        WorkArea { scale: 1., ..large },
        false
    ));
}

#[test]
fn frame_honors_system_contrast_and_only_accepts_rgb() {
    for (preset, light, dark) in [
        ("paper", 0xece6db, 0x121110),
        ("pure", 0xffffff, 0x08090b),
        ("silk", 0xeaeef6, 0x0c0d16),
        ("botanical", 0xe9e4d8, 0x0e120f),
        ("glass", 0xf1f6fd, 0x0f131f),
    ] {
        for (system_dark, expected) in [(false, light), (true, dark)] {
            let frame = startup_frame(preset, "system", system_dark, false);
            assert_eq!(frame.theme, None);
            assert_eq!(frame.background, Some(expected));
        }
    }
    let glass = startup_frame("glass", "light", true, false);
    assert_eq!(glass.theme, Some(FrameTheme::Light));
    assert_eq!(caption_colors(glass).unwrap()[0].1, 0xfdf6f1);
    assert_eq!(caption_colors(glass).unwrap()[1].1, 0x2a170f);
    let forced = startup_frame("silk", "dark", false, true);
    assert_eq!(colorref(forced.foreground), Ok(u32::MAX));
    assert_eq!(forced.background, None);
    assert!(colorref(Some(0x1000000)).is_err());
    for invalid in [
        r#"{"theme":"unknown"}"#,
        r#"{"theme":"system"}"#,
        r#"{"foreground":-1}"#,
        r#"{"path":"x"}"#,
    ] {
        assert!(serde_json::from_str::<WindowFrameRequest>(invalid).is_err());
    }
    let state = Some((0x1000, Some(FrameTheme::Light)));
    assert!(!should_update_theme(state, 0x1000, Some(FrameTheme::Light)));
    assert!(should_update_theme(state, 0x1000, Some(FrameTheme::Dark)));
    assert!(should_update_theme(state, 0x1000, None));
    assert!(should_update_theme(state, 0x2000, Some(FrameTheme::Light)));
    assert!(should_update_theme(None, 0x1000, None));
    assert!(should_apply_startup_preferences(false, false));
    assert!(!should_apply_startup_preferences(true, false));
    assert!(!should_apply_startup_preferences(false, true));
    assert!(!should_apply_startup_preferences(true, true));

    // Partial failure in WebView background update after DWM caption commit keeps the new caption cached for focus replay and retries background next time, without holding Mutex during Win32/COM callbacks.
    let cache = Mutex::new(FrameCache::new());
    let bright = startup_frame("paper", "system", false, false);
    let dimmed = WindowFrameRequest {
        theme: None,
        background: Some(0x938e87),
        foreground: Some(0x1c1917),
    };
    run_apply_frame(
        0x1000,
        bright,
        || *cache.lock().unwrap(),
        |m| m(&mut cache.lock().unwrap(), 0x1000, bright),
        |_| {
            assert!(cache.try_lock().is_ok());
            Ok(())
        },
        |_| {
            assert!(cache.try_lock().is_ok());
            Ok(())
        },
        |_| {
            assert!(cache.try_lock().is_ok());
            Ok(())
        },
    )
    .unwrap();
    assert_eq!(
        cached_caption_for(cache.lock().unwrap().caption, 0x1000),
        Some(bright)
    );
    assert_eq!(
        cached_caption_for(cache.lock().unwrap().caption, 0x2000),
        None
    );
    let err = run_apply_frame(
        0x1000,
        dimmed,
        || *cache.lock().unwrap(),
        |m| m(&mut cache.lock().unwrap(), 0x1000, dimmed),
        |_| {
            assert!(cache.try_lock().is_ok());
            Ok(())
        },
        |_| {
            assert!(cache.try_lock().is_ok());
            Ok(())
        },
        |_| {
            assert!(cache.try_lock().is_ok());
            Err(CoreError::new("window", "bg fail"))
        },
    );
    assert!(err.is_err());
    let mut reapplied = None;
    run_reapply_caption(
        0x1000,
        || cache.lock().unwrap().caption,
        |colors| {
            assert!(cache.try_lock().is_ok());
            reapplied = Some(colors);
            Ok(())
        },
    );
    assert_eq!(reapplied, Some(caption_colors(dimmed).unwrap()));
    assert_eq!(
        cache.lock().unwrap().background,
        Some((0x1000, bright.background))
    );
    let mut bg_retried = false;
    run_apply_frame(
        0x1000,
        dimmed,
        || *cache.lock().unwrap(),
        |m| m(&mut cache.lock().unwrap(), 0x1000, dimmed),
        |_| Ok(()),
        |_| Ok(()),
        |bg| {
            assert!(cache.try_lock().is_ok());
            bg_retried = bg == dimmed.background;
            Ok(())
        },
    )
    .unwrap();
    assert!(bg_retried);
    assert_eq!(
        cache.lock().unwrap().background,
        Some((0x1000, dimmed.background))
    );
}
#[test]
fn capabilities_are_main_only_with_close_listener_and_destroy() {
    authorize("main").unwrap();
    assert!(authorize("popup").is_err());
    let cap: serde_json::Value =
        serde_json::from_str(include_str!("../../src-tauri/capabilities/main.json")).unwrap();
    assert_eq!(cap["windows"], serde_json::json!(["main"]));
    assert!(cap.get("remote").is_none());
    let permissions = cap["permissions"].as_array().unwrap();
    let commands = include_str!("../../src/runtime/tauri.ts");
    let names = commands
        .split("invoke('")
        .skip(1)
        .map(|s| s.split('\'').next().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(names.len(), 21);
    let handler = include_str!("../../src-tauri/src/lib.rs")
        .split("commands::")
        .skip(1)
        .map(|s| s.split(',').next().unwrap())
        .collect::<std::collections::HashSet<_>>();
    let manifest = include_str!("../../src-tauri/build.rs")
        .split("commands(&[")
        .nth(1)
        .unwrap()
        .split("])")
        .next()
        .unwrap()
        .split('"')
        .skip(1)
        .step_by(2)
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(handler, names);
    assert_eq!(manifest, names);
    let close = [
        "core:event:allow-listen",
        "core:event:allow-unlisten",
        "core:window:allow-show",
        "core:window:allow-unminimize",
        "core:window:allow-set-focus",
        "core:window:allow-minimize",
        "core:window:allow-toggle-maximize",
        "core:window:allow-is-maximized",
        "core:window:allow-start-dragging",
    ];
    assert_eq!(permissions.len(), names.len() + close.len());
    for permission in close {
        assert!(permissions.contains(&serde_json::json!(permission)));
    }
    for cmd in names {
        assert!(permissions.contains(&serde_json::json!(format!(
            "allow-{}",
            cmd.replace('_', "-")
        ))));
    }
}

#[test]
fn eval_failure_close_fallback_preserves_drafts_and_honors_tray() {
    use crate::preferences::CloseAction;
    assert_eq!(
        decide_eval_failure_close(true, true, Some(CloseAction::Exit), false),
        EvalFailureCloseDecision::PreserveWindow
    );
    assert_eq!(
        decide_eval_failure_close(true, true, Some(CloseAction::Tray), false),
        EvalFailureCloseDecision::PreserveWindow
    );
    assert_eq!(
        decide_eval_failure_close(false, false, Some(CloseAction::Tray), false),
        EvalFailureCloseDecision::PreserveWindow
    );
    assert_eq!(
        decide_eval_failure_close(false, true, Some(CloseAction::Tray), false),
        EvalFailureCloseDecision::HideToTray
    );
    assert_eq!(
        decide_eval_failure_close(false, true, Some(CloseAction::Tray), true),
        EvalFailureCloseDecision::HideToTray
    );
    assert_eq!(
        decide_eval_failure_close(false, false, Some(CloseAction::Exit), false),
        EvalFailureCloseDecision::PreserveWindow
    );
    assert_eq!(
        decide_eval_failure_close(false, true, None, false),
        EvalFailureCloseDecision::PreserveWindow
    );
    // F-02: even when an earlier clean Exit snapshot was synchronized, an eval failure lacks fresh
    // proof that the current document is still clean, so native fallback preserves the window.
    assert_eq!(
        decide_eval_failure_close(false, true, Some(CloseAction::Exit), true),
        EvalFailureCloseDecision::PreserveWindow
    );
    assert_eq!(
        decide_eval_failure_close(false, true, Some(CloseAction::Exit), false),
        EvalFailureCloseDecision::PreserveWindow
    );
}
