use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use sudex_protocol::{ProjectRuleInfo, SkillEntry, SkillScope, SkillsOverview, WorkspaceCommandInfo};

pub const MAX_SKILL_SCAN_FILE_BYTES: u64 = 128 * 1024;
pub const MAX_SKILL_READ_BYTES: usize = 32 * 1024;
pub const MAX_PROJECT_RULE_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone)]
pub struct DiscoveredProjectRule {
    pub info: ProjectRuleInfo,
    pub content: String,
}

#[derive(Debug, Clone)]
pub struct ScannedSkillsBundle {
    pub overview: SkillsOverview,
    pub rules: Vec<DiscoveredProjectRule>,
}

/// Default user-global skill directories (never called implicitly inside `open_in_memory` tests).
pub fn default_global_skill_roots() -> Vec<(PathBuf, String)> {
    let mut roots = Vec::new();
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_path = PathBuf::from(home);
        roots.push((
            home_path.join(".agents").join("skills"),
            "全局 (.agents/skills)".into(),
        ));
        for source in [".codex", ".claude"] {
            roots.push((home_path.join(source).join("skills"), format!("全局 ({source}/skills)")));
        }
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        roots.push((
            PathBuf::from(local_app_data).join("SuDex").join("skills"),
            "全局 (SuDex/skills)".into(),
        ));
    }
    roots
}

/// Bounded 1-level scan of project + global skills and workspace `AGENTS.md`/`CLAUDE.md` rules.
/// Never recurses deeper than 1 child directory (`<root>/<skill_dir>/SKILL.md`), skips symlinks,
/// enforces a 128 KiB per-file scan cap, strips UTF-8 BOM, and deduplicates by normalized name
/// with Project scope taking precedence over Global scope.
pub fn scan_skills_and_rules(
    workspace_root: Option<&Path>,
    global_roots: &[(PathBuf, String)],
    disabled_skill_ids: &[String],
) -> ScannedSkillsBundle {
    let disabled_set: HashSet<&str> = disabled_skill_ids.iter().map(String::as_str).collect();
    let mut seen_names: HashSet<String> = HashSet::new();
    let mut seen_canon_dirs: HashSet<String> = HashSet::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut skills: Vec<SkillEntry> = Vec::new();

    let mut project_roots: Vec<(PathBuf, Option<PathBuf>, String)> = Vec::new();
    if let Some(ws) = workspace_root {
        let ws_buf = ws.to_path_buf();
        project_roots.push((
            ws.join(".agents").join("skills"),
            Some(ws_buf.clone()),
            "项目 (.agents/skills)".into(),
        ));
        for source in [".codex", ".claude"] {
            project_roots.push((
                ws.join(source).join("skills"),
                Some(ws_buf.clone()),
                format!("项目 ({source}/skills)"),
            ));
        }
        project_roots.push((
            ws.join("skills"),
            Some(ws_buf.clone()),
            "项目 (skills)".into(),
        ));
        project_roots.push((
            ws.join("SuKit").join("skills"),
            Some(ws_buf),
            "项目 (SuKit/skills)".into(),
        ));
        if let Some(parent) = ws.parent() {
            let sibling_sukit = parent.join("SuKit").join("skills");
            if sibling_sukit.is_dir() {
                project_roots.push((
                    sibling_sukit,
                    Some(parent.to_path_buf()),
                    "相邻套件 (../SuKit/skills)".into(),
                ));
            }
        }
    }

    for (root_dir, boundary, label) in &project_roots {
        scan_one_level_root(
            root_dir,
            boundary.as_deref(),
            SkillScope::Project,
            label,
            &disabled_set,
            &mut seen_names,
            &mut seen_canon_dirs,
            &mut used_ids,
            &mut skills,
        );
    }

    for (root_dir, label) in global_roots {
        scan_one_level_root(
            root_dir,
            None,
            SkillScope::Global,
            label,
            &disabled_set,
            &mut seen_names,
            &mut seen_canon_dirs,
            &mut used_ids,
            &mut skills,
        );
    }

    let rules = workspace_root
        .map(scan_workspace_rules)
        .unwrap_or_default();
    let project_rules: Vec<ProjectRuleInfo> = rules.iter().map(|r| r.info.clone()).collect();

    ScannedSkillsBundle {
        overview: SkillsOverview {
            commands: Vec::new(),
            skills,
            project_rules,
            workspace_root: workspace_root.map(strip_verbatim_prefix),
        },
        rules,
    }
}

fn one_level_entries(dir: &Path) -> Vec<std::fs::DirEntry> {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut entries: Vec<_> = rd.filter_map(Result::ok).collect();
    entries.sort_by_cached_key(|e| {
        (
            e.file_name().to_string_lossy().to_ascii_lowercase(),
            e.file_name(),
        )
    });
    entries
}

