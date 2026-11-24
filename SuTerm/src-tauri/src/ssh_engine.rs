use crate::tool_jobs::process::PinnedExecutable;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

#[cfg(test)]
const INPUT_ESCAPE: char = '\u{e100}';
#[cfg(test)]
const BYTE_BASE: u32 = 0xe000;

const ENGINE_FILES: &[(&str, &[u8])] = &[
    (
        "ssh.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh.exe"),
    ),
    (
        "libcrypto.dll",
        include_bytes!("../../vendor/openssh-byte-input/libcrypto.dll"),
    ),
    (
        "ssh-sk-helper.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh-sk-helper.exe"),
    ),
    (
        "ssh-pkcs11-helper.exe",
        include_bytes!("../../vendor/openssh-byte-input/ssh-pkcs11-helper.exe"),
    ),
    (
        "LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/LICENSE.txt"),
    ),
    (
        "NOTICE.txt",
        include_bytes!("../../vendor/openssh-byte-input/NOTICE.txt"),
    ),
    (
        "LibreSSL-LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/LibreSSL-LICENSE.txt"),
    ),
    (
        "zlib-LICENSE.txt",
        include_bytes!("../../vendor/openssh-byte-input/zlib-LICENSE.txt"),
    ),
];

#[derive(Clone)]
struct EmbeddedRuntimeDigests {
    manifest_sha256: [u8; 32],
    files: Vec<(&'static str, u64, [u8; 32])>,
}

pub(crate) struct PinnedRuntimeBundle {
    pub ssh_binary: PathBuf,
    pub askpass_dir: PathBuf,
    #[cfg_attr(not(test), allow(dead_code))]
    pub askpass_binary: PathBuf,
    #[cfg_attr(not(test), allow(dead_code))]
    pub reused_from_cache: bool,
    _pinned_files: Vec<PinnedExecutable>,
    _fallback_tempdir: Option<tempfile::TempDir>,
}

#[derive(Clone, PartialEq, Eq)]
struct HelperIdentity {
    path: PathBuf,
    length: u64,
    modified: Option<SystemTime>,
}

static EMBEDDED_DIGESTS: OnceLock<Result<EmbeddedRuntimeDigests, String>> = OnceLock::new();
static HELPER_DIGESTS: OnceLock<Mutex<Vec<(HelperIdentity, [u8; 32])>>> = OnceLock::new();
static SHARED_BUNDLES: OnceLock<Mutex<HashMap<(Option<PathBuf>, String), Arc<PinnedRuntimeBundle>>>> = OnceLock::new();
static STAGING_NONCE: AtomicU64 = AtomicU64::new(1);

fn embedded_digests() -> Result<&'static EmbeddedRuntimeDigests, String> {
    EMBEDDED_DIGESTS
        .get_or_init(verify_embedded_runtime)
        .as_ref()
        .map_err(Clone::clone)
}

pub fn prepare(directory: &Path) -> Result<PathBuf, String> {
    embedded_digests()?;
    for (name, content) in ENGINE_FILES {
        fs::write(directory.join(name), content)
            .map_err(|error| format!("无法准备内置 OpenSSH 文件 {name}：{error}"))?;
    }
    Ok(directory.join("ssh.exe"))
}

pub(crate) fn prepare_shared(helper: &Path) -> Result<Arc<PinnedRuntimeBundle>, String> {
    let cache_root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|path| path.join("SuTerm").join("runtime-cache-v1"));
    prepare_shared_in(cache_root.as_deref(), helper)
}

pub(crate) fn prepare_shared_in(
    cache_root: Option<&Path>,
    helper: &Path,
) -> Result<Arc<PinnedRuntimeBundle>, String> {
    let digests = embedded_digests()?;
    let (helper_len, helper_sha256) = helper_digest(helper)?;
    let bundle_id = compute_bundle_id(&digests.manifest_sha256, helper_len, &helper_sha256);
    let cache_key = (cache_root.map(Path::to_path_buf), bundle_id.clone());
    let mut guard = SHARED_BUNDLES
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "内置 OpenSSH 共享缓存状态不可用".to_owned())?;
    if let Some(existing) = guard.get(&cache_key) {
        return Ok(existing.clone());
    }
    let bundle = Arc::new(open_or_populate_bundle(
        cache_root,
        &bundle_id,
        digests,
        helper,
        helper_len,
        &helper_sha256,
    )?);
    guard.insert(cache_key, bundle.clone());
    Ok(bundle)
}

