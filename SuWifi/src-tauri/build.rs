fn main() {
    for icon in [
        "icons/32x32.png",
        "icons/128x128.png",
        "icons/128x128@2x.png",
        "icons/icon.ico",
        "icons/icon.png",
    ] {
        println!("cargo:rerun-if-changed={icon}");
    }
    let manifest = tauri_build::AppManifest::new().commands(&[
        "read_config",
        "list_adapters",
        "list_profiles",
        "read_link",
        "connect_profile",
        "add_wifi_profile",
        "forget_wifi_profile",
        "scan_signals",
        "probe_target",
        "read_status",
        "read_diagnostics",
        "validate_apply",
        "apply_settings",
        "remove_service",
        "read_ui_preferences",
        "save_ui_preferences",
        "sync_window_frame",
        "sync_tray_state",
        "hide_to_tray",
        "close_window",
        "read_lifecycle_state",
        "cancel_job",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("生成 SuWifi 应用权限清单失败");
}