fn command_roots(
    workspace: Option<&Path>,
    global: &[(PathBuf, String)],
) -> Vec<(PathBuf, SkillScope)> {
    let project = workspace
        .into_iter()
        .flat_map(|ws| [ws.join(".agents"), ws.join(".claude")])
        .map(|dir| (dir, SkillScope::Project));
    let user = [".agents/skills", ".claude/skills"].into_iter()
        .flat_map(|suffix| global.iter().filter(move |(path, _)| path.ends_with(suffix)))
        .filter_map(|(path, _)| Some((path.parent()?.to_owned(), SkillScope::Global)));
    project
        .chain(user)
        .filter_map(|(dir, scope)| {
            let dir = dir.parent()?.canonicalize().ok()?.join(dir.file_name()?);
            let root = dir.join("commands");
            if ordinary_metadata(&dir)?.is_dir() && ordinary_metadata(&root)?.is_dir() {
                Some((root, scope))
            } else {
                None
            }
        })
        .collect()
}

fn is_command_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        && !matches!(
            name.to_ascii_lowercase().as_str(),
            "compact" | "new" | "review" | "init" | "clear"
        )
}

fn read_command(root: &Path, file: &Path) -> Option<String> {
    let (_, text, truncated) = read_rule(file, root, MAX_SKILL_READ_BYTES)?;
    (!truncated).then_some(text)
}

pub(crate) fn list_commands(
    workspace: Option<&Path>,
    global: &[(PathBuf, String)],
) -> Vec<WorkspaceCommandInfo> {
    let mut commands = std::collections::BTreeMap::new();
    for (root, scope) in command_roots(workspace, global) {
        for entry in one_level_entries(&root) {
            let file = entry.path();
            if !file.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("md")) { continue; }
            let Some(name) = file.file_stem().and_then(|s| s.to_str()) else { continue };
            let key = name.to_ascii_lowercase();
            if !is_command_name(name) || commands.contains_key(&key) {
                continue;
            }
            let Some(text) = read_command(&root, &file) else {
                continue;
            };
            let (_, description, _) = parse_frontmatter(&text, name);
            let source = root
                .parent()
                .and_then(Path::file_name)
                .unwrap_or_default()
                .to_string_lossy();
            let label = if scope == SkillScope::Project {
                "项目"
            } else {
                "全局"
            };
            commands.insert(
                key,
                WorkspaceCommandInfo {
                    name: name.into(),
                    description,
                    scope,
                    source_label: format!("{label} ({source}/commands)"),
                    file_path: strip_verbatim_prefix(&file),
                },
            );
        }
    }
    commands.into_values().collect()
}

pub(crate) fn command_context(
    prompt: &str,
    workspace: Option<&Path>,
    global: &[(PathBuf, String)],
) -> Option<String> {
    let command = prompt.trim().strip_prefix('/')?;
    let (name, args) = command
        .split_once(char::is_whitespace)
        .unwrap_or((command, ""));
    if !is_command_name(name) {
        return None;
    }
    let filename = format!("{name}.md");
    let text = command_roots(workspace, global).into_iter().find_map(|(root, _)| {
        one_level_entries(&root).into_iter()
            .filter(|entry| entry.file_name().to_str().is_some_and(|n| n.eq_ignore_ascii_case(&filename)))
            .find_map(|entry| read_command(&root, &entry.path()))
    })?;
    let (_, _, body) = parse_frontmatter(&text, name);
    let args = args.trim();
    let mut block = format!(
        "[自定义工作流指令: /{name}]\n{}",
        body.trim().replace("$ARGUMENTS", args)
    );
    if !body.contains("$ARGUMENTS") && !args.is_empty() {
        block.push_str(&format!("\n\n用户输入参数：{args}"));
    }
    Some(block)
}

fn has_symlink_between(base: &Path, target: &Path) -> bool {
    let Ok(rel) = target.strip_prefix(base) else {
        return true;
    };
    let mut cur = base.to_path_buf();
    for comp in rel.components() {
        cur.push(comp);
        match std::fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return true;
                }
            }
            Err(_) => return true,
        }
    }
    false
}

fn read_file_bounded(path: &Path, limit_bytes: usize) -> Result<(Vec<u8>, bool), std::io::Error> {
    let file = std::fs::File::open(path)?;
    let mut buf = Vec::with_capacity(limit_bytes.min(64 * 1024));
    let mut reader = file.take((limit_bytes as u64).saturating_add(1));
    reader.read_to_end(&mut buf)?;
    let truncated = buf.len() > limit_bytes;
    if truncated {
        buf.truncate(limit_bytes);
    }
    Ok((buf, truncated))
}

fn decode_bounded_utf8(bytes: &[u8], was_truncated: bool) -> Result<&str, std::str::Utf8Error> {
    let clean = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(clean) {
        Ok(s) => Ok(s),
        Err(err) if was_truncated && err.error_len().is_none() => {
            std::str::from_utf8(&clean[..err.valid_up_to()])
        }
        Err(err) => Err(err),
    }
}