fn compute_bundle_id(manifest_sha256: &[u8; 32], helper_len: u64, helper_sha256: &[u8; 32]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"suterm-runtime-bundle-v1\0");
    hasher.update(manifest_sha256);
    hasher.update(helper_len.to_le_bytes());
    hasher.update(helper_sha256);
    format!("{:x}", hasher.finalize())
}

fn helper_digest(helper: &Path) -> Result<(u64, [u8; 32]), String> {
    let metadata = fs::metadata(helper)
        .map_err(|error| format!("无法读取 SSH 认证辅助程序 {}：{error}", helper.display()))?;
    let identity = HelperIdentity {
        path: helper.to_path_buf(),
        length: metadata.len(),
        modified: metadata.modified().ok(),
    };
    if identity.modified.is_some() {
        if let Ok(cache) = HELPER_DIGESTS.get_or_init(Default::default).lock() {
            if let Some((_, digest)) = cache.iter().find(|(saved, _)| saved == &identity) {
                return Ok((identity.length, *digest));
            }
        }
    }
    // Open transiently with normal sharing and close immediately so current_exe() is never pinned.
    let mut file = File::open(helper)
        .map_err(|error| format!("无法打开 SSH 认证辅助程序 {}：{error}", helper.display()))?;
    let mut hasher = Sha256::new();
    let mut total = 0u64;
    let mut buffer = vec![0u8; 65536];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("无法校验 SSH 认证辅助程序 {}：{error}", helper.display()))?;
        if count == 0 {
            break;
        }
        total += count as u64;
        hasher.update(&buffer[..count]);
    }
    drop(file);
    let digest: [u8; 32] = hasher.finalize().into();
    if total == identity.length && identity.modified.is_some() {
        if let Ok(mut cache) = HELPER_DIGESTS.get_or_init(Default::default).lock() {
            if cache.len() >= 8 {
                cache.remove(0);
            }
            cache.push((identity, digest));
        }
    }
    Ok((total, digest))
}

fn open_or_populate_bundle(
    cache_root: Option<&Path>,
    bundle_id: &str,
    digests: &EmbeddedRuntimeDigests,
    helper: &Path,
    helper_len: u64,
    helper_sha256: &[u8; 32],
) -> Result<PinnedRuntimeBundle, String> {
    if let Some(root) = cache_root {
        let target_dir = root.join(bundle_id);
        if let Ok(bundle) = open_verified_bundle(&target_dir, digests, helper_len, helper_sha256, true, None) {
            return Ok(bundle);
        }
        if fs::create_dir_all(root).is_ok() {
            let nonce = STAGING_NONCE.fetch_add(1, Ordering::Relaxed);
            let staging_dir = root.join(format!(".staging-{}-{nonce}", std::process::id()));
            let _ = fs::remove_dir_all(&staging_dir);
            if populate_bundle_directory(&staging_dir, helper).is_ok() {
                if let Ok(bundle) = publish_staged_bundle(
                    &staging_dir,
                    &target_dir,
                    digests,
                    helper_len,
                    helper_sha256,
                ) {
                    return Ok(bundle);
                }
            } else {
                let _ = fs::remove_dir_all(&staging_dir);
            }
        }
    }
    let tempdir = tempfile::Builder::new()
        .prefix("suterm-runtime-bundle-")
        .tempdir()
        .map_err(|error| format!("无法创建内置 OpenSSH 临时目录：{error}"))?;
    populate_bundle_directory(tempdir.path(), helper)?;
    let path = tempdir.path().to_path_buf();
    open_verified_bundle(&path, digests, helper_len, helper_sha256, false, Some(tempdir))
}

