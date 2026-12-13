use crate::ssh;
use crate::ssh::config::{
    self, edit, explicit_alias, include_paths, split_arguments, split_keyword, user_and_system,
    validate, MAX_CONFIG_BYTES, MAX_CONFIG_FILES, MAX_INCLUDE_DEPTH,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, WebviewWindow};

const MAX_KNOWN_HOSTS_BYTES: usize = 16 * 1024 * 1024;
const MAX_BACKUP_FILE_BYTES: usize = 34 * 1024 * 1024;
const MAX_APP_ROLLBACK_BYTES: usize = 24 * 1024 * 1024;
const MAX_EXTERNAL_REFS: usize = 512;
const MAX_ROLLBACK_DIRS: usize = 10;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshBackupFile {
    pub relative_path: String,
    pub is_root: bool,
    pub content: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KnownHostsBackupFile {
    pub name: String,
    pub content: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExternalReference {
    pub kind: String,
    pub path: String,
    pub source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SshBackupBundle {
    pub source_home_path: String,
    pub custom_config_path: bool,
    pub custom_known_hosts_path: bool,
    pub config_files: Vec<SshBackupFile>,
    pub known_hosts_files: Vec<KnownHostsBackupFile>,
    pub external_references: Vec<ExternalReference>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RestoreMode {
    Replace,
    Merge,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExternalCheckResult {
    pub kind: String,
    pub path: String,
    pub remapped_path: String,
    pub source: String,
    pub exists: bool,
    pub checkable: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileRestorePlan {
    pub kind: String,
    pub relative_path: String,
    pub target_path: String,
    pub action: String,
    pub added_hosts: Vec<String>,
    pub skipped_hosts: Vec<String>,
    pub skipped_wildcards: usize,
    pub added_known_hosts: usize,
    pub skipped_known_hosts: usize,
    pub remapped_paths: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshRestorePreview {
    pub target_home_path: String,
    pub expected_target_digest: String,
    pub files: Vec<FileRestorePlan>,
    pub external_checks: Vec<ExternalCheckResult>,
    pub warnings: Vec<String>,
    pub remapped_path_count: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SshRestoreReport {
    pub rollback_dir: Option<String>,
    pub files_written: usize,
    pub added_hosts: usize,
    pub skipped_hosts: usize,
    pub added_known_hosts: usize,
    pub remapped_path_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedBackupFile {
    pub file_name: String,
    pub content: String,
}

struct PlannedWrite {
    plan: FileRestorePlan,
    target_path: PathBuf,
    new_content: Option<String>,
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn contains_private_key_marker(text: &str) -> bool {
    (text.contains("-----BEGIN ") && text.contains("PRIVATE KEY-----"))
        || text.contains("PuTTY-User-Key-File-")
}

fn is_reparse_or_symlink(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Ok(true);
            }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
                if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("无法检查路径 {} 的属性：{error}", path.display())),
    }
}

fn ensure_no_reparse_chain(root: &Path, target: &Path) -> Result<(), String> {
    if is_reparse_or_symlink(root)? {
        return Err(format!("安全保护：目录 {} 为符号链接或重解析点，已中止操作。", root.display()));
    }
    if let Ok(rel) = target.strip_prefix(root) {
        let mut cursor = root.to_path_buf();
        for comp in rel.components() {
            cursor.push(comp);
            if is_reparse_or_symlink(&cursor)? {
                return Err(format!("安全保护：路径 {} 为符号链接或重解析点，已中止操作。", cursor.display()));
            }
        }
    } else if is_reparse_or_symlink(target)? {
        return Err(format!("安全保护：路径 {} 为符号链接或重解析点，已中止操作。", target.display()));
    }
    Ok(())
}

fn read_bounded_utf8(path: &Path, limit: usize, label: &str) -> Result<String, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| format!("无法打开{label}（{}）：{e}", path.display()))?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("无法读取{label}（{}）：{e}", path.display()))?;
    if bytes.len() > limit {
        return Err(format!("{label} 超过 {} 字节上限。", limit));
    }
    String::from_utf8(bytes).map_err(|_| format!("{label} 不是有效的 UTF-8 文本。"))
}

fn validate_relative_ssh_path(relative: &str, is_root: bool) -> Result<(), String> {
    if is_root && (relative == "config" || relative == "custom-root") {
        return Ok(());
    }
    if relative.is_empty()
        || relative.len() > 256
        || relative.starts_with('/')
        || relative.ends_with('/')
        || relative.contains('\\')
        || relative.contains(':')
        || relative.chars().any(|c| c.is_control())
    {
        return Err(format!("SSH 配置文件相对路径无效：{relative}"));
    }
    let reserved = [
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];
    for segment in relative.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." || segment.ends_with(['.', ' ']) {
            return Err(format!("SSH 配置文件相对路径含非法片段：{relative}"));
        }
        let stem = segment.split('.').next().unwrap_or(segment).to_ascii_uppercase();
        if reserved.contains(&stem.as_str()) {
            return Err(format!("SSH 配置文件路径含 Windows 保留名称：{relative}"));
        }
    }
    let lower = relative.to_ascii_lowercase();
    if lower == "known_hosts" || lower == "known_hosts2" {
        return Err("SSH 配置文件路径不能覆盖 known_hosts。".into());
    }
    Ok(())
}

fn validate_known_hosts_name(name: &str) -> Result<(), String> {
    if matches!(name, "known_hosts" | "known_hosts2" | "custom-known-hosts") {
        Ok(())
    } else {
        Err(format!("known_hosts 文件名无效：{name}"))
    }
}

fn push_external_ref(
    refs: &mut Vec<ExternalReference>,
    seen: &mut HashSet<(String, String)>,
    kind: &str,
    path: String,
    source: String,
) {
    if refs.len() >= MAX_EXTERNAL_REFS || path.trim().is_empty() {
        return;
    }
    let key = (kind.to_owned(), path.to_ascii_lowercase());
    if seen.insert(key) {
        refs.push(ExternalReference {
            kind: kind.to_owned(),
            path,
            source,
        });
    }
}

fn collect_ssh_from_dirs(
    home: &Path,
    selected_config: Option<&Path>,
    selected_known_hosts: Option<&Path>,
    system_config: Option<&Path>,
) -> Result<SshBackupBundle, String> {
    let ssh_dir = home.join(".ssh");
    let canonical_ssh_dir = fs::canonicalize(&ssh_dir).ok();
    let root_path = selected_config
        .map(Path::to_path_buf)
        .unwrap_or_else(|| ssh_dir.join("config"));

    let mut config_files = Vec::new();
    let mut external_references = Vec::new();
    let mut seen_refs = HashSet::new();
    let mut warnings = Vec::new();
    let mut seen_paths = HashSet::new();
    let mut remaining_bytes = MAX_CONFIG_BYTES;

    #[allow(clippy::too_many_arguments)]
    fn walk_config(
        path: &Path,
        is_root: bool,
        depth: usize,
        home: &Path,
        ssh_dir: &Path,
        canonical_ssh_dir: Option<&Path>,
        custom_root: bool,
        remaining_bytes: &mut usize,
        seen_paths: &mut HashSet<PathBuf>,
        config_files: &mut Vec<SshBackupFile>,
        external_references: &mut Vec<ExternalReference>,
        seen_refs: &mut HashSet<(String, String)>,
        warnings: &mut Vec<String>,
    ) -> Result<(), String> {
        if depth >= MAX_INCLUDE_DEPTH || config_files.len() >= MAX_CONFIG_FILES {
            warnings.push("SSH 配置 Include 层级或文件数量达到上限，部分子文件未纳入备份。".into());
            return Ok(());
        }
        if is_reparse_or_symlink(path)? {
            warnings.push(format!(
                "已跳过符号链接或重解析点配置文件：{}",
                edit::display_path(path)
            ));
            return Ok(());
        }
        if !path.is_file() {
            return Ok(());
        }
        let canonical = fs::canonicalize(path)
            .map_err(|e| format!("无法规范化 SSH 配置路径（{}）：{e}", path.display()))?;
        if !seen_paths.insert(canonical.clone()) {
            return Ok(());
        }

        let relative_path = if is_root {
            if custom_root {
                "custom-root".to_owned()
            } else {
                "config".to_owned()
            }
        } else {
            let under_ssh = canonical_ssh_dir
                .and_then(|base| canonical.strip_prefix(base).ok())
                .map(|rel| {
                    rel.components()
                        .filter_map(|c| match c {
                            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
                            _ => None,
                        })
                        .collect::<Vec<_>>()
                        .join("/")
                });
            match under_ssh {
                Some(rel) if validate_relative_ssh_path(&rel, false).is_ok() => rel,
                _ => {
                    let display = edit::display_path(&canonical);
                    push_external_ref(
                        external_references,
                        seen_refs,
                        "external-include",
                        display.clone(),
                        "SSH Include".into(),
                    );
                    warnings.push(format!(
                        "外部 Include 配置文件位于 ~/.ssh 之外，未打包进备份：{display}"
                    ));
                    return Ok(());
                }
            }
        };

        let content = read_bounded_utf8(&canonical, *remaining_bytes, "SSH 配置文件")?;
        if contains_private_key_marker(&content) {
            warnings.push(format!(
                "检测到私钥内容并已按安全策略跳过：{}",
                edit::display_path(&canonical)
            ));
            return Ok(());
        }
        *remaining_bytes = remaining_bytes.saturating_sub(content.len());
        let sha256 = sha256_hex(content.as_bytes());
        let source_label = relative_path.clone();

        let mut child_includes = Vec::new();
        let program_data = std::env::var_os("ProgramData").map(PathBuf::from);
        for line in content.trim_start_matches('\u{feff}').lines() {
            let line = line.trim_end_matches([' ', '\t', '\r', '\n', '\u{000c}']);
            let trimmed = line.trim_start();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let Ok((keyword, raw_args)) = split_keyword(line).and_then(|(k, a)| {
                if k.is_empty() {
                    split_keyword(a)
                } else {
                    Ok((k, a))
                }
            }) else {
                continue;
            };
            if keyword.is_empty() || keyword.starts_with('#') || raw_args.is_empty() {
                continue;
            }
            let Ok(arguments) = split_arguments(raw_args) else {
                continue;
            };
            if arguments.is_empty() {
                continue;
            }
            match keyword.as_str() {
                "include" => {
                    for pattern in arguments {
                        if pattern.contains('%') || pattern.contains("${") {
                            warnings.push(format!(
                                "Include 含动态路径，未静态打包：{pattern}"
                            ));
                            continue;
                        }
                        if let Ok(paths) = include_paths(&pattern, home, ssh_dir, program_data.as_deref()) {
                            child_includes.extend(paths);
                        }
                    }
                }
                "identityfile" => {
                    let value = arguments[0].clone();
                    if !value.eq_ignore_ascii_case("none") {
                        push_external_ref(
                            external_references,
                            seen_refs,
                            "identity-file",
                            value,
                            format!("SSH config ({source_label})"),
                        );
                    }
                }
                "proxycommand" => {
                    let cmd = arguments[0].clone();
                    if !cmd.eq_ignore_ascii_case("none") {
                        push_external_ref(
                            external_references,
                            seen_refs,
                            "proxy-program",
                            cmd,
                            format!("SSH ProxyCommand ({source_label})"),
                        );
                    }
                }
                _ => {}
            }
        }

        config_files.push(SshBackupFile {
            relative_path,
            is_root,
            content,
            sha256,
        });

        for child in child_includes {
            walk_config(
                &child,
                false,
                depth + 1,
                home,
                ssh_dir,
                canonical_ssh_dir,
                custom_root,
                remaining_bytes,
                seen_paths,
                config_files,
                external_references,
                seen_refs,
                warnings,
            )?;
        }
        Ok(())
    }

    if root_path.exists() {
        walk_config(
            &root_path,
            true,
            0,
            home,
            &ssh_dir,
            canonical_ssh_dir.as_deref(),
            selected_config.is_some(),
            &mut remaining_bytes,
            &mut seen_paths,
            &mut config_files,
            &mut external_references,
            &mut seen_refs,
            &mut warnings,
        )?;
    }

    if let Some(sys) = system_config.filter(|p| p.is_file() && selected_config.is_none()) {
        push_external_ref(
            &mut external_references,
            &mut seen_refs,
            "system-config",
            edit::display_path(sys),
            "系统级 OpenSSH 配置（仅提示，不覆盖）".into(),
        );
    }

    let mut known_hosts_files = Vec::new();
    let kh_candidates: Vec<(String, PathBuf)> = if let Some(custom) = selected_known_hosts {
        vec![("custom-known-hosts".into(), custom.to_path_buf())]
    } else {
        vec![
            ("known_hosts".into(), ssh_dir.join("known_hosts")),
            ("known_hosts2".into(), ssh_dir.join("known_hosts2")),
        ]
    };

    for (name, path) in kh_candidates {
        if is_reparse_or_symlink(&path)? {
            warnings.push(format!(
                "已跳过符号链接 known_hosts 文件：{}",
                edit::display_path(&path)
            ));
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let content = read_bounded_utf8(&path, MAX_KNOWN_HOSTS_BYTES, &name)?;
        if contains_private_key_marker(&content) {
            warnings.push(format!("检测到 {name} 中含私钥标记，已按安全策略跳过。"));
            continue;
        }
        let sha256 = sha256_hex(content.as_bytes());
        known_hosts_files.push(KnownHostsBackupFile {
            name,
            content,
            sha256,
        });
    }

    Ok(SshBackupBundle {
        source_home_path: edit::display_path(home),
        custom_config_path: selected_config.is_some(),
        custom_known_hosts_path: selected_known_hosts.is_some(),
        config_files,
        known_hosts_files,
        external_references,
        warnings,
    })
}

fn normalized_home_variants(home: &str) -> Vec<String> {
    let trimmed = home.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return Vec::new();
    }
    let back = trimmed.replace('/', "\\");
    let fwd = trimmed.replace('\\', "/");
    if back == fwd {
        vec![back]
    } else {
        vec![back, fwd]
    }
}

fn same_home(left: &str, right: &str) -> bool {
    let a = left.trim().trim_end_matches(['/', '\\']).replace('\\', "/");
    let b = right.trim().trim_end_matches(['/', '\\']).replace('\\', "/");
    if cfg!(windows) {
        a.eq_ignore_ascii_case(&b)
    } else {
        a == b
    }
}

fn replace_home_prefix_in_text(
    text: &str,
    source_home: &str,
    target_home: &str,
) -> (String, usize) {
    if source_home.trim().is_empty() || target_home.trim().is_empty() || same_home(source_home, target_home) {
        return (text.to_owned(), 0);
    }
    let variants = normalized_home_variants(source_home);
    if variants.is_empty() {
        return (text.to_owned(), 0);
    }
    let target_back = target_home.trim().trim_end_matches(['/', '\\']).replace('/', "\\");
    let target_fwd = target_home.trim().trim_end_matches(['/', '\\']).replace('\\', "/");

    let mut out = String::with_capacity(text.len());
    let mut index = 0usize;
    let mut count = 0usize;
    let bytes = text.as_bytes();

    while index < bytes.len() {
        let mut matched: Option<(usize, bool)> = None;
        for variant in &variants {
            let vlen = variant.len();
            if index + vlen > bytes.len() {
                continue;
            }
            let slice = &text[index..index + vlen];
            let eq = if cfg!(windows) {
                slice.eq_ignore_ascii_case(variant)
            } else {
                slice == variant
            };
            if !eq {
                continue;
            }
            // Must be at path boundary: preceded by start, whitespace, quote, '=', or ','
            let prev_ok = index == 0
                || matches!(
                    bytes[index - 1],
                    b' ' | b'\t' | b'"' | b'\'' | b'=' | b','
                );
            // Must be followed by path separator or end/quote/whitespace
            let next_byte = bytes.get(index + vlen).copied();
            let next_ok = matches!(
                next_byte,
                None | Some(b'\\' | b'/' | b'"' | b'\'' | b' ' | b'\t' | b'\r' | b'\n')
            );
            if prev_ok && next_ok {
                let use_fwd = variant.contains('/') || next_byte == Some(b'/');
                matched = Some((vlen, use_fwd));
                break;
            }
        }
        if let Some((vlen, use_fwd)) = matched {
            out.push_str(if use_fwd { &target_fwd } else { &target_back });
            index += vlen;
            count += 1;
        } else {
            let ch = text[index..].chars().next().unwrap();
            out.push(ch);
            index += ch.len_utf8();
        }
    }
    (out, count)
}

fn remap_ssh_config_home(
    content: &str,
    source_home: &str,
    target_home: &str,
) -> (String, usize) {
    if source_home.trim().is_empty() || same_home(source_home, target_home) {
        return (content.to_owned(), 0);
    }
    let has_bom = content.starts_with('\u{feff}');
    let body = content.strip_prefix('\u{feff}').unwrap_or(content);
    let mut output = String::with_capacity(content.len());
    if has_bom {
        output.push('\u{feff}');
    }
    let mut total_remapped = 0usize;
    let mut cursor = 0usize;
    while cursor < body.len() {
        let rest = &body[cursor..];
        let (line, ending) = if let Some(pos) = rest.find('\n') {
            if pos > 0 && rest.as_bytes()[pos - 1] == b'\r' {
                (&rest[..pos - 1], "\r\n")
            } else {
                (&rest[..pos], "\n")
            }
        } else {
            (rest, "")
        };
        cursor += line.len() + ending.len();

        let trimmed = line.trim_start();
        let should_remap = if trimmed.is_empty() || trimmed.starts_with('#') {
            false
        } else if let Ok((keyword, args)) = split_keyword(line).and_then(|(k, a)| {
            if k.is_empty() {
                split_keyword(a)
            } else {
                Ok((k, a))
            }
        }) {
            !args.is_empty()
                && matches!(
                    keyword.as_str(),
                    "identityfile"
                        | "include"
                        | "userknownhostsfile"
                        | "certificatefile"
                        | "controlpath"
                        | "proxycommand"
                )
        } else {
            false
        };

        if should_remap {
            let (remapped, n) = replace_home_prefix_in_text(line, source_home, target_home);
            total_remapped += n;
            output.push_str(&remapped);
        } else {
            output.push_str(line);
        }
        output.push_str(ending);
    }
    (output, total_remapped)
}

fn remap_single_path(path: &str, source_home: &str, target_home: &Path) -> String {
    let target_home_str = edit::display_path(target_home);
    if let Some(rel) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        return edit::display_path(&target_home.join(rel));
    }
    let (remapped, _) = replace_home_prefix_in_text(path, source_home, &target_home_str);
    remapped
}

fn check_external_reference(
    item: &ExternalReference,
    source_home: &str,
    target_home: &Path,
) -> ExternalCheckResult {
    let remapped = remap_single_path(&item.path, source_home, target_home);
    if item.kind == "identity-file" && (item.path.contains('%') || item.path.contains("${")) {
        return ExternalCheckResult {
            kind: item.kind.clone(),
            path: item.path.clone(),
            remapped_path: remapped,
            source: item.source.clone(),
            exists: true,
            checkable: false,
        };
    }
    let exists = match item.kind.as_str() {
        "proxy-program" | "trigger-program" => {
            let p = Path::new(&remapped);
            if p.is_absolute() || remapped.contains(['/', '\\']) {
                p.is_file()
            } else {
                find_in_path(&remapped)
            }
        }
        _ => Path::new(&remapped).is_file(),
    };
    ExternalCheckResult {
        kind: item.kind.clone(),
        path: item.path.clone(),
        remapped_path: remapped,
        source: item.source.clone(),
        exists,
        checkable: true,
    }
}

fn find_in_path(command: &str) -> bool {
    let Some(path_var) = std::env::var_os("PATH") else {
        return false;
    };
    for dir in std::env::split_paths(&path_var) {
        if dir.join(command).is_file() {
            return true;
        }
        #[cfg(windows)]
        if !command.to_ascii_lowercase().ends_with(".exe")
            && dir.join(format!("{command}.exe")).is_file()
        {
            return true;
        }
    }
    false
}

#[derive(Debug)]
struct ParsedConfigBlocks {
    preamble_includes: Vec<String>,
    blocks: Vec<ConfigBlock>,
}

#[derive(Debug)]
struct ConfigBlock {
    is_wildcard_or_match: bool,
    aliases: Vec<String>,
    text: String,
}

fn parse_config_blocks(content: &str) -> ParsedConfigBlocks {
    let body = content.strip_prefix('\u{feff}').unwrap_or(content);
    let lines: Vec<&str> = body.lines().collect();
    let mut preamble_includes = Vec::new();
    let mut blocks = Vec::new();
    let mut current: Option<(bool, Vec<String>, Vec<&str>)> = None;

    for &line in &lines {
        let clean = line.trim_end_matches([' ', '\t', '\r', '\n', '\u{000c}']);
        let trimmed = clean.trim_start();
        let parsed = if trimmed.is_empty() || trimmed.starts_with('#') {
            None
        } else {
            split_keyword(clean)
                .and_then(|(k, a)| if k.is_empty() { split_keyword(a) } else { Ok((k, a)) })
                .ok()
                .and_then(|(k, a)| {
                    if k.is_empty() || k.starts_with('#') || a.is_empty() {
                        None
                    } else {
                        split_arguments(a).ok().map(|args| (k, args))
                    }
                })
        };

        if let Some((ref keyword, ref args)) = parsed {
            if keyword == "host" || keyword == "match" {
                if let Some((is_wild, aliases, mut block_lines)) = current.take() {
                    while block_lines.last().is_some_and(|l| l.trim().is_empty()) {
                        block_lines.pop();
                    }
                    blocks.push(ConfigBlock {
                        is_wildcard_or_match: is_wild,
                        aliases,
                        text: block_lines.join("\n"),
                    });
                }
                let is_wild = keyword == "match"
                    || args.is_empty()
                    || args.iter().any(|a| !explicit_alias(a));
                let aliases = if keyword == "host" {
                    args.iter()
                        .filter(|a| explicit_alias(a))
                        .cloned()
                        .collect()
                } else {
                    Vec::new()
                };
                current = Some((is_wild, aliases, vec![line]));
                continue;
            }
            if keyword == "include" && current.is_none() {
                preamble_includes.push(line.trim().to_owned());
            }
        }

        if let Some((_, _, ref mut block_lines)) = current {
            block_lines.push(line);
        }
    }

    if let Some((is_wild, aliases, mut block_lines)) = current.take() {
        while block_lines.last().is_some_and(|l| l.trim().is_empty()) {
            block_lines.pop();
        }
        blocks.push(ConfigBlock {
            is_wildcard_or_match: is_wild,
            aliases,
            text: block_lines.join("\n"),
        });
    }

    ParsedConfigBlocks {
        preamble_includes,
        blocks,
    }
}

fn first_wildcard_offset(body: &str) -> Option<usize> {
    let mut offset = 0usize;
    while offset < body.len() {
        let rest = &body[offset..];
        let line_len = rest.find('\n').map_or(rest.len(), |i| i + 1);
        let line = rest[..line_len].trim_end_matches([' ', '\t', '\r', '\n', '\u{000c}']);
        let trimmed = line.trim_start();
        if !trimmed.is_empty() && !trimmed.starts_with('#') {
            if let Ok((keyword, args)) = split_keyword(line).and_then(|(k, a)| {
                if k.is_empty() {
                    split_keyword(a)
                } else {
                    Ok((k, a))
                }
            }) {
                if keyword == "match" {
                    return Some(offset);
                }
                if keyword == "host" {
                    if let Ok(pats) = split_arguments(args) {
                        if pats.iter().any(|p| p.contains(['*', '?'])) {
                            return Some(offset);
                        }
                    }
                }
            }
        }
        offset += line_len;
    }
    None
}

fn detect_newline(content: &str) -> &'static str {
    if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn merge_ssh_config_text(
    existing: &str,
    incoming: &str,
    existing_aliases: &HashSet<String>,
) -> (String, Vec<String>, Vec<String>, usize) {
    let parsed_incoming = parse_config_blocks(incoming);
    let parsed_existing = parse_config_blocks(existing);
    let existing_includes: HashSet<String> = parsed_existing
        .preamble_includes
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let mut seen_aliases = existing_aliases.clone();
    for block in &parsed_existing.blocks {
        for alias in &block.aliases {
            seen_aliases.insert(alias.to_ascii_lowercase());
        }
    }

    let mut added_blocks = Vec::new();
    let mut added_hosts = Vec::new();
    let mut skipped_hosts = Vec::new();
    let mut skipped_wildcards = 0usize;

    for block in parsed_incoming.blocks {
        if block.is_wildcard_or_match {
            skipped_wildcards += 1;
            continue;
        }
        let conflicting: Vec<String> = block
            .aliases
            .iter()
            .filter(|a| seen_aliases.contains(&a.to_ascii_lowercase()))
            .cloned()
            .collect();
        if !conflicting.is_empty() {
            skipped_hosts.extend(conflicting);
            continue;
        }
        for alias in &block.aliases {
            seen_aliases.insert(alias.to_ascii_lowercase());
            added_hosts.push(alias.clone());
        }
        added_blocks.push(block.text);
    }

    let mut added_includes = Vec::new();
    for inc in parsed_incoming.preamble_includes {
        if !existing_includes.contains(&inc.to_ascii_lowercase()) {
            added_includes.push(inc);
        }
    }

    if added_blocks.is_empty() && added_includes.is_empty() {
        return (
            existing.to_owned(),
            added_hosts,
            skipped_hosts,
            skipped_wildcards,
        );
    }

    let nl = detect_newline(existing);
    let has_bom = existing.starts_with('\u{feff}');
    let mut body = existing.strip_prefix('\u{feff}').unwrap_or(existing).to_owned();

    if !added_blocks.is_empty() {
        let formatted_blocks = added_blocks
            .iter()
            .map(|b| b.replace('\n', nl))
            .collect::<Vec<_>>()
            .join(&format!("{nl}{nl}"));

        if let Some(pos) = first_wildcard_offset(&body) {
            let before = body[..pos].trim_end_matches(['\r', '\n']);
            let after = &body[pos..];
            let mut next = String::new();
            if !before.is_empty() {
                next.push_str(before);
                next.push_str(nl);
                next.push_str(nl);
            }
            next.push_str(&formatted_blocks);
            next.push_str(nl);
            next.push_str(nl);
            next.push_str(after);
            body = next;
        } else {
            let trimmed = body.trim_end_matches(['\r', '\n']);
            let mut next = String::new();
            if !trimmed.is_empty() {
                next.push_str(trimmed);
                next.push_str(nl);
                next.push_str(nl);
            }
            next.push_str(&formatted_blocks);
            next.push_str(nl);
            body = next;
        }
    }

    if !added_includes.is_empty() {
        let header = added_includes.join(nl);
        let mut next = String::new();
        next.push_str(&header);
        next.push_str(nl);
        if !body.trim().is_empty() {
            next.push_str(nl);
            next.push_str(&body);
        }
        body = next;
    }

    let mut result = String::with_capacity(body.len() + 3);
    if has_bom {
        result.push('\u{feff}');
    }
    result.push_str(&body);
    (result, added_hosts, skipped_hosts, skipped_wildcards)
}

fn merge_known_hosts_text(existing: &str, incoming: &str) -> (String, usize, usize) {
    let nl = detect_newline(existing);
    let mut seen: HashSet<String> = existing
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_owned)
        .collect();
    let mut to_append = Vec::new();
    let mut skipped = 0usize;
    for line in incoming.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if seen.insert(trimmed.to_owned()) {
            to_append.push(trimmed.to_owned());
        } else {
            skipped += 1;
        }
    }
    if to_append.is_empty() {
        return (existing.to_owned(), 0, skipped);
    }
    let mut output = existing.to_owned();
    if !output.is_empty() && !output.ends_with('\n') {
        output.push_str(nl);
    }
    for line in &to_append {
        output.push_str(line);
        output.push_str(nl);
    }
    (output, to_append.len(), skipped)
}

