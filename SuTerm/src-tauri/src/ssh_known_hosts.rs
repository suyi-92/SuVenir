use base64::{
    alphabet,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
    Engine as _,
};

const LENIENT_BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new()
        .with_decode_allow_trailing_bits(true)
        .with_decode_padding_mode(DecodePaddingMode::Indifferent),
);
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::str;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const STALE: &str = "主机指纹记录已更改或预览已失效，请重新检查。";
const INVALID_IP: &str = "请输入单独的 IPv4 或 IPv6 地址，不带端口或用户名。";
const INVALID_TARGET: &str = "请输入单独的 IP 地址或主机名，不带端口或用户名。";
const MAX_FILE_SIZE: u64 = 16 * 1024 * 1024;
const HASH_TIMEOUT: &str = "核对哈希主机名超时，未生成预览。";

#[derive(Clone, Debug, PartialEq, Eq)]
enum Target {
    Ip(IpAddr),
    Hostname(String),
}

#[derive(Clone, Serialize)]
pub(crate) struct Preview {
    ip: String,
    count: usize,
    revision: String,
}

#[derive(Default, Serialize)]
pub(crate) struct ForgetResult {
    count: usize,
    errors: Vec<String>,
}

struct Snapshot {
    path: PathBuf,
    original: Option<Vec<u8>>,
    replacement: Vec<u8>,
    count: usize,
}

struct Plan {
    input: String,
    preview: Preview,
    files: Vec<Snapshot>,
}

// A confirmed request can reuse the preview's matching work after checking the
// original bytes again. Each hashed entry may require checking all port numbers.
static PREVIEW: Mutex<Option<Plan>> = Mutex::new(None);

pub(crate) fn selected_file() -> Option<PathBuf> {
    std::env::var_os("SUTERM_SSH_KNOWN_HOSTS")
        .filter(|path| !path.is_empty())
        .map(Into::into)
}

fn user_files() -> Result<Vec<PathBuf>, String> {
    if let Some(path) = selected_file() {
        return std::path::absolute(&path)
            .map(|path| vec![path])
            .map_err(|error| file_error(&path, "无法定位文件", error));
    }
    let mut files = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut push_ssh_dir = |root: PathBuf| {
        if root.as_os_str().is_empty() {
            return;
        }
        let ssh_dir = root.join(".ssh");
        for name in ["known_hosts", "known_hosts2"] {
            let candidate = ssh_dir.join(name);
            let normalized = if cfg!(windows) {
                candidate.to_string_lossy().replace('/', "\\").to_ascii_lowercase()
            } else {
                candidate.to_string_lossy().into_owned()
            };
            if seen.insert(normalized) {
                files.push(candidate);
            }
        }
    };
    push_ssh_dir(profile_directory()?);
    for variable in ["USERPROFILE", "HOME"] {
        if let Some(value) = std::env::var_os(variable) {
            let root = PathBuf::from(value);
            if root.is_absolute() {
                push_ssh_dir(root);
            }
        }
    }
    Ok(files)
}

#[cfg(windows)]
fn profile_directory() -> Result<PathBuf, String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Profile, SHGetKnownFolderPath, KF_FLAG_DEFAULT};

    // OpenSSH obtains the current account's profile even if USERPROFILE was changed.
    let path = unsafe { SHGetKnownFolderPath(&FOLDERID_Profile, KF_FLAG_DEFAULT, None) }
        .map_err(|error| format!("无法确定 SSH 用户目录：{error}"))?;
    if path.is_null() {
        return Err("无法确定 SSH 用户目录。".into());
    }
    let directory = unsafe {
        let directory = OsString::from_wide(path.as_wide());
        CoTaskMemFree(Some(path.as_ptr().cast()));
        directory
    };
    if directory.is_empty() {
        return Err("无法确定 SSH 用户目录。".into());
    }
    Ok(directory.into())
}

#[cfg(not(windows))]
fn profile_directory() -> Result<PathBuf, String> {
    super::home_directory()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| "无法确定 SSH 用户目录。".into())
}

