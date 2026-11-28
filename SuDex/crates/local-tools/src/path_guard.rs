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

fn is_reparse_point(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn check_write_leaf(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(m) if is_reparse_point(&m) => {
            Err(format!("安全拦截：禁止通过重解析点写入 {}", path.display()))
        }
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("检查写入路径 {} 失败：{e}", path.display())),
    }
}

pub(crate) struct PinnedWriteTarget {
    path: PathBuf,
    // Keep every ancestor pinned: subsequent path-based opens cannot be redirected by a rename.
    _directories: Vec<std::fs::File>,
}

impl PinnedWriteTarget {
    pub(crate) fn open(root: &Path, path: &Path) -> Result<Self, String> {
        let parent = path
            .parent()
            .and_then(|p| p.strip_prefix(root).ok())
            .ok_or_else(|| format!("写入目标不在工作区内：{}", path.display()))?;
        let mut dir = root.to_owned();
        let mut directories =
            vec![open_directory(&dir)
                .map_err(|e| format!("固定目录 {} 失败：{e}", dir.display()))?];
        for component in parent.components() {
            let Component::Normal(name) = component else {
                return Err(format!("写入父目录未经规范化：{}", parent.display()));
            };
            dir.push(name);
            let handle = open_directory(&dir)
                .or_else(|e| {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        return Err(e);
                    }
                    match std::fs::create_dir(&dir) {
                        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(e),
                        _ => {}
                    }
                    open_directory(&dir)
                })
                .map_err(|e| format!("固定目录 {} 失败：{e}", dir.display()))?;
            directories.push(handle);
        }
        check_write_leaf(path)?;
        Ok(Self {
            path: path.to_owned(),
            _directories: directories,
        })
    }

    pub(crate) fn atomic_write_bytes(&self, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        let mut tmp = tempfile::Builder::new()
            .prefix(".sudex-atomic-")
            .tempfile_in(self.path.parent().unwrap())
            .map_err(|e| format!("创建临时文件失败：{e}"))?;
        tmp.write_all(bytes)
            .and_then(|()| tmp.as_file().sync_all())
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        let mut retries = 0;
        loop {
            check_write_leaf(&self.path)?;
            match tmp.persist(&self.path) {
                Ok(_) => return Ok(()),
                Err(e) if retries < 2 => {
                    retries += 1;
                    tmp = e.file;
                    std::thread::sleep(std::time::Duration::from_millis(15 * retries));
                }
                Err(e) => return Err(format!("原子替换 {} 失败：{e}", self.path.display())),
            }
        }
    }

    pub(crate) fn remove(&self) -> Result<(), String> {
        check_write_leaf(&self.path)?;
        std::fs::remove_file(&self.path)
            .map_err(|e| format!("删除 {} 失败：{e}", self.path.display()))
    }
}

fn open_directory(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ,
        };
        options
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .share_mode(FILE_SHARE_READ.0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0 | FILE_FLAG_BACKUP_SEMANTICS.0);
    }
    #[cfg(not(windows))]
    if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
        return Err(std::io::Error::other("禁止通过符号链接写入"));
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_dir() || is_reparse_point(&metadata) {
        return Err(std::io::Error::other(
            "安全拦截：写入父路径不是普通目录或为重解析点",
        ));
    }
    Ok(file)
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

    if mode == AccessMode::Write {
        check_sensitive_segments(&lexical_norm, trimmed, mode)?;
        let mut path = root_plain.clone();
        for component in lexical_norm.components().skip(root_plain.components().count()) {
            path.push(component);
            check_write_leaf(&path)?;
        }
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