fn count_known_hosts_entries(content: &str) -> usize {
    content
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .count()
}

fn explicit_aliases_in_text(content: &str) -> Vec<String> {
    parse_config_blocks(content)
        .blocks
        .into_iter()
        .filter(|b| !b.is_wildcard_or_match)
        .flat_map(|b| b.aliases)
        .collect()
}

fn validate_bundle(bundle: &SshBackupBundle) -> Result<(), String> {
    if bundle.config_files.len() > MAX_CONFIG_FILES {
        return Err("备份中的 SSH 配置文件数量超过上限。".into());
    }
    let mut total_config_bytes = 0usize;
    let mut seen_config = HashSet::new();
    for file in &bundle.config_files {
        validate_relative_ssh_path(&file.relative_path, file.is_root)?;
        if !seen_config.insert(file.relative_path.to_ascii_lowercase()) {
            return Err(format!("备份包含重复的 SSH 配置文件路径：{}", file.relative_path));
        }
        if contains_private_key_marker(&file.content) {
            return Err(format!(
                "安全拒绝：备份文件 {} 包含私钥内容，当前模式不恢复私钥。",
                file.relative_path
            ));
        }
        total_config_bytes = total_config_bytes.saturating_add(file.content.len());
        if total_config_bytes > MAX_CONFIG_BYTES {
            return Err("备份中的 SSH 配置总大小超过 2 MiB 上限。".into());
        }
        if sha256_hex(file.content.as_bytes()) != file.sha256 {
            return Err(format!("SSH 配置文件 {} 校验和不匹配。", file.relative_path));
        }
    }

    if bundle.known_hosts_files.len() > 2 {
        return Err("备份中的 known_hosts 文件数量超出上限。".into());
    }
    let mut seen_kh = HashSet::new();
    for kh in &bundle.known_hosts_files {
        validate_known_hosts_name(&kh.name)?;
        if !seen_kh.insert(kh.name.to_ascii_lowercase()) {
            return Err(format!("备份包含重复的 known_hosts 文件：{}", kh.name));
        }
        if kh.content.len() > MAX_KNOWN_HOSTS_BYTES {
            return Err(format!("{} 超过 16 MiB 上限。", kh.name));
        }
        if contains_private_key_marker(&kh.content) {
            return Err(format!("安全拒绝：{} 包含私钥内容。", kh.name));
        }
        if sha256_hex(kh.content.as_bytes()) != kh.sha256 {
            return Err(format!("{} 校验和不匹配。", kh.name));
        }
    }
    Ok(())
}