fn file_error(path: &Path, action: &str, error: impl std::fmt::Display) -> String {
    format!("{}：{action}（{error}）", path.display())
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(file_error(path, "无法读取文件状态", error)),
    };
    if !metadata.is_file() {
        return Err(format!(
            "{}：请使用常规的 SSH 主机指纹文件。",
            path.display()
        ));
    }
    let file = File::open(path).map_err(|error| file_error(path, "无法打开主机指纹文件", error))?;
    read_file(path, &file).map(Some)
}

fn read_file(path: &Path, file: &File) -> Result<Vec<u8>, String> {
    let metadata = file
        .metadata()
        .map_err(|error| file_error(path, "无法读取文件状态", error))?;
    if !metadata.is_file() {
        return Err(format!(
            "{}：请使用常规的 SSH 主机指纹文件。",
            path.display()
        ));
    }
    let too_large = || format!("{}：主机指纹文件超过 16 MiB。", path.display());
    if metadata.len() > MAX_FILE_SIZE {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_SIZE + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| file_error(path, "无法读取主机指纹记录", error))?;
    if bytes.len() as u64 > MAX_FILE_SIZE {
        return Err(too_large());
    }
    Ok(bytes)
}

fn parse_ip(input: &str) -> Result<IpAddr, String> {
    input.trim().parse().map_err(|_| INVALID_IP.into())
}

fn parse_target(input: &str, allow_hostname: bool) -> Result<Target, String> {
    let trimmed = input.trim();
    if !allow_hostname {
        return parse_ip(trimmed).map(Target::Ip);
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return Ok(Target::Ip(ip));
    }
    if trimmed.is_empty()
        || trimmed.len() > 253
        || trimmed.starts_with('-')
        || trimmed.starts_with('!')
        || trimmed.bytes().any(|byte| {
            byte.is_ascii_control()
                || byte.is_ascii_whitespace()
                || matches!(
                    byte,
                    b':' | b'[' | b']' | b'@' | b',' | b'*' | b'?' | b'!' | b'|' | b'#' | b'/'
                        | b'\\'
                )
        })
    {
        return Err(INVALID_TARGET.into());
    }
    Ok(Target::Hostname(trimmed.to_ascii_lowercase()))
}

fn literal(token: &[u8], target: &Target) -> bool {
    let Ok(token) = str::from_utf8(token) else {
        return false;
    };
    let address = if let Some(inner) = token.strip_prefix('[') {
        if let Some((address, port)) = inner.split_once("]:") {
            if !port.bytes().all(|byte| byte.is_ascii_digit())
                || !port.parse::<u16>().is_ok_and(|port| port != 0)
            {
                return false;
            }
            address
        } else if let Some(address) = inner.strip_suffix(']') {
            address
        } else {
            return false;
        }
    } else {
        token
    };
    match target {
        Target::Ip(ip) => address.parse::<IpAddr>() == Ok(*ip),
        Target::Hostname(host) => address.eq_ignore_ascii_case(host),
    }
}

fn spellings(input: &str, target: &Target) -> Vec<String> {
    match target {
        Target::Ip(ip) => {
            let canonical = ip.to_string();
            let mut names = vec![canonical.clone()];
            if let IpAddr::V6(address) = ip {
                let mut add = |name| {
                    if !names.contains(&name) {
                        names.push(name);
                    }
                };
                add(input.to_ascii_lowercase());
                add(input.to_owned());
                add(canonical.to_ascii_uppercase());
                // IPv4-mapped addresses can be serialized with a dotted or hex tail.
                if let Some(mapped) = address.to_ipv4_mapped() {
                    let octets = mapped.octets();
                    let high = u16::from_be_bytes([octets[0], octets[1]]);
                    let low = u16::from_be_bytes([octets[2], octets[3]]);
                    add(format!("::ffff:{high:x}:{low:x}"));
                }
            }
            names
        }
        Target::Hostname(host) => {
            let mut names = vec![host.clone()];
            if input != host {
                names.push(input.to_owned());
            }
            names
        }
    }
}

type Sha1Bytes = [u8; 20];

