use std::path::{Component, Path, PathBuf, Prefix};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessMode {
    Read,
    Write,
}

#[derive(Debug, Clone)]
pub struct ResolvedWorkspacePath {
    pub full_path: PathBuf,
    pub rel_posix: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RootIdentity {
    Disk(u8),
    Unc(String, String),
    UnixRoot,
    Other(String),
}

fn extract_root_identity(path: &Path) -> Option<RootIdentity> {
    match path.components().next()? {
        Component::Prefix(prefix_comp) => match prefix_comp.kind() {
            Prefix::Disk(d) | Prefix::VerbatimDisk(d) => {
                Some(RootIdentity::Disk(d.to_ascii_uppercase()))
            }
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                Some(RootIdentity::Unc(
                    server.to_string_lossy().to_ascii_lowercase(),
                    share.to_string_lossy().to_ascii_lowercase(),
                ))
            }
            other => Some(RootIdentity::Other(format!("{other:?}").to_ascii_lowercase())),
        },
        Component::RootDir => Some(RootIdentity::UnixRoot),
        _ => None,
    }
}

pub fn strip_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn component_eq_platform(a: &Component<'_>, b: &Component<'_>) -> bool {
    #[cfg(windows)]
    {
        a.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

pub fn is_within_canonical_root(candidate_canonical: &Path, root_canonical: &Path) -> bool {
    let mut cand_iter = candidate_canonical.components();
    for root_comp in root_canonical.components() {
        let Some(cand_comp) = cand_iter.next() else {
            return false;
        };
        if !component_eq_platform(&cand_comp, &root_comp) {
            return false;
        }
    }
    true
}

fn relative_posix_from_canonical(candidate: &Path, root: &Path) -> Option<String> {
    let mut cand_iter = candidate.components();
    for root_comp in root.components() {
        let cand_comp = cand_iter.next()?;
        if !component_eq_platform(&cand_comp, &root_comp) {
            return None;
        }
    }
    let parts: Vec<String> = cand_iter
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    if parts.is_empty() {
        Some(".".to_string())
    } else {
        Some(parts.join("/"))
    }
}

pub fn check_command_cwd_safety(cwd_full_path: &Path) -> Result<(), String> {
    let segments: Vec<String> = cwd_full_path
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();

    for win in segments.windows(2) {
        if win[0] == "target" && win[1] == "stable" {
            return Err(
                "安全拦截：严禁将封存稳定版目录 target/stable 设为命令执行目录".into(),
            );
        }
    }
    if segments
        .iter()
        .any(|s| s == ".git" || s == ".ssh" || s == ".gnupg")
    {
        return Err("安全拦截：严禁将 .git / .ssh / .gnupg 敏感目录设为命令执行目录".into());
    }
    Ok(())
}

fn check_sensitive_segments(full_path: &Path, rel_posix: &str, mode: AccessMode) -> Result<(), String> {
    let mut all_segments: Vec<String> = full_path
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();

    if all_segments.is_empty() {
        all_segments = rel_posix
            .split('/')
            .filter(|s| !s.is_empty() && *s != ".")
            .map(|s| s.to_ascii_lowercase())
            .collect();
    }

    // Read & Write protection for .ssh / private key stores
    if all_segments.iter().any(|s| s == ".ssh" || s == ".gnupg") {
        return Err("安全拦截：严禁访问或修改 .ssh / .gnupg 敏感密钥目录".into());
    }

    if mode == AccessMode::Write {
        // Hard seal protection: target/stable anywhere in path
        for win in all_segments.windows(2) {
            if win[0] == "target" && win[1] == "stable" {
                return Err(
                    "安全拦截：严禁修改、覆盖或触碰封存稳定版目录 target/stable 下的任何文件"
                        .into(),
                );
            }
        }

        // Forbid mutating .git internal objects/metadata
        if all_segments.iter().any(|s| s == ".git") {
            return Err("安全拦截：禁止直接修改 .git 内部元数据目录".into());
        }

        // Forbid mutating .env* credential files (.env, .env.local, .envrc, .env_local, .env-prod, etc.)
        if let Some(last) = all_segments.last() {
            if last.starts_with(".env") {
                return Err("安全拦截：禁止直接修改 .env* 敏感环境变量凭据文件".into());
            }
        }
    } else {
        // Also protect .env* secret files from accidental read exposure (keep .env.example readable)
        if let Some(last) = all_segments.last() {
            if last.starts_with(".env") && last != ".env.example" {
                return Err("安全拦截：禁止读取 .env* 敏感凭据文件".into());
            }
        }
    }

    Ok(())
}

pub fn resolve_workspace_path(
    root_canonical: &Path,
    raw_path: Option<&str>,
    allow_root_itself: bool,
    mode: AccessMode,
) -> Result<ResolvedWorkspacePath, String> {
    let trimmed = match raw_path {
        Some(s) => {
            let t = s.trim();
            if t.is_empty() {
                if allow_root_itself {
                    "."
                } else {
                    return Err("文件路径不能为空".into());
                }
            } else {
                t
            }
        }
        None => {
            if allow_root_itself {
                "."
            } else {
                return Err("缺少必填路径参数 path".into());
            }
        }
    };

    if trimmed.contains('\0') {
        return Err("路径包含非法空字节".into());
    }

    let root_plain = PathBuf::from(strip_verbatim_prefix(root_canonical));
    let root_id = extract_root_identity(root_canonical)
        .or_else(|| extract_root_identity(&root_plain));

    // 1. Pure-memory lexical UNC & cross-drive boundary gate BEFORE any OS filesystem / SMB probe!
    if trimmed.starts_with(r"\\") || trimmed.starts_with("//") {
        let normalized_unc = trimmed.replace('/', "\\");
        let cand_unc_path = Path::new(&normalized_unc);
        let cand_id = extract_root_identity(cand_unc_path);
        if cand_id.is_none() || cand_id != root_id {
            return Err(format!(
                "安全拦截：禁止访问工作区外的远程 UNC 网络路径 ({trimmed})"
            ));
        }
    }

    let candidate_input = Path::new(trimmed);
    if let Some(cand_id) = extract_root_identity(candidate_input) {
        if Some(&cand_id) != root_id.as_ref() {
            return Err(format!(
                "安全拦截：目标路径盘符或根前缀不在当前绑定工作区内 ({trimmed})"
            ));
        }
    } else if candidate_input.has_root() {
        // Root-relative path like `\Windows\System32` on Windows
        #[cfg(windows)]
        return Err(format!(
            "安全拦截：禁止使用盘符根相对路径逃逸工作区 ({trimmed})"
        ));
    }

    // 2. Pure-memory lexical normalization against `root_plain` before touching disk
    let lexical_joined = if candidate_input.is_absolute() {
        PathBuf::from(strip_verbatim_prefix(candidate_input))
    } else {
        root_plain.join(candidate_input)
    };

    let mut lexical_norm = PathBuf::new();
    for comp in lexical_joined.components() {
        match comp {
            Component::Prefix(p) => lexical_norm.push(p.as_os_str()),
            Component::RootDir => lexical_norm.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                if !lexical_norm.pop() {
                    return Err(format!("安全拦截：路径越界逃逸工作区 ({trimmed})"));
                }
            }
            Component::Normal(seg) => lexical_norm.push(seg),
        }
    }

    if !is_within_canonical_root(&lexical_norm, &root_plain) {
        return Err(format!(
            "安全拦截：目标路径越界逃逸绑定工作区根目录 ({trimmed})"
        ));
    }

    // 3. Physical canonicalization of nearest existing ancestor (catches NTFS Junctions & symlinks!)
    let mut existing_ancestor = lexical_norm.as_path();
    let mut missing_tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing_ancestor.exists() {
        let Some(name) = existing_ancestor.file_name() else {
            return Err(format!("安全拦截：无法解析路径祖先 ({trimmed})"));
        };
        missing_tail.push(name.to_os_string());
        let Some(parent) = existing_ancestor.parent() else {
            return Err(format!("安全拦截：无法解析路径父目录 ({trimmed})"));
        };
        existing_ancestor = parent;
    }

    // Reject if existing target itself is a symlink/reparse point on write, or resolves outside workspace
    if missing_tail.is_empty() {
        if let Ok(sym_meta) = std::fs::symlink_metadata(&lexical_norm) {
            if sym_meta.file_type().is_symlink() && mode == AccessMode::Write {
                return Err(format!(
                    "安全拦截：禁止通过符号链接或目录联接写入目标 ({trimmed})"
                ));
            }
        }
    }

    let canonical_existing = std::fs::canonicalize(existing_ancestor)
        .map_err(|e| format!("无法解析真实物理路径 ({trimmed})：{e}"))?;
    if !is_within_canonical_root(&canonical_existing, root_canonical) {
        return Err(format!(
            "安全拦截：真实物理路径逃逸出绑定工作区边界 ({trimmed})"
        ));
    }

    let mut final_path = canonical_existing;
    for seg in missing_tail.into_iter().rev() {
        final_path.push(seg);
    }

    let rel_posix = relative_posix_from_canonical(&final_path, root_canonical)
        .ok_or_else(|| format!("安全拦截：路径不在绑定工作区内 ({trimmed})"))?;

    if !allow_root_itself && rel_posix == "." {
        return Err("必须指定工作区内的具体文件路径，不能直接指向工作区根目录".into());
    }

    check_sensitive_segments(&final_path, &rel_posix, mode)?;

    Ok(ResolvedWorkspacePath {
        full_path: final_path,
        rel_posix,
    })
}