fn target_config_path(
    ssh_dir: &Path,
    selected_config: Option<&Path>,
    file: &SshBackupFile,
) -> PathBuf {
    if file.is_root {
        selected_config
            .map(Path::to_path_buf)
            .unwrap_or_else(|| ssh_dir.join("config"))
    } else {
        let mut p = ssh_dir.to_path_buf();
        for seg in file.relative_path.split('/') {
            p.push(seg);
        }
        p
    }
}

fn target_known_hosts_path(
    ssh_dir: &Path,
    selected_known_hosts: Option<&Path>,
    name: &str,
) -> PathBuf {
    if let Some(custom) = selected_known_hosts {
        if name == "custom-known-hosts" || name == "known_hosts" {
            return custom.to_path_buf();
        }
    }
    if name == "custom-known-hosts" {
        ssh_dir.join("known_hosts")
    } else {
        ssh_dir.join(name)
    }
}

fn compute_target_digest(paths: &[PathBuf]) -> Result<String, String> {
    let mut entries: BTreeMap<String, String> = BTreeMap::new();
    for path in paths {
        let key = edit::display_path(path);
        let state = if path.is_file() {
            let bytes = fs::read(path)
                .map_err(|e| format!("无法读取目标文件 {} 校验快照：{e}", path.display()))?;
            format!("file:{}", sha256_hex(&bytes))
        } else if path.exists() {
            "non-file".to_owned()
        } else {
            "missing".to_owned()
        };
        entries.insert(key, state);
    }
    let mut hash = Sha256::new();
    for (k, v) in entries {
        hash.update((k.len() as u64).to_le_bytes());
        hash.update(k.as_bytes());
        hash.update((v.len() as u64).to_le_bytes());
        hash.update(v.as_bytes());
    }
    Ok(format!("{:x}", hash.finalize()))
}