fn publish_staged_bundle(
    staging_dir: &Path,
    target_dir: &Path,
    digests: &EmbeddedRuntimeDigests,
    helper_len: u64,
    helper_sha256: &[u8; 32],
) -> Result<PinnedRuntimeBundle, String> {
    if fs::rename(staging_dir, target_dir).is_ok() {
        return open_verified_bundle(target_dir, digests, helper_len, helper_sha256, false, None);
    }
    if target_dir.exists() {
        // Another concurrent SuTerm process may have atomically published and pinned
        // the exact same bundle while we were staging ours. Verify before touching target_dir.
        if let Ok(bundle) = open_verified_bundle(target_dir, digests, helper_len, helper_sha256, true, None) {
            let _ = fs::remove_dir_all(staging_dir);
            return Ok(bundle);
        }
        if fs::remove_dir_all(target_dir).is_ok() && fs::rename(staging_dir, target_dir).is_ok() {
            return open_verified_bundle(target_dir, digests, helper_len, helper_sha256, false, None);
        }
    }
    let _ = fs::remove_dir_all(staging_dir);
    Err("无法发布内置 OpenSSH 运行时缓存目录".into())
}

fn populate_bundle_directory(directory: &Path, helper: &Path) -> Result<(), String> {
    fs::create_dir_all(directory)
        .map_err(|error| format!("无法创建内置 OpenSSH 目录 {}：{error}", directory.display()))?;
    for (name, content) in ENGINE_FILES {
        fs::write(directory.join(name), content)
            .map_err(|error| format!("无法写入内置 OpenSSH 文件 {name}：{error}"))?;
    }
    let askpass_dir = directory.join("askpass");
    fs::create_dir_all(&askpass_dir)
        .map_err(|error| format!("无法创建 SSH askpass 目录：{error}"))?;
    fs::copy(helper, askpass_dir.join("suterm-askpass.exe"))
        .map_err(|error| format!("无法准备 suterm-askpass.exe：{error}"))?;
    Ok(())
}

fn open_verified_bundle(
    directory: &Path,
    digests: &EmbeddedRuntimeDigests,
    helper_len: u64,
    helper_sha256: &[u8; 32],
    reused_from_cache: bool,
    fallback_tempdir: Option<tempfile::TempDir>,
) -> Result<PinnedRuntimeBundle, String> {
    let mut pinned_files = Vec::with_capacity(digests.files.len() + 1);
    for (name, expected_len, expected_hash) in &digests.files {
        let path = directory.join(name);
        let pinned = PinnedExecutable::open(&path)
            .map_err(|error| format!("无法锁定内置 OpenSSH 文件 {name}：{error}"))?;
        let (actual_len, actual_hash) = pinned
            .sha256_and_len()
            .map_err(|error| format!("无法核验内置 OpenSSH 文件 {name}：{error}"))?;
        if actual_len != *expected_len || &actual_hash != expected_hash {
            return Err(format!("内置 OpenSSH 缓存文件校验不匹配 {name}"));
        }
        pinned_files.push(pinned);
    }
    let askpass_dir = directory.join("askpass");
    let askpass_binary = askpass_dir.join("suterm-askpass.exe");
    let pinned_askpass = PinnedExecutable::open(&askpass_binary)
        .map_err(|error| format!("无法锁定 suterm-askpass.exe：{error}"))?;
    let (actual_len, actual_hash) = pinned_askpass
        .sha256_and_len()
        .map_err(|error| format!("无法核验 suterm-askpass.exe：{error}"))?;
    if actual_len != helper_len || &actual_hash != helper_sha256 {
        return Err("suterm-askpass.exe 缓存校验不匹配".into());
    }
    pinned_files.push(pinned_askpass);
    Ok(PinnedRuntimeBundle {
        ssh_binary: directory.join("ssh.exe"),
        askpass_dir,
        askpass_binary,
        reused_from_cache,
        _pinned_files: pinned_files,
        _fallback_tempdir: fallback_tempdir,
    })
}