fn decode_hash(token: &[u8]) -> Option<(Sha1Bytes, Sha1Bytes)> {
    let mut fields = token.strip_prefix(b"|1|")?.split(|byte| *byte == b'|');
    let mut salt = [0; 20];
    let mut digest = [0; 20];
    if LENIENT_BASE64.decode_slice(fields.next()?, &mut salt).ok()? != salt.len()
        || LENIENT_BASE64.decode_slice(fields.next()?, &mut digest).ok()? != digest.len()
        || fields.next().is_some()
    {
        return None;
    }
    Some((salt, digest))
}

fn find_hash(
    salt: &Sha1Bytes,
    digest: &Sha1Bytes,
    names: &[String],
    deadline: Instant,
) -> Result<bool, &'static str> {
    let mac = Hmac::<Sha1>::new_from_slice(salt).expect("HMAC accepts a 20-byte salt");
    let matches = |name: &[u8]| {
        let mut mac = mac.clone();
        mac.update(name);
        mac.finalize().into_bytes().as_slice() == digest
    };
    if names.iter().any(|name| matches(name.as_bytes())) {
        return Ok(true);
    }
    for name in names {
        let mut candidate = format!("[{name}]:").into_bytes();
        let prefix = candidate.len();
        candidate.reserve(5);
        for port in 1..=u16::MAX {
            if port % 256 == 1 && Instant::now() >= deadline {
                return Err(HASH_TIMEOUT);
            }
            candidate.truncate(prefix);
            write!(candidate, "{port}").expect("writing to a Vec cannot fail");
            if matches(&candidate) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn host_field(line: &[u8]) -> Option<(usize, usize)> {
    let separator = |byte: &u8| matches!(byte, b' ' | b'\t');
    let start = line.iter().position(|byte| !separator(byte))?;
    if matches!(line[start], b'#' | b'@') {
        return None;
    }
    let end = start + line[start..].iter().position(separator)?;
    let mut fields = line[end..]
        .split(|byte| byte.is_ascii_whitespace())
        .filter(|field| !field.is_empty());
    let kind = fields.next()?;
    let key = fields.next()?;
    if !valid_key_envelope(kind, key) {
        return None;
    }
    Some((start, end))
}

fn valid_key_envelope(kind: &[u8], key: &[u8]) -> bool {
    let Ok(wire) = LENIENT_BASE64.decode(key) else {
        return false;
    };
    let expected_wire_kind: &[u8] = match kind {
        b"rsa-sha2-256" | b"rsa-sha2-512" => b"ssh-rsa",
        other => other,
    };
    // The binary SSH public key begins with its length-prefixed algorithm name.
    let Ok(length) = u32::try_from(expected_wire_kind.len()) else {
        return false;
    };
    wire.starts_with(&length.to_be_bytes())
        && wire.get(4..).is_some_and(|rest| rest.starts_with(expected_wire_kind))
        && wire.len() > 4 + expected_wire_kind.len()
}

fn filter_records(
    original: &[u8],
    target: &Target,
    names: &[String],
    hashes: &mut HashMap<(Sha1Bytes, Sha1Bytes), bool>,
    deadline: Instant,
) -> Result<(Vec<u8>, usize), &'static str> {
    use std::collections::hash_map::Entry;

    let (bom, body) = match original.strip_prefix(b"\xef\xbb\xbf") {
        Some(rest) => (&b"\xef\xbb\xbf"[..], rest),
        None => (&b""[..], original),
    };
    let mut output = Vec::with_capacity(original.len());
    output.extend_from_slice(bom);
    let mut count = 0;
    for line in body.split_inclusive(|byte| *byte == b'\n') {
        let Some((start, end)) = host_field(line) else {
            output.extend_from_slice(line);
            continue;
        };
        let hosts = &line[start..end];
        if hosts.starts_with(b"|") {
            let matched = match decode_hash(hosts).map(|key| hashes.entry(key)) {
                Some(Entry::Occupied(entry)) => *entry.get(),
                Some(Entry::Vacant(entry)) => {
                    let (salt, digest) = *entry.key();
                    *entry.insert(find_hash(&salt, &digest, names, deadline)?)
                }
                None => false,
            };
            if matched {
                count += 1;
            } else {
                output.extend_from_slice(line);
            }
            continue;
        }

        // Do not promote an invalid token to an active hash, marker or comment.
        let tokens = hosts.split(|byte| *byte == b',');
        if tokens
            .clone()
            .any(|token| matches!(token.first(), None | Some(b'|' | b'@' | b'#')))
        {
            output.extend_from_slice(line);
            continue;
        }
        let position = output.len();
        output.extend_from_slice(&line[..start]);
        let mut matched = false;
        let mut kept = false;
        for token in tokens {
            if literal(token, target) {
                matched = true;
            } else {
                if kept {
                    output.push(b',');
                }
                output.extend_from_slice(token);
                kept = true;
            }
        }
        count += usize::from(matched);
        if kept {
            output.extend_from_slice(&line[end..]);
        } else {
            output.truncate(position);
        }
    }
    Ok((output, count))
}

#[cfg(test)]
fn plan(input: &str, paths: Vec<PathBuf>) -> Result<Plan, String> {
    plan_target(input, paths, false)
}

fn plan_target(input: &str, paths: Vec<PathBuf>, allow_hostname: bool) -> Result<Plan, String> {
    let input = input.trim();
    let target = parse_target(input, allow_hostname)?;
    let names = spellings(input, &target);
    let canonical = match &target {
        Target::Ip(ip) => ip.to_string(),
        Target::Hostname(host) => host.clone(),
    };
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut hashes = HashMap::new();
    let mut revision = Sha256::new();
    revision.update(input.as_bytes());
    revision.update([0, u8::from(allow_hostname)]);
    let mut files = Vec::with_capacity(paths.len());
    let mut total = 0;
    for path in paths {
        let original = read(&path)?;
        let (replacement, count) = match &original {
            Some(bytes) => filter_records(bytes, &target, &names, &mut hashes, deadline)
                .map_err(|error| file_error(&path, "无法完成主机指纹预览", error))?,
            None => (Vec::new(), 0),
        };
        let path_bytes = path.as_os_str().as_encoded_bytes();
        revision.update(path_bytes.len().to_le_bytes());
        revision.update(path_bytes);
        revision.update([u8::from(original.is_some())]);
        if let Some(bytes) = &original {
            revision.update(Sha256::digest(bytes));
        }
        total += count;
        files.push(Snapshot {
            path,
            original,
            replacement: if count == 0 { Vec::new() } else { replacement },
            count,
        });
    }
    Ok(Plan {
        input: input.to_owned(),
        preview: Preview {
            ip: canonical,
            count: total,
            revision: format!("{:x}", revision.finalize()),
        },
        files,
    })
}

impl Snapshot {
    fn verify(&self) -> Result<(), String> {
        if read(&self.path)? != self.original {
            return Err(file_error(&self.path, "无法保存", STALE));
        }
        Ok(())
    }

    fn lock(&self) -> Result<File, String> {
        let path = self
            .path
            .canonicalize()
            .unwrap_or_else(|_| self.path.clone());
        let mut name = path.to_string_lossy().into_owned();
        if cfg!(windows) {
            name.make_ascii_lowercase();
        }
        let lock_name = format!(
            "suterm-known-hosts-{:x}.lock",
            Sha256::digest(name.as_bytes())
        );
        let file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(std::env::temp_dir().join(lock_name))
            .map_err(|error| file_error(&self.path, "无法打开主机指纹保存锁", error))?;
        file.try_lock()
            .map_err(|error| file_error(&self.path, "主机指纹正在其他窗口保存", error))?;
        Ok(file)
    }

    fn stage(&self) -> Result<tempfile::NamedTempFile, String> {
        let parent = self.path.parent().ok_or("缺少主机指纹文件所在目录。")?;
        let prepare = || -> io::Result<_> {
            let mut staged = tempfile::Builder::new()
                .prefix(".suterm-known-hosts-")
                .tempfile_in(parent)?;
            staged.write_all(&self.replacement)?;
            staged
                .as_file()
                .set_permissions(fs::metadata(&self.path)?.permissions())?;
            staged.as_file().sync_all()?;
            Ok(staged)
        };
        prepare().map_err(|error| file_error(&self.path, "无法准备更新主机指纹记录", error))
    }

    #[cfg(not(windows))]
    fn commit(&self, stage: tempfile::NamedTempFile) -> Result<Option<String>, String> {
        self.verify()?;
        super::config::edit::replace(stage, &self.path, true)
            .map_err(|error| file_error(&self.path, "无法替换主机指纹文件", error))?;
        Ok(None)
    }

    #[cfg(windows)]
    fn commit(&self, stage: tempfile::NamedTempFile) -> Result<Option<String>, String> {
        use std::os::windows::fs::OpenOptionsExt;

        const FILE_SHARE_READ: u32 = 1;
        const FILE_SHARE_DELETE: u32 = 4;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;

        let parent = self.path.parent().ok_or("缺少主机指纹文件所在目录。")?;
        let backup = tempfile::Builder::new()
            .prefix(".suterm-known-hosts-backup-")
            .tempdir_in(parent)
            .map_err(|error| file_error(&self.path, "无法准备主机指纹备份", error))?;
        let backup_path = backup.path().join("original");
        // Exclude ordinary OpenSSH appends between the last comparison and replacement.
        // Sharing DELETE still allows ReplaceFileW to move the original into the backup.
        let original = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&self.path)
            .map_err(|error| file_error(&self.path, "无法锁定主机指纹文件进行替换", error))?;
        if Some(read_file(&self.path, &original)?) != self.original {
            return Err(file_error(&self.path, "无法保存", STALE));
        }
        let replaced = super::config::edit::replace_existing(stage, &self.path, Some(&backup_path));
        drop(original);

        if let Err(error) = replaced {
            return Err(recover_backup(&self.path, backup, &backup_path, error));
        }
        // Other programs can still rename the path while DELETE is shared. Preserve
        // the actual displaced bytes if they differ from the confirmed preview.
        match read(&backup_path) {
            Ok(Some(bytes)) if Some(bytes.as_slice()) == self.original.as_deref() => {}
            Ok(None) => {
                return Ok(Some(file_error(
                    &self.path,
                    "主机指纹已更新，无法找到临时备份",
                    backup_path.display(),
                )))
            }
            unexpected => {
                let _ = backup.keep();
                return Ok(Some(file_error(
                    &backup_path,
                    "主机指纹已更新，已保留无法核实的备份",
                    unexpected
                        .err()
                        .as_deref()
                        .unwrap_or("替换时文件有外部变动"),
                )));
            }
        }
        Ok(backup
            .close()
            .err()
            .map(|error| file_error(&backup_path, "主机指纹已更新，临时备份清理失败", error)))
    }
}