fn plan_ssh_restore(
    home: &Path,
    selected_config: Option<&Path>,
    selected_known_hosts: Option<&Path>,
    bundle: &SshBackupBundle,
    mode: RestoreMode,
    extra_refs: &[ExternalReference],
) -> Result<(SshRestorePreview, Vec<PlannedWrite>), String> {
    validate_bundle(bundle)?;
    let ssh_dir = home.join(".ssh");
    let target_home_str = edit::display_path(home);
    let mut warnings = bundle.warnings.clone();

    let mut target_paths = Vec::new();
    for file in &bundle.config_files {
        let target = target_config_path(&ssh_dir, selected_config, file);
        ensure_no_reparse_chain(&ssh_dir, &target)?;
        target_paths.push(target);
    }
    for kh in &bundle.known_hosts_files {
        let target = target_known_hosts_path(&ssh_dir, selected_known_hosts, &kh.name);
        ensure_no_reparse_chain(&ssh_dir, &target)?;
        target_paths.push(target);
    }
    let expected_target_digest = compute_target_digest(&target_paths)?;

    // Gather existing aliases across target SSH config graph for merge conflict detection.
    let mut existing_aliases = HashSet::new();
    if mode == RestoreMode::Merge {
        let discovery = config::discover(Some(home));
        for path_str in discovery.source_digests.keys() {
            if let Ok(text) = read_bounded_utf8(Path::new(path_str), MAX_CONFIG_BYTES, "目标 SSH 配置") {
                for alias in explicit_aliases_in_text(&text) {
                    existing_aliases.insert(alias.to_ascii_lowercase());
                }
            }
        }
    }

    let mut planned_writes = Vec::new();
    let mut total_remapped = 0usize;

    for file in &bundle.config_files {
        let target = target_config_path(&ssh_dir, selected_config, file);
        let (remapped_content, remapped_count) =
            remap_ssh_config_home(&file.content, &bundle.source_home_path, &target_home_str);
        total_remapped += remapped_count;

        let exists = target.is_file();
        if !exists {
            let added_hosts = explicit_aliases_in_text(&remapped_content);
            for a in &added_hosts {
                existing_aliases.insert(a.to_ascii_lowercase());
            }
            planned_writes.push(PlannedWrite {
                plan: FileRestorePlan {
                    kind: "config".into(),
                    relative_path: file.relative_path.clone(),
                    target_path: edit::display_path(&target),
                    action: "create".into(),
                    added_hosts,
                    skipped_hosts: Vec::new(),
                    skipped_wildcards: 0,
                    added_known_hosts: 0,
                    skipped_known_hosts: 0,
                    remapped_paths: remapped_count,
                },
                target_path: target,
                new_content: Some(remapped_content),
            });
            continue;
        }

        let current = read_bounded_utf8(&target, MAX_CONFIG_BYTES, "目标 SSH 配置")?;
        match mode {
            RestoreMode::Replace => {
                let unchanged = current == remapped_content;
                let hosts = explicit_aliases_in_text(&remapped_content);
                planned_writes.push(PlannedWrite {
                    plan: FileRestorePlan {
                        kind: "config".into(),
                        relative_path: file.relative_path.clone(),
                        target_path: edit::display_path(&target),
                        action: if unchanged { "unchanged" } else { "overwrite" }.into(),
                        added_hosts: if unchanged { Vec::new() } else { hosts },
                        skipped_hosts: Vec::new(),
                        skipped_wildcards: 0,
                        added_known_hosts: 0,
                        skipped_known_hosts: 0,
                        remapped_paths: remapped_count,
                    },
                    target_path: target,
                    new_content: (!unchanged).then_some(remapped_content),
                });
            }
            RestoreMode::Merge => {
                let (merged, added_hosts, skipped_hosts, skipped_wildcards) =
                    merge_ssh_config_text(&current, &remapped_content, &existing_aliases);
                for a in &added_hosts {
                    existing_aliases.insert(a.to_ascii_lowercase());
                }
                let changed = merged != current;
                planned_writes.push(PlannedWrite {
                    plan: FileRestorePlan {
                        kind: "config".into(),
                        relative_path: file.relative_path.clone(),
                        target_path: edit::display_path(&target),
                        action: if changed {
                            "merge"
                        } else if !skipped_hosts.is_empty() || skipped_wildcards > 0 {
                            "skip"
                        } else {
                            "unchanged"
                        }
                        .into(),
                        added_hosts,
                        skipped_hosts,
                        skipped_wildcards,
                        added_known_hosts: 0,
                        skipped_known_hosts: 0,
                        remapped_paths: remapped_count,
                    },
                    target_path: target,
                    new_content: changed.then_some(merged),
                });
            }
        }
    }

    for kh in &bundle.known_hosts_files {
        let target = target_known_hosts_path(&ssh_dir, selected_known_hosts, &kh.name);
        let exists = target.is_file();
        if !exists {
            let added = count_known_hosts_entries(&kh.content);
            planned_writes.push(PlannedWrite {
                plan: FileRestorePlan {
                    kind: "known-hosts".into(),
                    relative_path: kh.name.clone(),
                    target_path: edit::display_path(&target),
                    action: "create".into(),
                    added_hosts: Vec::new(),
                    skipped_hosts: Vec::new(),
                    skipped_wildcards: 0,
                    added_known_hosts: added,
                    skipped_known_hosts: 0,
                    remapped_paths: 0,
                },
                target_path: target,
                new_content: Some(kh.content.clone()),
            });
            continue;
        }
        let current = read_bounded_utf8(&target, MAX_KNOWN_HOSTS_BYTES, &kh.name)?;
        match mode {
            RestoreMode::Replace => {
                let unchanged = current == kh.content;
                planned_writes.push(PlannedWrite {
                    plan: FileRestorePlan {
                        kind: "known-hosts".into(),
                        relative_path: kh.name.clone(),
                        target_path: edit::display_path(&target),
                        action: if unchanged { "unchanged" } else { "overwrite" }.into(),
                        added_hosts: Vec::new(),
                        skipped_hosts: Vec::new(),
                        skipped_wildcards: 0,
                        added_known_hosts: if unchanged {
                            0
                        } else {
                            count_known_hosts_entries(&kh.content)
                        },
                        skipped_known_hosts: 0,
                        remapped_paths: 0,
                    },
                    target_path: target,
                    new_content: (!unchanged).then_some(kh.content.clone()),
                });
            }
            RestoreMode::Merge => {
                let (merged, added, skipped) = merge_known_hosts_text(&current, &kh.content);
                let changed = merged != current;
                planned_writes.push(PlannedWrite {
                    plan: FileRestorePlan {
                        kind: "known-hosts".into(),
                        relative_path: kh.name.clone(),
                        target_path: edit::display_path(&target),
                        action: if changed { "merge" } else { "unchanged" }.into(),
                        added_hosts: Vec::new(),
                        skipped_hosts: Vec::new(),
                        skipped_wildcards: 0,
                        added_known_hosts: added,
                        skipped_known_hosts: skipped,
                        remapped_paths: 0,
                    },
                    target_path: target,
                    new_content: changed.then_some(merged),
                });
            }
        }
    }

    let mut seen_check = BTreeSet::new();
    let mut external_checks = Vec::new();
    for item in bundle.external_references.iter().chain(extra_refs.iter()) {
        if external_checks.len() >= MAX_EXTERNAL_REFS {
            break;
        }
        let key = (item.kind.clone(), item.path.to_ascii_lowercase());
        if seen_check.insert(key) {
            external_checks.push(check_external_reference(item, &bundle.source_home_path, home));
        }
    }

    if bundle.custom_config_path && selected_config.is_none() {
        warnings.push("源备份来自自定义 SUTERM_SSH_CONFIG 路径，本次将恢复到当前用户的 ~/.ssh/config。".into());
    }
    if bundle.custom_known_hosts_path && selected_known_hosts.is_none() {
        warnings.push("源备份来自自定义 SUTERM_SSH_KNOWN_HOSTS 路径，本次将恢复到当前用户的 ~/.ssh/known_hosts。".into());
    }

    let preview = SshRestorePreview {
        target_home_path: target_home_str,
        expected_target_digest,
        files: planned_writes.iter().map(|w| w.plan.clone()).collect(),
        external_checks,
        warnings,
        remapped_path_count: total_remapped,
    };
    Ok((preview, planned_writes))
}