#[allow(clippy::too_many_arguments)]
fn scan_one_level_root(
    root_dir: &Path,
    boundary: Option<&Path>,
    scope: SkillScope,
    source_label: &str,
    disabled_set: &HashSet<&str>,
    seen_names: &mut HashSet<String>,
    seen_canon_dirs: &mut HashSet<String>,
    used_ids: &mut HashSet<String>,
    out: &mut Vec<SkillEntry>,
) {
    if let Some(base) = boundary {
        if has_symlink_between(base, root_dir) {
            return;
        }
    }
    let Ok(root_meta) = std::fs::symlink_metadata(root_dir) else {
        return;
    };
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return;
    }
    let Ok(canon_root) = std::fs::canonicalize(root_dir) else {
        return;
    };
    if let Some(base) = boundary {
        let Ok(canon_base) = std::fs::canonicalize(base) else {
            return;
        };
        if !is_within_canonical_root(&canon_root, &canon_base) {
            return;
        }
    }
    for entry in one_level_entries(&canon_root) {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let child_dir = entry.path();
        let Ok(canon_child) = std::fs::canonicalize(&child_dir) else {
            continue;
        };
        if !is_within_canonical_root(&canon_child, &canon_root) {
            continue;
        }
        let canon_key = normalized_path_key(&canon_child);
        if seen_canon_dirs.contains(&canon_key) {
            continue;
        }

        let skill_md = canon_child.join("SKILL.md");
        let Ok(file_meta) = std::fs::symlink_metadata(&skill_md) else {
            continue;
        };
        if file_meta.file_type().is_symlink()
            || !file_meta.is_file()
            || file_meta.len() > MAX_SKILL_SCAN_FILE_BYTES
        {
            continue;
        }
        let Ok(canon_skill_md) = std::fs::canonicalize(&skill_md) else {
            continue;
        };
        if !is_within_canonical_root(&canon_skill_md, &canon_child) {
            continue;
        }
        let Ok((bytes, exceeded)) =
            read_file_bounded(&canon_skill_md, MAX_SKILL_SCAN_FILE_BYTES as usize)
        else {
            continue;
        };
        if exceeded || is_probably_binary(&bytes) {
            continue;
        }
        let Ok(clean_text) = decode_bounded_utf8(&bytes, false) else {
            continue;
        };
        let fallback_name = entry.file_name().to_string_lossy().into_owned();
        let (name, description) = parse_skill_frontmatter(clean_text, &fallback_name);
        let name_key = name.trim().to_lowercase();
        if name_key.is_empty() || !seen_names.insert(name_key) {
            continue;
        }
        seen_canon_dirs.insert(canon_key);

        let scope_prefix = match scope {
            SkillScope::Project => "project",
            SkillScope::Global => "global",
        };
        let mut id = format!("{scope_prefix}:{}", slugify_skill_name(&name));
        if !used_ids.insert(id.clone()) {
            id = format!("{id}-{}", short_hash_6(&strip_verbatim_prefix(&canon_child)));
            used_ids.insert(id.clone());
        }
        let enabled = !disabled_set.contains(id.as_str());

        out.push(SkillEntry {
            id,
            name,
            description,
            scope,
            source_label: source_label.to_string(),
            root_dir: strip_verbatim_prefix(&canon_child),
            skill_file_path: strip_verbatim_prefix(&canon_skill_md),
            enabled,
        });
    }
}

fn ordinary_metadata(path: &Path) -> Option<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return None;
        } // FILE_ATTRIBUTE_REPARSE_POINT
    }
    (!meta.is_symlink()).then_some(meta)
}

fn read_rule(path: &Path, root: &Path, limit: usize) -> Option<(PathBuf, String, bool)> {
    if !ordinary_metadata(path)?.is_file() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    if !is_within_canonical_root(&canonical, root) {
        return None;
    }
    let (bytes, truncated) = read_file_bounded(&canonical, limit).ok()?;
    if is_probably_binary(&bytes) {
        return None;
    }
    let text = decode_bounded_utf8(&bytes, truncated).ok()?.to_owned();
    Some((canonical, text, truncated))
}

pub(crate) fn discover_scoped_subdirectory_rules(
    root: &Path,
    targets: &[&str],
    directories: bool,
    loaded: &HashSet<String>,
    added: &mut HashSet<String>,
    output: &mut String,
) {
    // Visit only lexical ancestors of successful targets, with each parent verified before its children.
    let mut ancestors = std::collections::BTreeSet::new();
    for target in targets {
        let target = Path::new(target.trim());
        let path = target.strip_prefix(root).unwrap_or(target);
        if path
            .components()
            .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir))
        {
            continue;
        }
        let dir = if directories {
            path
        } else {
            path.parent().unwrap_or(Path::new(""))
        };
        let mut rel = PathBuf::new();
        for (depth, component) in dir
            .components()
            .filter_map(|c| match c {
                Component::Normal(name) => Some(name),
                _ => None,
            })
            .enumerate()
        {
            rel.push(component);
            ancestors.insert((depth, rel.clone()));
        }
    }
    if ancestors.is_empty() {
        return;
    }
    let Ok(root) = root.canonicalize() else {
        return;
    };
    let mut verified = HashSet::from([PathBuf::new()]);
    for (_, dir) in ancestors {
        if !dir.parent().is_some_and(|parent| verified.contains(parent)) {
            continue;
        }
        let path = root.join(&dir);
        if !ordinary_metadata(&path).is_some_and(|m| m.is_dir())
            || !path
                .canonicalize()
                .is_ok_and(|p| is_within_canonical_root(&p, &root))
        {
            continue;
        }
        for name in ["AGENTS.md", "CLAUDE.md"] {
            let rel = dir.join(name);
            let key = normalized_path_key(&rel);
            if loaded.contains(&key) || added.contains(&key) {
                continue;
            }
            if let Some((_, text, truncated)) = read_rule(&root.join(&rel), &root, 8192) {
                let text = text.trim();
                if !text.is_empty() {
                    let label = rel.to_string_lossy().replace('\\', "/");
                    output.push_str(&format!("\n\n[子目录项目规则：{label}]\n{text}"));
                    if truncated {
                        output.push_str("\n...[规则文件超过 8 KiB 上限，已截断]");
                    }
                    added.insert(key);
                }
            }
        }
        verified.insert(dir);
    }
}