fn verify_embedded_runtime() -> Result<EmbeddedRuntimeDigests, String> {
    let manifest_raw = include_str!("../../vendor/openssh-byte-input/manifest.json");
    let manifest_sha256: [u8; 32] = Sha256::digest(manifest_raw.as_bytes()).into();
    let manifest: serde_json::Value = serde_json::from_str(manifest_raw)
        .map_err(|error| format!("内置 OpenSSH manifest 无效：{error}"))?;
    if manifest["schemaVersion"] != 1
        || manifest["statusProtocol"]["version"] != 1
        || manifest["forwardingProtocol"]["version"] != 2
        || manifest["brokerProtocol"]["version"] != 3
        || manifest["brokerProtocol"]["outputSources"]["version"] != 1
        || manifest["brokerProtocol"]["localInput"]["version"] != 1
        || manifest["brokerProtocol"]["passwordAuthentication"]["version"] != 1
    {
        return Err("内置 OpenSSH 协议版本不匹配，请重新构建固定引擎资源".into());
    }
    let patch_hash = format!(
        "{:x}",
        Sha256::digest(include_bytes!("../../patches/openssh-byte-input.patch"))
    );
    if manifest["build"]["patchSha256"].as_str() != Some(patch_hash.as_str()) {
        return Err("内置 OpenSSH 补丁版本与 manifest 不匹配".into());
    }
    let files = manifest["files"]
        .as_array()
        .ok_or("内置 OpenSSH 文件清单无效")?;
    let mut verified_files = Vec::with_capacity(ENGINE_FILES.len());
    for (name, content) in ENGINE_FILES {
        let expected = files
            .iter()
            .find(|file| file["name"].as_str() == Some(name))
            .ok_or_else(|| format!("内置 OpenSSH 缺少文件记录 {name}"))?;
        let digest: [u8; 32] = Sha256::digest(content).into();
        let hash: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        if expected["bytes"].as_u64() != Some(content.len() as u64)
            || expected["sha256"].as_str() != Some(hash.as_str())
        {
            return Err(format!("内置 OpenSSH 文件校验不匹配 {name}"));
        }
        verified_files.push((*name, content.len() as u64, digest));
    }
    Ok(EmbeddedRuntimeDigests {
        manifest_sha256,
        files: verified_files,
    })
}

#[cfg(test)]
pub fn encode_text(text: String) -> Vec<u8> {
    // ConPTY asks the frontend for a cursor position while initializing. Its
    // complete CPR response must reach the console input parser. Other escape
    // sequences belong to the remote PTY and must bypass that second parser.
    let cursor_report = text
        .strip_prefix("\u{1b}[")
        .and_then(|report| report.strip_suffix('R'))
        .and_then(|position| position.split_once(';'))
        .is_some_and(|(row, column)| {
            !row.is_empty()
                && !column.is_empty()
                && row.bytes().all(|byte| byte.is_ascii_digit())
                && column.bytes().all(|byte| byte.is_ascii_digit())
        });
    let text = text.replace(INPUT_ESCAPE, "\u{e100}\u{e100}");
    if cursor_report {
        text.into_bytes()
    } else {
        text.replace('\u{1b}', "\u{e100}\u{e01b}").into_bytes()
    }
}