fn atomic_write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("缺少目标父目录")?;
    if !parent.is_dir() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建目录 {}：{e}", parent.display()))?;
    }
    let exists = path.try_exists().map_err(|e| e.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix(".suterm-restore-")
        .tempfile_in(parent)
        .map_err(|e| format!("无法创建临时文件：{e}"))?;
    if exists {
        if let Ok(meta) = fs::metadata(path) {
            let _ = file.as_file().set_permissions(meta.permissions());
        }
    }
    validate::protect(file.path())?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| format!("临时文件写入失败：{e}"))?;
    edit::replace(file, path, exists)
        .map_err(|e| format!("无法原子写入目标文件 {}：{e}", path.display()))?;
    Ok(())
}

fn create_rollback_snapshot(
    rollback_root: &Path,
    planned: &[PlannedWrite],
    app_rollback_snapshot: &str,
) -> Result<PathBuf, String> {
    if app_rollback_snapshot.len() > MAX_APP_ROLLBACK_BYTES {
        return Err("恢复前应用配置快照超出大小上限。".into());
    }
    fs::create_dir_all(rollback_root)
        .map_err(|e| format!("无法创建恢复前回滚目录：{e}"))?;
    validate::protect(rollback_root)?;
    let stamp = chrono::Utc::now().format("%Y-%m-%d_%H-%M-%S%.6fZ");
    let dir = rollback_root.join(format!("rollback-{stamp}"));
    fs::create_dir(&dir)
        .map_err(|e| format!("无法创建本次回滚快照目录：{e}"))?;
    validate::protect(&dir)?;

    let app_file = dir.join("app-settings-snapshot.json");
    atomic_write_file(&app_file, app_rollback_snapshot.as_bytes())?;

    let mut manifest_lines = Vec::new();
    for (idx, item) in planned.iter().enumerate() {
        if item.new_content.is_none() || !item.target_path.is_file() {
            continue;
        }
        let bytes = fs::read(&item.target_path)
            .map_err(|e| format!("回滚备份读取 {} 失败：{e}", item.target_path.display()))?;
        let safe_name = item
            .plan
            .relative_path
            .replace(['/', '\\', ':'], "__");
        let dest = dir.join("ssh").join(format!("{idx:03}-{safe_name}.bak"));
        atomic_write_file(&dest, &bytes)?;
        manifest_lines.push(format!(
            "{} -> {}",
            edit::display_path(&item.target_path),
            edit::display_path(&dest)
        ));
    }
    if !manifest_lines.is_empty() {
        atomic_write_file(&dir.join("manifest.txt"), manifest_lines.join("\n").as_bytes())?;
    }
    rotate_rollback_dirs(rollback_root);
    Ok(dir)
}