pub fn scan_workspace_rules(workspace_root: &Path) -> Vec<DiscoveredProjectRule> {
    let Ok(canon_ws) = std::fs::canonicalize(workspace_root) else {
        return Vec::new();
    };
    let mut rules = Vec::new();
    for filename in ["AGENTS.md", "CLAUDE.md"] {
        let candidate = workspace_root.join(filename);
        let Some((canon_candidate, raw, was_truncated)) =
            read_rule(&candidate, &canon_ws, MAX_PROJECT_RULE_BYTES + 8)
        else {
            continue;
        };
        let clean = raw.trim();
        if clean.is_empty() {
            continue;
        }
        let clipped = if was_truncated && clean.len() <= MAX_PROJECT_RULE_BYTES {
            format!("{clean}\n...[规则文件超过 16 KiB 上限，已截断]")
        } else {
            truncate_utf8_bytes(
                clean,
                MAX_PROJECT_RULE_BYTES,
                "\n...[规则文件超过 16 KiB 上限，已截断]",
            )
        };
        let display_path = strip_verbatim_prefix(&canon_candidate);
        rules.push(DiscoveredProjectRule {
            info: ProjectRuleInfo {
                filename: filename.to_string(),
                path: display_path,
                char_count: clipped.chars().count(),
            },
            content: clipped,
        });
    }
    rules
}

/// Validates an enabled Skill target path without reading its content.
/// Enforces:
/// - Known and currently enabled `skill_id`
/// - Pure relative path with no `..`, drive prefixes, absolute/rooted paths, NUL bytes,
///   or `:` characters (blocking Windows NTFS Alternate Data Streams and drive-relative paths)
/// - Every lexical path component under `skill.root_dir` is non-symlink
/// - Canonical target lies strictly within canonical `skill.root_dir` and is a regular file
pub fn validate_enabled_skill_path(
    skills: &[SkillEntry],
    skill_id: &str,
    relative_path: Option<&str>,
) -> Result<(String, String, PathBuf), String> {
    let clean_id = skill_id.trim();
    if clean_id.is_empty() {
        return Err("skill_read 缺少必填参数 skill_id".into());
    }
    let skill = skills
        .iter()
        .find(|s| s.id == clean_id)
        .ok_or_else(|| format!("未找到指定的 Skill：{clean_id}"))?;
    if !skill.enabled {
        return Err(format!("Skill「{}」当前已禁用，无法读取", skill.name));
    }

    let rel_raw = relative_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("SKILL.md");
    if rel_raw.contains('\0') {
        return Err("安全拦截：Skill 相对路径包含非法空字节".into());
    }
    if rel_raw.contains(':') {
        return Err(format!(
            "安全拦截：Skill 相对路径禁止包含冒号（拦截 NTFS 备用数据流/盘符）({rel_raw})"
        ));
    }
    if rel_raw.starts_with('/') || rel_raw.starts_with('\\') {
        return Err(format!(
            "安全拦截：禁止使用绝对或根斜杠路径读取 Skill 文件 ({rel_raw})"
        ));
    }

    let rel_path = Path::new(rel_raw);
    if rel_path.is_absolute() {
        return Err(format!("安全拦截：禁止使用绝对路径读取 Skill 文件 ({rel_raw})"));
    }

    let mut clean_segments: Vec<String> = Vec::new();
    for comp in rel_path.components() {
        match comp {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy().into_owned();
                if s.is_empty() {
                    continue;
                }
                if s.contains(':') {
                    return Err(format!(
                        "安全拦截：Skill 相对路径段禁止包含冒号 ({rel_raw})"
                    ));
                }
                clean_segments.push(s);
            }
            Component::CurDir => {}
            Component::ParentDir => {
                return Err(format!(
                    "安全拦截：禁止在 Skill 相对路径中使用 `..` 越界访问 ({rel_raw})"
                ));
            }
            Component::Prefix(_) | Component::RootDir => {
                return Err(format!(
                    "安全拦截：禁止使用盘符或根路径逃逸 Skill 目录 ({rel_raw})"
                ));
            }
        }
    }
    if clean_segments.is_empty() {
        return Err("安全拦截：Skill 相对路径必须指向具体文件".into());
    }

    let root_path = PathBuf::from(&skill.root_dir);
    let root_meta = std::fs::symlink_metadata(&root_path)
        .map_err(|e| format!("无法访问 Skill 根目录 ({})：{e}", skill.name))?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(format!("安全拦截：Skill 根目录异常或为符号链接 ({})", skill.name));
    }
    let root_canon = std::fs::canonicalize(&root_path)
        .map_err(|e| format!("无法规范化 Skill 根目录 ({})：{e}", skill.name))?;

    // Check every lexical path component for symlinks / junctions BEFORE following them
    let mut cur = root_canon.clone();
    for seg in &clean_segments {
        cur.push(seg);
        let meta = std::fs::symlink_metadata(&cur)
            .map_err(|_| format!("Skill 文件不存在：{}", clean_segments.join("/")))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "安全拦截：禁止通过符号链接或目录联接读取 Skill 文件 ({})",
                clean_segments.join("/")
            ));
        }
    }

    let target_canon = std::fs::canonicalize(&cur)
        .map_err(|e| format!("无法解析 Skill 文件真实路径：{e}"))?;
    if !is_within_canonical_root(&target_canon, &root_canon) {
        return Err(format!(
            "安全拦截：目标文件真实物理路径逃逸出 Skill 根目录 ({})",
            clean_segments.join("/")
        ));
    }
    let final_meta = std::fs::metadata(&target_canon)
        .map_err(|e| format!("无法读取 Skill 文件元数据：{e}"))?;
    if !final_meta.is_file() {
        return Err(format!("目标路径不是普通文件：{}", clean_segments.join("/")));
    }

    Ok((skill.name.clone(), clean_segments.join("/"), target_canon))
}