#[cfg(windows)]
fn recover_backup(
    path: &Path,
    backup: tempfile::TempDir,
    backup_path: &Path,
    error: io::Error,
) -> String {
    let message = file_error(path, "无法替换主机指纹文件", error);
    if matches!(fs::symlink_metadata(backup_path), Err(error) if error.kind() == io::ErrorKind::NotFound)
    {
        return message;
    }

    if matches!(fs::symlink_metadata(path), Err(error) if error.kind() == io::ErrorKind::NotFound)
        && move_without_overwriting(backup_path, path).is_ok()
    {
        return format!("{message}。已恢复原主机指纹文件。");
    }
    let _ = backup.keep();
    format!("{message}。原文件的备份位置为 {}。", backup_path.display())
}

#[cfg(windows)]
fn move_without_overwriting(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "Kernel32")]
    extern "system" {
        fn MoveFileW(source: *const u16, target: *const u16) -> i32;
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    if unsafe { MoveFileW(wide(source).as_ptr(), wide(target).as_ptr()) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn apply(plan: Plan, paths: &[PathBuf]) -> Result<ForgetResult, String> {
    if !plan.files.iter().map(|file| &file.path).eq(paths) {
        return Err(STALE.into());
    }
    let changes: Vec<_> = plan.files.iter().filter(|file| file.count > 0).collect();
    let _locks = changes
        .iter()
        .map(|file| file.lock())
        .collect::<Result<Vec<_>, _>>()?;
    for file in &plan.files {
        file.verify()?;
    }
    let staged = changes
        .iter()
        .map(|file| file.stage())
        .collect::<Result<Vec<_>, _>>()?;
    for file in &plan.files {
        file.verify()?;
    }
    let mut result = ForgetResult::default();
    for (file, stage) in changes.into_iter().zip(staged) {
        match file.commit(stage) {
            Ok(warning) => {
                result.count += file.count;
                result.errors.extend(warning);
            }
            Err(error) if result.count == 0 => return Err(error),
            Err(error) => {
                result.errors.push(error);
                break;
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn ssh_known_hosts_preview(
    ip: String,
    allow_hostname: Option<bool>,
) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let plan = plan_target(&ip, user_files()?, allow_hostname.unwrap_or(false))?;
        let preview = plan.preview.clone();
        *PREVIEW.lock().map_err(|_| "无法保存主机指纹预览。")? = Some(plan);
        Ok(preview)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn ssh_known_hosts_forget(
    ip: String,
    revision: String,
    allow_hostname: Option<bool>,
) -> Result<ForgetResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = parse_target(&ip, allow_hostname.unwrap_or(false))?;
        let canonical = match target {
            Target::Ip(addr) => addr.to_string(),
            Target::Hostname(host) => host,
        };
        let plan = {
            let mut saved = PREVIEW.lock().map_err(|_| "无法读取主机指纹预览。")?;
            if !saved.as_ref().is_some_and(|plan| {
                (plan.input == ip.trim()
                    || plan.preview.ip == ip.trim()
                    || plan.preview.ip == canonical)
                    && plan.preview.revision == revision
            }) {
                return Err(STALE.into());
            }
            saved.take().ok_or(STALE)?
        };
        apply(plan, &user_files()?)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str =
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f";
    const DEFAULT_HASH: &str = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|ih/eFIqKz3d4DITUE+PschUWMm4=";
    const HIGH_PORT_HASH: &str = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|wbPHUWp/KeYv9q9aXQCzrOaASd0=";
    const UNRELATED_HASH: &str = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|hxCBFTEhMATHQzjhiLTB8pqwLsE=";
    const IMPORTED_IPV6_HASH: &str = "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|JZAR2Tbdk1Bbi4awnLaXu3qPRk4=";
    const CANONICAL_IPV6_HASH: &str =
        "|1|AAECAwQFBgcICQoLDA0ODxAREhM=|imQy+7gUpuE3CeKXN+TGRDBAgPI=";

    #[test]
    fn forgets_default_and_all_ports_in_both_files() {
        let dir = tempfile::tempdir().unwrap();
        let files = [
            dir.path().join("known_hosts"),
            dir.path().join("known_hosts2"),
        ];
        let retained = format!(
            "\talias,[192.0.2.18]:22\t{KEY} mixed comment\r\n\
             @revoked 192.0.2.17 {KEY}\r\n\
             @cert-authority [192.0.2.17]:65535 {KEY}\n\
             192.0.2.*,!192.0.2.17 {KEY}\r\n\
             [192.0.2.17]:65536 {KEY}\r\n\
             {UNRELATED_HASH} {KEY}"
        );
        let original = format!(
            "192.0.2.17 {KEY}\n\
             [192.0.2.17]:1 {KEY}\r\n\
             [192.0.2.17]:22 {KEY}\r\n\
             [192.0.2.17]:65535 {KEY}\n{}",
            retained.replacen("alias,", "alias,192.0.2.17,[192.0.2.17]:4200,", 1)
        );
        let other = format!("{DEFAULT_HASH} {KEY}\r\n{HIGH_PORT_HASH} {KEY}\r\n# done\r\n");
        fs::write(&files[0], &original).unwrap();
        fs::write(&files[1], &other).unwrap();
        let plan = plan(" 192.0.2.17 ", files.to_vec()).unwrap();
        assert_eq!(plan.preview.count, 7);
        assert_eq!(fs::read_to_string(&files[0]).unwrap(), original);
        assert_eq!(fs::read_to_string(&files[1]).unwrap(), other);
        let result = apply(plan, &files).unwrap();
        assert_eq!(result.count, 7);
        assert!(result.errors.is_empty());
        assert_eq!(fs::read_to_string(&files[0]).unwrap(), retained);
        assert_eq!(fs::read_to_string(&files[1]).unwrap(), "# done\r\n");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn keeps_bytes_and_uses_canonical_and_supplied_ipv6_spellings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        let prefix = b"\t# comment \xff\r\n\r\n";
        let remaining = format!("alias {KEY} \tkeep comment\r\n[2001:db8::18]:1 {KEY}");
        let contents = format!(
            "{CANONICAL_IPV6_HASH} {KEY}\n{IMPORTED_IPV6_HASH} {KEY}\r\n[2001:DB8:0:0:0:0:0:17]:9823,{}",
            remaining
        );
        fs::write(&path, [prefix.as_slice(), contents.as_bytes()].concat()).unwrap();
        let plan = plan("2001:0db8::17", vec![path.clone()]).unwrap();
        assert_eq!(plan.preview.ip, "2001:db8::17");
        assert_eq!(plan.preview.count, 3);
        let result = apply(plan, std::slice::from_ref(&path)).unwrap();
        assert_eq!(result.count, 3);
        assert_eq!(
            fs::read(path).unwrap(),
            [prefix.as_slice(), remaining.as_bytes()].concat()
        );
    }

    #[test]
    fn preserves_malformed_records_without_creating_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        let missing = dir.path().join("known_hosts2");
        let original = format!(
            "192.0.2.17 ssh-ed25519\r\n\
             192.0.2.17 ssh-ed25519 badblob\n\
             192.0.2.17,{UNRELATED_HASH} {KEY}\n\
             192.0.2.17,#invalid {KEY}\n\
             192.0.2.17, {KEY}\n\
             |1|bad|hash {KEY}"
        );
        fs::write(&path, &original).unwrap();
        let files = [path.clone(), missing.clone()];
        let plan = plan("192.0.2.17", files.to_vec()).unwrap();
        assert_eq!(plan.preview.count, 0);
        let result = apply(plan, &files).unwrap();
        assert_eq!(result.count, 0);
        assert_eq!(fs::read_to_string(path).unwrap(), original);
        assert!(!missing.exists());
    }

    #[test]
    fn rechecks_every_file_before_applying_any_change() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("known_hosts");
        let second = dir.path().join("known_hosts2");
        let files = [first.clone(), second.clone()];
        let original = format!("192.0.2.17 {KEY}\r\n");
        fs::write(&first, &original).unwrap();
        let plan = plan("192.0.2.17", files.to_vec()).unwrap();
        fs::write(&second, "# written by OpenSSH\r\n").unwrap();
        let Err(error) = apply(plan, &files) else {
            panic!("stale preview succeeded");
        };
        assert!(error.contains(STALE));
        assert_eq!(fs::read_to_string(first).unwrap(), original);
        assert_eq!(
            fs::read_to_string(second).unwrap(),
            "# written by OpenSSH\r\n"
        );
    }

    #[cfg(windows)]
    #[test]
    fn held_windows_append_handle_prevents_replacement() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("known_hosts");
        let original = format!("192.0.2.17 {KEY}\r\n");
        fs::write(&file, &original).unwrap();
        let paths = [file.clone()];
        let prepared = plan("192.0.2.17", paths.to_vec()).unwrap();
        let mut writer = fs::OpenOptions::new().append(true).open(&file).unwrap();
        let Err(error) = apply(prepared, &paths) else {
            panic!("replaced a file with a writer still open");
        };
        assert!(error.contains("无法锁定主机指纹文件进行替换"));
        writeln!(writer, "# retained").unwrap();
        drop(writer);
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            format!("{original}# retained\n")
        );
        let prepared = plan("192.0.2.17", paths.to_vec()).unwrap();
        assert_eq!(apply(prepared, &paths).unwrap().count, 1);
        assert_eq!(fs::read_to_string(file).unwrap(), "# retained\n");
    }

    #[cfg(windows)]
    #[test]
    fn replacement_recovery_restores_backup_without_overwriting() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("known_hosts");
        let backup = tempfile::tempdir_in(dir.path()).unwrap();
        let prior = backup.path().join("original");
        fs::write(&prior, "previous").unwrap();
        // Simulate ReplaceFileW moving the original to backup and then failing.
        let error = io::Error::from_raw_os_error(1177);
        let message = recover_backup(&target, backup, &prior, error);
        assert!(message.contains("已恢复原主机指纹文件"));
        assert_eq!(fs::read_to_string(&target).unwrap(), "previous");
        assert!(!prior.exists());

        let backup = tempfile::tempdir_in(dir.path()).unwrap();
        let prior = backup.path().join("original");
        fs::write(&prior, "previous").unwrap();
        fs::write(&target, "external").unwrap();
        let error = io::Error::from_raw_os_error(1177);
        let message = recover_backup(&target, backup, &prior, error);
        assert!(message.contains(&prior.display().to_string()));
        assert_eq!(fs::read_to_string(&target).unwrap(), "external");
        assert_eq!(fs::read_to_string(prior).unwrap(), "previous");
    }

    #[test]
    fn expired_hash_scan_returns_an_error() {
        let (salt, digest) = decode_hash(UNRELATED_HASH.as_bytes()).unwrap();
        let target = Target::Ip(parse_ip("192.0.2.17").unwrap());
        let names = spellings("192.0.2.17", &target);
        assert_eq!(
            find_hash(&salt, &digest, &names, Instant::now()),
            Err(HASH_TIMEOUT)
        );
    }

    #[test]
    fn requires_a_single_bare_ip_address() {
        for invalid in [
            "",
            "host.example",
            "dev@192.0.2.17",
            "192.0.2.17:22",
            "[::1]",
            "[::1]:22",
            "fe80::1%4",
            "192.0.2.1 192.0.2.2",
        ] {
            assert_eq!(parse_ip(invalid).unwrap_err(), INVALID_IP);
        }
        assert!(parse_ip("2001:db8::5").unwrap().is_ipv6());
        assert!(parse_ip(" 192.0.2.17 ").unwrap().is_ipv4());
    }

    #[test]
    fn forgets_hostname_records_across_ports_and_rejects_invalid_hostnames() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        let retained = format!("other.example {KEY}\n");
        let original = format!(
            "Connect.Example.COM {KEY}\n\
             [connect.example.com]:31234 {KEY}\r\n\
             alias,CONNECT.example.com,192.0.2.99 {KEY}\n\
             {retained}"
        );
        fs::write(&path, &original).unwrap();
        let prepared = plan_target("Connect.Example.COM", vec![path.clone()], true).unwrap();
        assert_eq!(prepared.preview.ip, "connect.example.com");
        assert_eq!(prepared.preview.count, 3);
        let result = apply(prepared, std::slice::from_ref(&path)).unwrap();
        assert_eq!(result.count, 3);
        assert!(result.errors.is_empty());
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            format!("alias,192.0.2.99 {KEY}\n{retained}")
        );

        for invalid in ["", "dev@host.example", "host.example:22", "*.example.com", "a b"] {
            assert_eq!(parse_target(invalid, true).unwrap_err(), INVALID_TARGET);
        }
    }

    #[test]
    fn matches_utf8_bom_bracketed_bare_addresses_and_rsa_sha2_envelopes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("known_hosts");
        let rsa_wire = [
            &7u32.to_be_bytes()[..],
            b"ssh-rsa",
            &[1, 2, 3, 4],
        ]
        .concat();
        let unpadded_rsa = LENIENT_BASE64.encode(&rsa_wire).trim_end_matches('=').to_owned();
        let original = format!(
            "\u{feff}216.36.89.73 {KEY}\r\n\
             [216.36.89.73] rsa-sha2-512 {unpadded_rsa}\r\n\
             198.51.100.8 {KEY}\r\n"
        );
        fs::write(&path, original.as_bytes()).unwrap();
        let prepared = plan("216.36.89.73", vec![path.clone()]).unwrap();
        assert_eq!(prepared.preview.count, 2);
        let result = apply(prepared, std::slice::from_ref(&path)).unwrap();
        assert_eq!(result.count, 2);
        assert_eq!(
            fs::read(&path).unwrap(),
            format!("\u{feff}198.51.100.8 {KEY}\r\n").into_bytes()
        );
    }
}