fn rotate_rollback_dirs(rollback_root: &Path) {
    let Ok(entries) = fs::read_dir(rollback_root) else {
        return;
    };
    let mut dirs: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (name.starts_with("rollback-") && e.file_type().ok()?.is_dir())
                .then_some((name, e.path()))
        })
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old_dir) in dirs.into_iter().skip(MAX_ROLLBACK_DIRS) {
        let _ = fs::remove_dir_all(old_dir);
    }
}

#[allow(clippy::too_many_arguments)]
fn apply_ssh_restore_in_dirs(
    home: &Path,
    selected_config: Option<&Path>,
    selected_known_hosts: Option<&Path>,
    rollback_root: &Path,
    bundle: &SshBackupBundle,
    mode: RestoreMode,
    expected_target_digest: &str,
    app_rollback_snapshot: &str,
) -> Result<SshRestoreReport, String> {
    let (preview, planned) = plan_ssh_restore(
        home,
        selected_config,
        selected_known_hosts,
        bundle,
        mode,
        &[],
    )?;
    if preview.expected_target_digest != expected_target_digest {
        return Err("目标电脑的 SSH 配置文件在预览后已发生变化，请重新预览后再执行恢复。".into());
    }

    let rollback_dir = create_rollback_snapshot(rollback_root, &planned, app_rollback_snapshot)?;

    let mut files_written = 0usize;
    let mut added_hosts = 0usize;
    let mut skipped_hosts = 0usize;
    let mut added_known_hosts = 0usize;

    for item in &planned {
        skipped_hosts += item.plan.skipped_hosts.len();
        if let Some(content) = &item.new_content {
            atomic_write_file(&item.target_path, content.as_bytes())?;
            files_written += 1;
            added_hosts += item.plan.added_hosts.len();
            added_known_hosts += item.plan.added_known_hosts;
        }
    }

    Ok(SshRestoreReport {
        rollback_dir: Some(edit::display_path(&rollback_dir)),
        files_written,
        added_hosts,
        skipped_hosts,
        added_known_hosts,
        remapped_path_count: preview.remapped_path_count,
    })
}

