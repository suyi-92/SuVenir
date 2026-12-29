fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "read_config",
        "list_adapters",
        "list_profiles",
        "read_link",
        "scan_signals",
        "probe_target",
        "read_status",
        "read_diagnostics",
        "validate_apply",
        "apply_settings",
        "remove_service",
        "read_ui_preferences",
        "save_ui_preferences",
        "cancel_job",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("生成 SuWifi 应用权限清单失败");
}
