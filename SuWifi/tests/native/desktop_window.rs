use super::*;
#[test]
fn geometry_uses_physical_work_area_after_frame_and_scale() {
    assert_eq!(dimensions(3000, 16, 1.5, 1680., 920.), (2520, 1380));
    assert_eq!(dimensions(1080, 40, 1., 1120., 640.), (1040, 640));
    assert_eq!(dimensions(600, 45, 1.5, 1120., 640.), (555, 555));
    assert_eq!(dimensions(800, 16, 1., 1680., 920.), (784, 784));
}
#[test]
fn capabilities_are_main_only_with_no_plugins() {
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
    assert_eq!(names.len(), 14);
    assert_eq!(permissions.len(), 14);
    for cmd in names {
        assert!(permissions.contains(&serde_json::json!(format!(
            "allow-{}",
            cmd.replace('_', "-")
        ))));
        assert!(include_str!("../../src-tauri/src/lib.rs").contains(&format!("commands::{cmd}")));
        assert!(include_str!("../../src-tauri/build.rs").contains(&format!("\"{cmd}\"")));
    }
}