fn rollback_root_for(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(custom) = std::env::var_os("SUTERM_FULL_BACKUP_ROLLBACK_DIR")
        .filter(|v| !v.is_empty())
    {
        return Ok(PathBuf::from(custom));
    }
    app.path()
        .app_data_dir()
        .map(|dir| dir.join("full-backup-rollback"))
        .map_err(|e| format!("无法定位应用数据目录：{e}"))
}

#[tauri::command]
pub async fn full_backup_collect_ssh() -> Result<SshBackupBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = ssh::home_directory().ok_or("无法确定当前用户目录，无法收集 SSH 配置。")?;
        let selected_config = config::selected_file()?;
        let selected_kh = ssh::known_hosts::selected_file();
        let (_, system) = user_and_system();
        collect_ssh_from_dirs(
            &home,
            selected_config.as_deref(),
            selected_kh.as_deref(),
            system.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn full_backup_preview_ssh(
    bundle: SshBackupBundle,
    mode: RestoreMode,
    extra_refs: Option<Vec<ExternalReference>>,
) -> Result<SshRestorePreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = ssh::home_directory().ok_or("无法确定当前用户目录，无法预览 SSH 恢复。")?;
        let selected_config = config::selected_file()?;
        let selected_kh = ssh::known_hosts::selected_file();
        let (preview, _) = plan_ssh_restore(
            &home,
            selected_config.as_deref(),
            selected_kh.as_deref(),
            &bundle,
            mode,
            extra_refs.as_deref().unwrap_or(&[]),
        )?;
        Ok(preview)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn full_backup_apply_ssh(
    app: tauri::AppHandle,
    bundle: SshBackupBundle,
    mode: RestoreMode,
    expected_target_digest: String,
    app_rollback_snapshot: String,
) -> Result<SshRestoreReport, String> {
    static APPLY_LOCK: Mutex<()> = Mutex::new(());
    let rollback_root = rollback_root_for(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = APPLY_LOCK.lock().map_err(|_| "全量备份恢复锁不可用。")?;
        let home = ssh::home_directory().ok_or("无法确定当前用户目录，无法恢复 SSH 配置。")?;
        let selected_config = config::selected_file()?;
        let selected_kh = ssh::known_hosts::selected_file();
        apply_ssh_restore_in_dirs(
            &home,
            selected_config.as_deref(),
            selected_kh.as_deref(),
            &rollback_root,
            &bundle,
            mode,
            &expected_target_digest,
            &app_rollback_snapshot,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn full_backup_save_file(
    window: WebviewWindow,
    content: String,
    suggested_name: String,
) -> Result<Option<String>, String> {
    if content.len() > MAX_BACKUP_FILE_BYTES {
        return Err("全量备份文件超过 34 MiB 上限。".into());
    }
    let safe_name: String = suggested_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .take(128)
        .collect();
    let file_name = if safe_name.is_empty() {
        "suterm-full-backup.suterm-full-backup".to_owned()
    } else {
        safe_name
    };
    let picker = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("保存 SuTerm 全量备份")
        .set_file_name(&file_name)
        .add_filter("SuTerm 全量备份", &["suterm-full-backup", "json"]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = picker.save_file() else {
            return Ok(None);
        };
        atomic_write_file(&path, content.as_bytes())?;
        Ok(Some(edit::display_path(&path)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn full_backup_pick_file(
    window: WebviewWindow,
) -> Result<Option<PickedBackupFile>, String> {
    let picker = rfd::FileDialog::new()
        .set_parent(&window)
        .set_title("选择 SuTerm 全量备份文件")
        .add_filter("SuTerm 全量备份", &["suterm-full-backup", "json"]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = picker.pick_file() else {
            return Ok(None);
        };
        let content = read_bounded_utf8(&path, MAX_BACKUP_FILE_BYTES, "全量备份文件")?;
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| edit::display_path(&path));
        Ok(Some(PickedBackupFile { file_name, content }))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collects_personal_config_includes_known_hosts_and_blocks_private_keys() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let ssh = home.join(".ssh");
        fs::create_dir_all(ssh.join("config.d")).unwrap();
        fs::write(
            ssh.join("config"),
            "Include config.d/*.conf\n\nHost prod\n  HostName 10.0.0.1\n  User ops\n  IdentityFile ~/.ssh/id_ed25519\n  ProxyCommand \"C:/Program Files/Git/mingw64/bin/connect.exe\" -S 127.0.0.1:7890 %h %p\n",
        )
        .unwrap();
        fs::write(
            ssh.join("config.d/work.conf"),
            "Host dev\n  HostName 10.0.0.2\n  User alice\n",
        )
        .unwrap();
        // Simulate a private key accidentally matching the Include glob: MUST be skipped!
        fs::write(
            ssh.join("config.d/leak.conf"),
            "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----\n",
        )
        .unwrap();
        fs::write(
            ssh.join("known_hosts"),
            "10.0.0.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey1\n",
        )
        .unwrap();

        let bundle = collect_ssh_from_dirs(home, None, None, None).unwrap();
        let rels: Vec<&str> = bundle
            .config_files
            .iter()
            .map(|f| f.relative_path.as_str())
            .collect();
        assert_eq!(rels, vec!["config", "config.d/work.conf"]);
        assert_eq!(bundle.known_hosts_files.len(), 1);
        assert_eq!(bundle.known_hosts_files[0].name, "known_hosts");
        assert!(bundle.warnings.iter().any(|w| w.contains("私钥")));
        assert!(bundle
            .external_references
            .iter()
            .any(|r| r.kind == "identity-file" && r.path == "~/.ssh/id_ed25519"));
        assert!(bundle
            .external_references
            .iter()
            .any(|r| r.kind == "proxy-program"));
    }

    #[test]
    fn remaps_source_home_paths_only_on_path_directives_and_preserves_crlf() {
        let input = "# C:\\Users\\olduser\\.ssh\\comment\r\nHost prod\r\n  IdentityFile \"C:\\Users\\olduser\\.ssh\\id_ed25519\"\r\n  Include C:/Users/olduser/.ssh/config.d/*.conf\r\n  HostName 10.0.0.1\r\n";
        let (remapped, count) =
            remap_ssh_config_home(input, "C:\\Users\\olduser", "C:\\Users\\newuser");
        assert_eq!(count, 2);
        assert!(remapped.starts_with("# C:\\Users\\olduser\\.ssh\\comment\r\n"));
        assert!(remapped.contains("IdentityFile \"C:\\Users\\newuser\\.ssh\\id_ed25519\"\r\n"));
        assert!(remapped.contains("Include C:/Users/newuser/.ssh/config.d/*.conf\r\n"));
    }

    #[test]
    fn replace_mode_creates_rollback_and_overwrites_atomically() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let rollback = tempfile::tempdir().unwrap();

        fs::create_dir_all(src.path().join(".ssh")).unwrap();
        let src_identity = format!("{}\\.ssh\\id_ed25519", edit::display_path(src.path()));
        fs::write(
            src.path().join(".ssh/config"),
            format!("Host alpha\n  HostName 10.1.1.1\n  User root\n  IdentityFile \"{src_identity}\"\n"),
        )
        .unwrap();
        fs::write(
            src.path().join(".ssh/known_hosts"),
            "10.1.1.1 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAISrc\n",
        )
        .unwrap();

        fs::create_dir_all(dst.path().join(".ssh")).unwrap();
        fs::write(dst.path().join(".ssh/config"), "Host old\n  HostName 10.9.9.9\n").unwrap();
        fs::write(
            dst.path().join(".ssh/known_hosts"),
            "10.9.9.9 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOld\n",
        )
        .unwrap();

        let bundle = collect_ssh_from_dirs(src.path(), None, None, None).unwrap();
        let (preview, _) =
            plan_ssh_restore(dst.path(), None, None, &bundle, RestoreMode::Replace, &[]).unwrap();
        assert_eq!(preview.remapped_path_count, 1);
        assert!(preview
            .external_checks
            .iter()
            .any(|c| c.kind == "identity-file" && !c.exists));

        let report = apply_ssh_restore_in_dirs(
            dst.path(),
            None,
            None,
            rollback.path(),
            &bundle,
            RestoreMode::Replace,
            &preview.expected_target_digest,
            "{\"hosts\":[]}",
        )
        .unwrap();
        assert_eq!(report.files_written, 2);
        let rollback_dir = PathBuf::from(report.rollback_dir.unwrap());
        assert!(rollback_dir.join("app-settings-snapshot.json").is_file());
        assert!(rollback_dir.join("manifest.txt").is_file());

        let restored_config = fs::read_to_string(dst.path().join(".ssh/config")).unwrap();
        assert!(restored_config.contains("Host alpha"));
        assert!(!restored_config.contains("Host old"));
        assert!(restored_config.contains(&edit::display_path(dst.path())));
    }

    #[test]
    fn merge_mode_keeps_existing_blocks_adds_new_before_wildcard_and_dedups_known_hosts() {
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let rollback = tempfile::tempdir().unwrap();

        fs::create_dir_all(src.path().join(".ssh")).unwrap();
        fs::write(
            src.path().join(".ssh/config"),
            "Host shared\n  HostName 10.0.0.99\n\nHost fresh\n  HostName 10.0.0.2\n  User dev\n\nHost *\n  TCPKeepAlive yes\n",
        )
        .unwrap();
        fs::write(
            src.path().join(".ssh/known_hosts"),
            "10.0.0.1 ssh-ed25519 AAAAExisting\n10.0.0.2 ssh-ed25519 AAAAFresh\n",
        )
        .unwrap();

        fs::create_dir_all(dst.path().join(".ssh")).unwrap();
        fs::write(
            dst.path().join(".ssh/config"),
            "Host shared\n  HostName 10.0.0.1\n\nHost *\n  ServerAliveInterval 60\n",
        )
        .unwrap();
        fs::write(
            dst.path().join(".ssh/known_hosts"),
            "10.0.0.1 ssh-ed25519 AAAAExisting\n",
        )
        .unwrap();

        let bundle = collect_ssh_from_dirs(src.path(), None, None, None).unwrap();
        let (preview, _) =
            plan_ssh_restore(dst.path(), None, None, &bundle, RestoreMode::Merge, &[]).unwrap();
        let cfg_plan = preview
            .files
            .iter()
            .find(|f| f.relative_path == "config")
            .unwrap();
        assert_eq!(cfg_plan.action, "merge");
        assert_eq!(cfg_plan.added_hosts, vec!["fresh"]);
        assert_eq!(cfg_plan.skipped_hosts, vec!["shared"]);
        assert_eq!(cfg_plan.skipped_wildcards, 1);

        let report = apply_ssh_restore_in_dirs(
            dst.path(),
            None,
            None,
            rollback.path(),
            &bundle,
            RestoreMode::Merge,
            &preview.expected_target_digest,
            "{}",
        )
        .unwrap();
        assert_eq!(report.added_hosts, 1);
        assert_eq!(report.skipped_hosts, 1);
        assert_eq!(report.added_known_hosts, 1);

        let merged_config = fs::read_to_string(dst.path().join(".ssh/config")).unwrap();
        assert!(merged_config.contains("HostName 10.0.0.1"));
        assert!(!merged_config.contains("HostName 10.0.0.99"));
        let fresh_pos = merged_config.find("Host fresh").unwrap();
        let star_pos = merged_config.find("Host *").unwrap();
        assert!(fresh_pos < star_pos);

        let merged_kh = fs::read_to_string(dst.path().join(".ssh/known_hosts")).unwrap();
        assert_eq!(count_known_hosts_entries(&merged_kh), 2);
    }

    #[test]
    fn rejects_path_traversal_private_keys_and_stale_target_digest() {
        let dst = tempfile::tempdir().unwrap();
        let rollback = tempfile::tempdir().unwrap();

        let traversal = SshBackupBundle {
            source_home_path: String::new(),
            custom_config_path: false,
            custom_known_hosts_path: false,
            config_files: vec![SshBackupFile {
                relative_path: "../evil.conf".into(),
                is_root: false,
                content: "Host x\n".into(),
                sha256: sha256_hex(b"Host x\n"),
            }],
            known_hosts_files: Vec::new(),
            external_references: Vec::new(),
            warnings: Vec::new(),
        };
        assert!(plan_ssh_restore(dst.path(), None, None, &traversal, RestoreMode::Replace, &[]).is_err());

        let key_bundle = SshBackupBundle {
            source_home_path: String::new(),
            custom_config_path: false,
            custom_known_hosts_path: false,
            config_files: vec![SshBackupFile {
                relative_path: "config".into(),
                is_root: true,
                content: "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n".into(),
                sha256: sha256_hex(b"-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n"),
            }],
            known_hosts_files: Vec::new(),
            external_references: Vec::new(),
            warnings: Vec::new(),
        };
        assert!(plan_ssh_restore(dst.path(), None, None, &key_bundle, RestoreMode::Replace, &[]).is_err());

        let valid_bundle = SshBackupBundle {
            source_home_path: String::new(),
            custom_config_path: false,
            custom_known_hosts_path: false,
            config_files: vec![SshBackupFile {
                relative_path: "config".into(),
                is_root: true,
                content: "Host ok\n  HostName 10.0.0.5\n".into(),
                sha256: sha256_hex(b"Host ok\n  HostName 10.0.0.5\n"),
            }],
            known_hosts_files: Vec::new(),
            external_references: Vec::new(),
            warnings: Vec::new(),
        };
        let err = apply_ssh_restore_in_dirs(
            dst.path(),
            None,
            None,
            rollback.path(),
            &valid_bundle,
            RestoreMode::Replace,
            "stale-digest",
            "{}",
        )
        .unwrap_err();
        assert!(err.contains("已发生变化"));
    }
}