/// Built-in read-only `skill_read` implementation with strict confinement and bounded reading.
pub fn read_enabled_skill_file(
    skills: &[SkillEntry],
    skill_id: &str,
    relative_path: Option<&str>,
) -> Result<(String, String, String), String> {
    let (skill_name, rel_posix, target_canon) =
        validate_enabled_skill_path(skills, skill_id, relative_path)?;

    let (bytes, was_truncated) = read_file_bounded(&target_canon, MAX_SKILL_READ_BYTES + 8)
        .map_err(|e| format!("读取 Skill 文件失败 ({rel_posix})：{e}"))?;
    if is_probably_binary(&bytes) {
        return Err(format!(
            "安全拒绝：无法以文本方式读取二进制 Skill 文件 ({rel_posix})"
        ));
    }
    let clean_text = decode_bounded_utf8(&bytes, was_truncated)
        .map_err(|_| format!("Skill 文件不是有效 UTF-8 文本 ({rel_posix})"))?;
    let clipped = if was_truncated && clean_text.len() <= MAX_SKILL_READ_BYTES {
        format!("{clean_text}\n...[Skill 文件超过 32 KiB 上限，后续内容已截断]")
    } else {
        truncate_utf8_bytes(
            clean_text,
            MAX_SKILL_READ_BYTES,
            "\n...[Skill 文件超过 32 KiB 上限，后续内容已截断]",
        )
    };
    let clean_id = skill_id.trim();
    let header = format!(
        "skill_id: {}\nskill_name: {}\nfile: {}\n---\n{}",
        clean_id, skill_name, rel_posix, clipped
    );
    Ok((skill_name, rel_posix, header))
}

/// Robust hand-written YAML frontmatter parser supporting `---` delimiters,
/// single/double quoted strings, block/folded multiline scalars (`|`, `|-`, `>`, `>-`),
/// and graceful fallback to directory name + first body paragraph.
pub fn parse_skill_frontmatter(text: &str, fallback_dir_name: &str) -> (String, String) {
    let (name, description, _) = parse_frontmatter(text, fallback_dir_name);
    (name, description)
}

