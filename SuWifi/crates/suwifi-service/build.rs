use std::{env, fs, path::PathBuf, process::Command};

fn resource_compiler() -> PathBuf {
    let sdk = env::var_os("WindowsSdkDir")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env::var_os("ProgramFiles(x86)").unwrap()).join("Windows Kits/10")
        });
    fs::read_dir(sdk.join("bin"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path().join("x64/rc.exe"))
        .filter(|p| p.is_file())
        .max()
        .unwrap_or_else(|| PathBuf::from("rc.exe"))
}

fn main() {
    static_vcruntime::metabuild();
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=WindowsSdkDir");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let version = env!("CARGO_PKG_VERSION");
    let numbers = version.replace('.', ",");
    let source = out.join("service.rc");
    let resource = out.join("service.res");
    fs::write(
        &source,
        format!(
            r#"
1 VERSIONINFO
FILEVERSION {numbers},0
PRODUCTVERSION {numbers},0
FILEOS 0x40004
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "ProductName", "SuWifi"
      VALUE "FileDescription", "SuWifi WLAN Service"
      VALUE "OriginalFilename", "suwifi-service.exe"
      VALUE "FileVersion", "{version}"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x0409, 1200
  END
END
"#
        ),
    )
    .unwrap();
    let status = Command::new(resource_compiler())
        .args(["/nologo", "/fo"])
        .arg(&resource)
        .arg(source)
        .status()
        .expect("需要 Windows SDK 的 rc.exe");
    assert!(status.success(), "无法编译服务版本资源");
    println!(
        "cargo:rustc-link-arg-bin=suwifi-service={}",
        resource.display()
    );
}