#[cfg(test)]
pub fn encode_binary(data: Vec<u8>) -> Vec<u8> {
    let mut encoded = String::with_capacity(data.len() * 6);
    for byte in data {
        encoded.push(INPUT_ESCAPE);
        // Every byte maps to one BMP private-use character, U+E000 through U+E0FF.
        encoded.push(char::from_u32(BYTE_BASE + u32::from(byte)).unwrap());
    }
    encoded.into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode_transport(encoded: &[u8]) -> Vec<u8> {
        let text = std::str::from_utf8(encoded).unwrap();
        let mut characters = text.chars();
        let mut decoded = Vec::new();
        let mut buffer = [0; 4];
        while let Some(character) = characters.next() {
            if character != INPUT_ESCAPE {
                decoded.extend_from_slice(character.encode_utf8(&mut buffer).as_bytes());
                continue;
            }
            let escaped = characters.next().unwrap();
            if escaped == INPUT_ESCAPE {
                decoded.extend_from_slice(INPUT_ESCAPE.encode_utf8(&mut buffer).as_bytes());
            } else {
                let value = u32::from(escaped) - BYTE_BASE;
                assert!(value <= u8::MAX.into());
                decoded.push(value as u8);
            }
        }
        decoded
    }

    #[test]
    fn binary_encoding_round_trips_every_byte() {
        let data: Vec<u8> = (0..=255).collect();
        let encoded = encode_binary(data.clone());
        assert_eq!(encoded.len(), 6 * data.len());
        assert_eq!(decode_transport(&encoded), data);
    }

    #[test]
    fn text_encoding_quotes_the_escape_and_preserves_unicode() {
        let text = "SSH \u{e100}\u{e000}中文😀\r\n";
        let encoded = encode_text(text.to_owned());
        assert_eq!(
            std::str::from_utf8(&encoded).unwrap(),
            "SSH \u{e100}\u{e100}\u{e000}中文😀\r\n"
        );
        assert_eq!(decode_transport(&encoded), text.as_bytes());
    }

    #[test]
    fn text_terminal_sequences_bypass_console_parsing() {
        for text in [
            "\u{1b}[?1;2c\u{1b}[>0;10;1c",
            "\u{1b}]10;rgb:ffff/ffff/ffff\u{1b}\\",
            "\u{1b}",
            "\u{1b}[A\u{1b}[D",
            "\u{1b}[200~中文\u{e100}😀\r\n\u{1b}[201~",
            "before\u{1b}[1;1Rafter",
            "\u{1b}[?1;1R",
        ] {
            let encoded = encode_text(text.to_owned());
            assert!(!encoded.contains(&27), "{text:?}");
            assert_eq!(decode_transport(&encoded), text.as_bytes());
        }
    }

    #[test]
    fn complete_console_cursor_reports_remain_console_input() {
        for text in ["\u{1b}[1;1R", "\u{1b}[33;121R"] {
            assert_eq!(encode_text(text.to_owned()), text.as_bytes());
        }
        for text in ["\u{1b}[;1R", "\u{1b}[1;R", "\u{1b}[1;1;2R"] {
            assert!(!encode_text(text.to_owned()).contains(&27));
        }
    }

    #[test]
    fn text_and_binary_frames_preserve_their_input_order() {
        let before = "before\u{e100}😀";
        let after = "\u{e000}中文after";
        let binary = vec![0, 27, 128, 137, 255];
        let encoded = [
            encode_text(before.to_owned()),
            encode_binary(binary.clone()),
            encode_text(after.to_owned()),
        ]
        .concat();
        let expected = [before.as_bytes(), binary.as_slice(), after.as_bytes()].concat();
        assert_eq!(decode_transport(&encoded), expected);
    }

    #[test]
    fn preparation_extracts_each_embedded_runtime_file() {
        let directory = tempfile::tempdir().unwrap();
        let executable = prepare(directory.path()).unwrap();
        assert_eq!(executable, directory.path().join("ssh.exe"));
        for (name, content) in ENGINE_FILES {
            assert_eq!(fs::read(directory.path().join(name)).unwrap(), *content);
        }
    }

    #[test]
    fn preparation_reports_an_unwritable_destination() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let error = prepare(file.path()).unwrap_err();
        assert!(error.contains("ssh.exe"));
    }

    #[test]
    fn shared_runtime_bundle_reuses_verified_cache_pins_binaries_and_leaves_helper_unlocked() {
        let cache_dir = tempfile::tempdir().unwrap();
        let helper_dir = tempfile::tempdir().unwrap();
        let helper_path = helper_dir.path().join("suterm-helper-fixture.exe");
        let helper_bytes = b"MZ-suterm-shared-runtime-helper-fixture-v1";
        fs::write(&helper_path, helper_bytes).unwrap();

        let first = prepare_shared_in(Some(cache_dir.path()), &helper_path).unwrap();
        assert!(!first.reused_from_cache);
        assert!(first.ssh_binary.is_file());
        assert!(first.askpass_binary.is_file());
        assert_eq!(fs::read(&first.askpass_binary).unwrap(), helper_bytes);

        let second = prepare_shared_in(Some(cache_dir.path()), &helper_path).unwrap();
        assert!(Arc::ptr_eq(&first, &second));

        #[cfg(windows)]
        {
            assert!(
                fs::OpenOptions::new().write(true).open(&first.ssh_binary).is_err(),
                "pinned ssh.exe must reject concurrent write opens"
            );
            assert!(
                fs::OpenOptions::new().write(true).open(&first.askpass_binary).is_err(),
                "pinned suterm-askpass.exe must reject concurrent write opens"
            );
            assert!(
                fs::OpenOptions::new().write(true).open(&helper_path).is_ok(),
                "source helper executable must remain unlocked for subsequent rebuilds/updates"
            );
        }

        let digests = embedded_digests().unwrap();
        let (helper_len, helper_sha256) = helper_digest(&helper_path).unwrap();
        let bundle_id = compute_bundle_id(&digests.manifest_sha256, helper_len, &helper_sha256);
        let warm_reopen = open_or_populate_bundle(
            Some(cache_dir.path()),
            &bundle_id,
            digests,
            &helper_path,
            helper_len,
            &helper_sha256,
        )
        .unwrap();
        assert!(warm_reopen.reused_from_cache);
        assert_eq!(warm_reopen.ssh_binary, first.ssh_binary);
        drop(warm_reopen);

        // Tamper recovery on an unpinned cache directory re-populates and re-verifies cleanly.
        let tamper_cache = tempfile::tempdir().unwrap();
        let populated = open_or_populate_bundle(
            Some(tamper_cache.path()),
            &bundle_id,
            digests,
            &helper_path,
            helper_len,
            &helper_sha256,
        )
        .unwrap();
        let tampered_ssh = populated.ssh_binary.clone();
        drop(populated);
        fs::write(&tampered_ssh, b"corrupted-binary").unwrap();

        let healed = open_or_populate_bundle(
            Some(tamper_cache.path()),
            &bundle_id,
            digests,
            &helper_path,
            helper_len,
            &helper_sha256,
        )
        .unwrap();
        assert!(!healed.reused_from_cache);
        assert_eq!(
            fs::read(&healed.ssh_binary).unwrap(),
            ENGINE_FILES
                .iter()
                .find(|(name, _)| *name == "ssh.exe")
                .unwrap()
                .1
        );
    }

    #[test]
    fn concurrent_publish_race_adopts_peer_pinned_bundle_without_removing_target() {
        let race_cache = tempfile::tempdir().unwrap();
        let helper_dir = tempfile::tempdir().unwrap();
        let helper_path = helper_dir.path().join("mock-suterm-race-helper.exe");
        fs::write(&helper_path, b"MZ-mock-suterm-race-helper-payload").unwrap();

        let digests = embedded_digests().unwrap();
        let (helper_len, helper_sha256) = helper_digest(&helper_path).unwrap();
        let bundle_id = compute_bundle_id(&digests.manifest_sha256, helper_len, &helper_sha256);
        let target_dir = race_cache.path().join(&bundle_id);

        // Simulate Process B having already populated its staging directory before Process A
        // atomically publishes and pins target_dir with FILE_SHARE_READ handles.
        let staging_b = race_cache.path().join(".staging-peer-b");
        populate_bundle_directory(&staging_b, &helper_path).unwrap();
        assert!(staging_b.is_dir());

        let winner_a = open_or_populate_bundle(
            Some(race_cache.path()),
            &bundle_id,
            digests,
            &helper_path,
            helper_len,
            &helper_sha256,
        )
        .unwrap();
        assert!(!winner_a.reused_from_cache);

        let contender_b = publish_staged_bundle(
            &staging_b,
            &target_dir,
            digests,
            helper_len,
            &helper_sha256,
        )
        .unwrap();
        assert!(contender_b.reused_from_cache);
        assert_eq!(contender_b.ssh_binary, winner_a.ssh_binary);
        assert!(!staging_b.exists(), "contender staging directory must be cleaned up");
        drop(contender_b);
        drop(winner_a);

        // Also exercise real multi-thread simultaneous cold-start contention on a fresh cache root.
        let parallel_cache = tempfile::tempdir().unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let barrier = std::sync::Arc::clone(&barrier);
            let root = parallel_cache.path().to_path_buf();
            let helper = helper_path.clone();
            let id = bundle_id.clone();
            handles.push(std::thread::spawn(move || {
                barrier.wait();
                open_or_populate_bundle(Some(&root), &id, digests, &helper, helper_len, &helper_sha256)
                    .unwrap()
            }));
        }
        let bundles: Vec<PinnedRuntimeBundle> =
            handles.into_iter().map(|handle| handle.join().unwrap()).collect();
        let expected_target = parallel_cache.path().join(&bundle_id).join("ssh.exe");
        for bundle in &bundles {
            assert_eq!(bundle.ssh_binary, expected_target);
        }
    }
}