fn parse_frontmatter<'a>(text: &'a str, fallback_dir_name: &str) -> (String, String, &'a str) {
    let lines: Vec<&str> = text.lines().collect();

    let mut fm_name: Option<String> = None;
    let mut fm_desc: Option<String> = None;
    let mut body_start_idx = 0usize;

    if lines.first().map(|l| l.trim()) == Some("---") {
        let mut end_idx = None;
        for (i, line) in lines.iter().enumerate().skip(1) {
            let trimmed = line.trim();
            if trimmed == "---" || trimmed == "..." {
                end_idx = Some(i);
                break;
            }
        }
        if let Some(close_i) = end_idx {
            body_start_idx = close_i + 1;
            let fm_lines = &lines[1..close_i];
            let mut idx = 0usize;
            while idx < fm_lines.len() {
                let raw_line = fm_lines[idx];
                if raw_line.starts_with(' ') || raw_line.starts_with('\t') {
                    idx += 1;
                    continue;
                }
                let trimmed = raw_line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    idx += 1;
                    continue;
                }
                let Some((raw_key, raw_val)) = raw_line.split_once(':') else {
                    idx += 1;
                    continue;
                };
                let key = raw_key.trim().to_ascii_lowercase();
                let val_trimmed = raw_val.trim();

                let parsed_val = if matches!(val_trimmed, "|" | "|-" | "|+" | ">" | ">-" | ">+") {
                    let is_folded = val_trimmed.starts_with('>');
                    let mut block_lines: Vec<String> = Vec::new();
                    idx += 1;
                    while idx < fm_lines.len() {
                        let next_l = fm_lines[idx];
                        if next_l.starts_with(' ') || next_l.starts_with('\t') {
                            block_lines.push(next_l.trim().to_string());
                            idx += 1;
                        } else if next_l.trim().is_empty() {
                            block_lines.push(String::new());
                            idx += 1;
                        } else {
                            break;
                        }
                    }
                    let joined = if is_folded {
                        block_lines
                            .into_iter()
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" ")
                    } else {
                        block_lines.join("\n").trim().to_string()
                    };
                    joined
                } else {
                    idx += 1;
                    let mut acc = unquote_yaml_scalar(val_trimmed);
                    // Handle simple unquoted multiline continuation indented on subsequent lines
                    if !val_trimmed.starts_with('"') && !val_trimmed.starts_with('\'') {
                        while idx < fm_lines.len() {
                            let next_l = fm_lines[idx];
                            if (next_l.starts_with(' ') || next_l.starts_with('\t'))
                                && !next_l.trim().is_empty()
                            {
                                if !acc.is_empty() {
                                    acc.push(' ');
                                }
                                acc.push_str(next_l.trim());
                                idx += 1;
                            } else {
                                break;
                            }
                        }
                    }
                    acc
                };

                let clean_val = parsed_val.trim().to_string();
                if !clean_val.is_empty() {
                    match key.as_str() {
                        "name" => fm_name = Some(clean_val),
                        "description" => fm_desc = Some(clean_val),
                        _ => {}
                    }
                }
            }
        }
    }

    let name = fm_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_dir_name.trim().to_string());
    let description = fm_desc
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| extract_first_body_paragraph(&lines[body_start_idx..]));

    let offset = text.split_inclusive('\n').take(body_start_idx).map(str::len).sum::<usize>();
    (name, description, &text[offset..])
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(after_open) = trimmed.strip_prefix('"') {
        let mut out = String::with_capacity(after_open.len());
        let mut chars = after_open.chars();
        let mut closed = false;
        while let Some(c) = chars.next() {
            if c == '\\' {
                match chars.next() {
                    Some('n') => out.push(' '),
                    Some('t') => out.push(' '),
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => break,
                }
            } else if c == '"' {
                closed = true;
                break;
            } else {
                out.push(c);
            }
        }
        if closed {
            let rest = chars.as_str().trim_start();
            if rest.is_empty() || rest.starts_with('#') {
                return out;
            }
        }
    }
    if let Some(after_open) = trimmed.strip_prefix('\'') {
        let mut out = String::with_capacity(after_open.len());
        let mut chars = after_open.chars().peekable();
        let mut closed = false;
        while let Some(c) = chars.next() {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                } else {
                    closed = true;
                    break;
                }
            } else {
                out.push(c);
            }
        }
        if closed {
            let rest: String = chars.collect();
            let rest_trimmed = rest.trim_start();
            if rest_trimmed.is_empty() || rest_trimmed.starts_with('#') {
                return out;
            }
        }
    }
    // Strip inline `# comment` preceded by whitespace for unquoted values
    if let Some(hash_idx) = trimmed.find(" #").or_else(|| trimmed.find("\t#")) {
        return trimmed[..hash_idx].trim().to_string();
    }
    trimmed.to_string()
}

fn extract_first_body_paragraph(lines: &[&str]) -> String {
    let mut para: Vec<&str> = Vec::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if !para.is_empty() {
                break;
            }
            continue;
        }
        if trimmed.starts_with('#') || trimmed.starts_with("```") {
            if !para.is_empty() {
                break;
            }
            continue;
        }
        para.push(trimmed);
        if para.len() >= 3 {
            break;
        }
    }
    let joined = para.join(" ");
    let clipped: String = joined.chars().take(180).collect();
    if joined.chars().count() > 180 {
        format!("{clipped}…")
    } else {
        clipped
    }
}

fn slugify_skill_name(raw: &str) -> String {
    let trimmed = raw.trim();
    let is_ascii_clean = !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
        && !trimmed.starts_with('-')
        && !trimmed.ends_with('-');
    if is_ascii_clean {
        return trimmed.to_string();
    }
    let mut slug = String::with_capacity(trimmed.len());
    let mut prev_dash = false;
    for ch in trimmed.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let base = slug.trim_matches('-');
    if base.is_empty() {
        format!("skill-{}", short_hash_6(trimmed))
    } else if trimmed.chars().any(|c| !c.is_ascii()) {
        format!("{base}-{}", short_hash_6(trimmed))
    } else {
        base.to_string()
    }
}

fn short_hash_6(raw: &str) -> String {
    let digest = Sha256::digest(raw.as_bytes());
    format!("{:02x}{:02x}{:02x}", digest[0], digest[1], digest[2])
}

fn is_probably_binary(bytes: &[u8]) -> bool {
    let sample = bytes.len().min(8192);
    bytes[..sample].contains(&0)
}

pub(crate) fn strip_verbatim_prefix(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.to_string()
    }
}

fn normalized_path_key(path: &Path) -> String {
    let plain = strip_verbatim_prefix(path);
    #[cfg(windows)]
    {
        plain.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        plain
    }
}

fn is_within_canonical_root(candidate: &Path, root: &Path) -> bool {
    let mut cand_iter = candidate.components();
    for root_comp in root.components() {
        let Some(cand_comp) = cand_iter.next() else {
            return false;
        };
        #[cfg(windows)]
        let eq = cand_comp
            .as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&root_comp.as_os_str().to_string_lossy());
        #[cfg(not(windows))]
        let eq = cand_comp == root_comp;
        if !eq {
            return false;
        }
    }
    true
}

fn truncate_utf8_bytes(text: &str, max_bytes: usize, suffix: &str) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn markdown_commands_are_bounded_and_project_commands_shadow_global() {
        let temp = tempfile::tempdir().unwrap();
        let ws = temp.path().join("workspace");
        let home = temp.path().join("home");
        let global = vec![
            (home.join(".agents/skills"), String::new()),
            (home.join(".claude/skills"), String::new()),
        ];
        let project = ws.join(".claude/commands");
        let user = home.join(".agents/commands");
        std::fs::create_dir_all(project.join("nested")).unwrap();
        std::fs::create_dir_all(&user).unwrap();
        for (path, body) in [
            (project.join("Fix-Issue.md"), "project $ARGUMENTS"),
            (user.join("fix-issue.md"), "global"),
            (
                user.join("explain.md"),
                "---\r\ndescription: Explain\r\n---\r\nExplain here",
            ),
            (project.join("new.md"), "reserved"),
            (project.join("bad.name.md"), "invalid"),
            (project.join("nested/hidden.md"), "nested"),
        ] {
            std::fs::write(path, body).unwrap();
        }
        std::fs::write(
            project.join("large.md"),
            vec![b'x'; MAX_SKILL_READ_BYTES + 1],
        )
        .unwrap();
        let legacy: SkillsOverview =
            serde_json::from_value(serde_json::json!({"skills":[]})).unwrap();
        assert!(legacy.commands.is_empty());
        let catalog = list_commands(Some(&ws), &global);
        assert_eq!(
            catalog.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            ["explain", "Fix-Issue"]
        );
        assert_eq!(catalog[0].scope, SkillScope::Global);
        assert_eq!(catalog[0].description, "Explain");
        assert_eq!(catalog[1].scope, SkillScope::Project);
        let context = |text| command_context(text, Some(&ws), &global);
        assert_eq!(
            context("/fix-issue\t#42").as_deref(),
            Some("[自定义工作流指令: /fix-issue]\nproject #42")
        );
        assert_eq!(
            context("/explain x").as_deref(),
            Some("[自定义工作流指令: /explain]\nExplain here\n\n用户输入参数：x")
        );
        assert!(context("/FIX-ISSUE #43").unwrap().ends_with("project #43"));
        assert!(context("/explain").unwrap().ends_with("Explain here"));
        for prompt in ["/run-extra", "/../run", "/new", "/large", "regular /run"] {
            assert!(context(prompt).is_none());
        }
    }

    #[test]
    fn scans_one_level_only_dedups_project_over_global_and_parses_frontmatter() {
        let ws = TempDir::new().unwrap();
        let global_dir = TempDir::new().unwrap();

        // Project skill overrides same-named global skill
        let proj_skill = ws.path().join(".agents/skills/my-skill");
        std::fs::create_dir_all(&proj_skill).unwrap();
        std::fs::write(
            proj_skill.join("SKILL.md"),
            "\u{FEFF}---\nname: \"My-Skill\"\ndescription: >-\n  项目级覆盖全局的\n  多行折叠简介\n---\n# 标题\n正文内容",
        )
        .unwrap();

        // Nested 2-level skill MUST NOT be scanned
        let deep_skill = proj_skill.join("nested-deep");
        std::fs::create_dir_all(&deep_skill).unwrap();
        std::fs::write(
            deep_skill.join("SKILL.md"),
            "---\nname: deep-hidden\ndescription: should not scan\n---\n",
        )
        .unwrap();

        // Global same-name skill (should be shadowed by project) + unique global skill (fallback description)
        let global_dup = global_dir.path().join("my-skill");
        std::fs::create_dir_all(&global_dup).unwrap();
        std::fs::write(
            global_dup.join("SKILL.md"),
            "---\nname: my-skill\ndescription: global version\n---\n",
        )
        .unwrap();

        let global_only = global_dir.path().join("rust-audit");
        std::fs::create_dir_all(&global_only).unwrap();
        std::fs::write(
            global_only.join("SKILL.md"),
            "# Rust Audit\n\n检查不安全块与并发锁序的首段兜底简介。\n\n第二段内容。",
        )
        .unwrap();

        // Workspace AGENTS.md
        std::fs::write(ws.path().join("AGENTS.md"), "# 项目规则\n禁止触碰封存目录。").unwrap();

        let bundle = scan_skills_and_rules(
            Some(ws.path()),
            &[(global_dir.path().to_path_buf(), "全局 (test)".into())],
            &["global:rust-audit".into()],
        );

        assert_eq!(bundle.overview.skills.len(), 2);
        let first = &bundle.overview.skills[0];
        assert_eq!(first.id, "project:my-skill");
        assert_eq!(first.scope, SkillScope::Project);
        assert_eq!(first.description, "项目级覆盖全局的 多行折叠简介");
        assert!(first.enabled);

        let second = &bundle.overview.skills[1];
        assert_eq!(second.id, "global:rust-audit");
        assert_eq!(second.scope, SkillScope::Global);
        assert!(second.description.contains("首段兜底简介"));
        assert!(!second.enabled);

        assert_eq!(bundle.overview.project_rules.len(), 1);
        assert_eq!(bundle.overview.project_rules[0].filename, "AGENTS.md");
    }

    #[test]
    fn skill_read_enforces_enabled_state_confinement_truncation_and_symlink_rejection() {
        let ws = TempDir::new().unwrap();
        let outside = TempDir::new().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "top-secret").unwrap();

        let skill_dir = ws.path().join(".agents/skills/demo");
        let refs_dir = skill_dir.join("references");
        std::fs::create_dir_all(&refs_dir).unwrap();
        std::fs::write(
            skill_dir.join("SKILL.md"),
            "---\nname: demo\ndescription: demo skill\n---\n完整技能指引内容",
        )
        .unwrap();
        std::fs::write(refs_dir.join("guide.md"), "a".repeat(40 * 1024)).unwrap();

        let bundle = scan_skills_and_rules(Some(ws.path()), &[], &[]);
        let skills = &bundle.overview.skills;
        assert_eq!(skills.len(), 1);

        // Normal read of SKILL.md
        let (_, rel, body) = read_enabled_skill_file(skills, "project:demo", None).unwrap();
        assert_eq!(rel, "SKILL.md");
        assert!(body.contains("完整技能指引内容"));

        // Truncates > 32 KiB reference file safely
        let (_, ref_rel, ref_body) =
            read_enabled_skill_file(skills, "project:demo", Some("references/guide.md")).unwrap();
        assert_eq!(ref_rel, "references/guide.md");
        assert!(ref_body.contains("超过 32 KiB 上限"));

        // Rejects traversal, absolute paths, and Windows NTFS ADS / drive-relative `:` tricks
        assert!(read_enabled_skill_file(skills, "project:demo", Some("../secret.txt")).is_err());
        assert!(read_enabled_skill_file(skills, "project:demo", Some("/etc/passwd")).is_err());
        assert!(read_enabled_skill_file(skills, "project:demo", Some("C:\\Windows\\win.ini")).is_err());
        assert!(
            read_enabled_skill_file(skills, "project:demo", Some("SKILL.md:Zone.Identifier"))
                .unwrap_err()
                .contains("冒号")
        );
        assert!(
            read_enabled_skill_file(skills, "project:demo", Some("SKILL.md::$DATA"))
                .unwrap_err()
                .contains("冒号")
        );
        assert!(
            read_enabled_skill_file(skills, "project:demo", Some("C:SKILL.md"))
                .unwrap_err()
                .contains("冒号")
        );
        assert!(
            read_enabled_skill_file(skills, "project:demo", Some("references/guide.md:stream"))
                .unwrap_err()
                .contains("冒号")
        );

        // Bounded read handles > 32 KiB multi-byte UTF-8 without failing UTF-8 decoding
        std::fs::write(refs_dir.join("utf8_large.md"), "网".repeat(16 * 1024)).unwrap();
        let (_, utf8_rel, utf8_body) =
            read_enabled_skill_file(skills, "project:demo", Some("references/utf8_large.md"))
                .unwrap();
        assert_eq!(utf8_rel, "references/utf8_large.md");
        assert!(utf8_body.contains("超过 32 KiB 上限"));

        // Quoted YAML frontmatter with trailing `# comment` parses cleanly
        let (q_name, q_desc) = parse_skill_frontmatter(
            "---\nname: \"quoted-skill\" # trailing note\ndescription: 'It''s #inside #1' # comment\n---\nbody",
            "fallback",
        );
        assert_eq!(q_name, "quoted-skill");
        assert_eq!(q_desc, "It's #inside #1");

        // Rejects disabled skill
        let disabled_bundle =
            scan_skills_and_rules(Some(ws.path()), &[], &["project:demo".into()]);
        assert!(read_enabled_skill_file(&disabled_bundle.overview.skills, "project:demo", None).is_err());

        // Rejects symlink escaping outside skill root (if OS allows symlink creation)
        #[cfg(windows)]
        let link_res = std::os::windows::fs::symlink_file(
            outside.path().join("secret.txt"),
            skill_dir.join("escape.txt"),
        );
        #[cfg(unix)]
        let link_res = std::os::unix::fs::symlink(
            outside.path().join("secret.txt"),
            skill_dir.join("escape.txt"),
        );
        if link_res.is_ok() {
            let err = read_enabled_skill_file(skills, "project:demo", Some("escape.txt")).unwrap_err();
            assert!(err.contains("符号链接") || err.contains("逃逸"));
        }
    }
}
