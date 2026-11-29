use crate::path_guard::{resolve_workspace_path, strip_verbatim_prefix, AccessMode};
use crate::process::CREATE_NO_WINDOW_FLAG;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use sudex_protocol::{
    GitCommitResult, GitFileStatusKind, GitWorkingTreeFile, GitWorkingTreeOverview,
    WorktreeMergeOutcome,
};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

static WORKTREE_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Fast zero-subprocess detection of whether `start` lies inside a Git repository or worktree,
/// returning `(is_git_repo, current_branch)`.
pub fn detect_git_repo_and_branch(start: &Path) -> (bool, Option<String>) {
    let mut cur = Some(start);
    for _ in 0..8 {
        let Some(dir) = cur else {
            break;
        };
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            let branch = read_head_branch(&dot_git.join("HEAD"));
            return (true, branch);
        }
        if dot_git.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&dot_git) {
                for line in raw.lines() {
                    if let Some(rest) = line.trim().strip_prefix("gitdir:") {
                        let gitdir_str = rest.trim();
                        if !gitdir_str.is_empty() {
                            let gitdir_path = Path::new(gitdir_str);
                            let resolved_gitdir = if gitdir_path.is_absolute() {
                                gitdir_path.to_path_buf()
                            } else {
                                dir.join(gitdir_path)
                            };
                            let branch = read_head_branch(&resolved_gitdir.join("HEAD"));
                            return (true, branch);
                        }
                    }
                }
            }
            return (true, None);
        }
        cur = dir.parent();
    }
    (false, None)
}

fn read_head_branch(head_file: &Path) -> Option<String> {
    let content = std::fs::read_to_string(head_file).ok()?;
    let trimmed = content.trim();
    if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
        let clean = branch.trim();
        if !clean.is_empty() {
            return Some(clean.to_string());
        }
    }
    if trimmed.len() >= 7 && trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return Some(format!("detached@{}", &trimmed[..7]));
    }
    None
}

fn run_git_sync(cwd: &Path, args: &[&str]) -> Result<(i32, String, String), String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(strip_verbatim_prefix(cwd))
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("无法调用本机 git 命令：{e}"))?;
    let code = out.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Ok((code, stdout, stderr))
}

fn sanitize_worktree_slug(raw: &str) -> String {
    let mut out = String::with_capacity(28);
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        let mapped = if ch.is_ascii_alphanumeric() {
            Some(ch.to_ascii_lowercase())
        } else if matches!(ch, '-' | '_' | ' ' | '/' | '.') {
            Some('-')
        } else {
            None
        };
        if let Some(c) = mapped {
            if c == '-' {
                if !out.is_empty() && !prev_dash {
                    out.push('-');
                    prev_dash = true;
                }
            } else {
                out.push(c);
                prev_dash = false;
            }
            if out.len() >= 24 {
                break;
            }
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "session".to_string()
    } else {
        trimmed
    }
}

fn short_unique_suffix() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let seq = WORKTREE_COUNTER.fetch_add(1, Ordering::Relaxed);
    let mixed = nanos.wrapping_mul(6364136223846793005).wrapping_add(seq);
    format!("{:06x}", mixed & 0x00ff_ffff)
}

/// Creates a managed Git worktree + branch (`sudex/<slug>-<suffix>`) under `worktree_parent_dir`.
/// If `repo_root_raw` points to a subdirectory inside a larger Git repository, preserves the same
/// relative subdirectory path inside the newly created worktree!
pub fn create_managed_worktree(
    repo_root_raw: &str,
    worktree_parent_dir: &Path,
    slug: &str,
) -> Result<(String, String), String> {
    let input_path = PathBuf::from(repo_root_raw.trim());
    if !input_path.is_dir() {
        return Err(format!("工作区目录不存在：{}", repo_root_raw.trim()));
    }
    let canon_input = std::fs::canonicalize(&input_path)
        .map_err(|e| format!("无法规范化工作区路径：{e}"))?;

    let (tl_code, tl_out, tl_err) = run_git_sync(&canon_input, &["rev-parse", "--show-toplevel"])?;
    if tl_code != 0 || tl_out.is_empty() {
        return Err(format!(
            "当前工作区不是有效的 Git 仓库，无法创建独立 Worktree（{}）",
            if tl_err.is_empty() { "git rev-parse 失败" } else { tl_err.as_str() }
        ));
    }
    let canon_toplevel = std::fs::canonicalize(Path::new(&tl_out))
        .unwrap_or_else(|_| PathBuf::from(&tl_out));

    let (head_code, _, _) = run_git_sync(&canon_toplevel, &["rev-parse", "--verify", "HEAD"])?;
    if head_code != 0 {
        return Err(
            "当前 Git 仓库尚无初始提交（HEAD 不存在），请先完成首次 commit 后再创建独立 Worktree"
                .into(),
        );
    }

    let rel_subdir: Option<PathBuf> = canon_input
        .strip_prefix(&canon_toplevel)
        .ok()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf);

    std::fs::create_dir_all(worktree_parent_dir)
        .map_err(|e| format!("创建受管 Worktree 父目录失败：{e}"))?;
    let canon_parent = std::fs::canonicalize(worktree_parent_dir)
        .unwrap_or_else(|_| worktree_parent_dir.to_path_buf());

    let clean_slug = sanitize_worktree_slug(slug);
    let suffix = short_unique_suffix();
    let dir_name = format!("wt-{clean_slug}-{suffix}");
    let branch_name = format!("sudex/{clean_slug}-{suffix}");
    let wt_root = canon_parent.join(&dir_name);
    let wt_root_plain = strip_verbatim_prefix(&wt_root);

    let (add_code, _, add_err) = run_git_sync(
        &canon_toplevel,
        &["worktree", "add", "-b", &branch_name, &wt_root_plain, "HEAD"],
    )?;
    if add_code != 0 {
        return Err(format!(
            "创建 Git Worktree 失败：{}",
            if add_err.is_empty() {
                format!("退出码 {add_code}")
            } else {
                add_err
            }
        ));
    }

    let effective_ws = match rel_subdir {
        Some(sub) => {
            let candidate = wt_root.join(sub);
            if candidate.is_dir() {
                candidate
            } else {
                wt_root
            }
        }
        None => wt_root,
    };
    let canon_effective = std::fs::canonicalize(&effective_ws).unwrap_or(effective_ws);
    Ok((strip_verbatim_prefix(&canon_effective), branch_name))
}

/// Safely removes a clean (unmodified) managed worktree created by SuDex when its thread is deleted.
/// Never force-deletes dirty worktrees or unmerged commits:
/// - If uncommitted or untracked changes exist in the worktree, keeps the worktree intact and returns `Ok(false)`.
/// - If the worktree is clean, removes the worktree directory; if `branch_name` has 0 commits ahead of
///   `base_root`'s `HEAD`, also deletes the temporary `sudex/*` branch via `git branch -d`.
pub fn cleanup_managed_worktree(
    base_root_raw: &str,
    worktree_path_raw: &str,
    branch_name: &str,
) -> Result<bool, String> {
    if !branch_name.starts_with("sudex/") {
        return Ok(false);
    }
    let base_path = PathBuf::from(base_root_raw.trim());
    if !base_path.is_dir() {
        return Ok(false);
    }
    let canon_base = std::fs::canonicalize(&base_path).unwrap_or(base_path);
    let (base_tl_code, base_tl_out, _) =
        run_git_sync(&canon_base, &["rev-parse", "--show-toplevel"])?;
    if base_tl_code != 0 || base_tl_out.is_empty() {
        return Ok(false);
    }
    let base_toplevel = std::fs::canonicalize(Path::new(&base_tl_out))
        .unwrap_or_else(|_| PathBuf::from(&base_tl_out));

    let wt_path = PathBuf::from(worktree_path_raw.trim());
    if !wt_path.exists() {
        let _ = run_git_sync(&base_toplevel, &["worktree", "prune"]);
        return Ok(true);
    }
    let canon_wt = std::fs::canonicalize(&wt_path).unwrap_or(wt_path);
    let (wt_tl_code, wt_tl_out, _) =
        run_git_sync(&canon_wt, &["rev-parse", "--show-toplevel"])?;
    if wt_tl_code != 0 || wt_tl_out.is_empty() {
        return Ok(false);
    }
    let wt_toplevel =
        std::fs::canonicalize(Path::new(&wt_tl_out)).unwrap_or_else(|_| PathBuf::from(&wt_tl_out));

    if wt_toplevel == base_toplevel {
        return Ok(false);
    }
    let wt_dir_name = wt_toplevel
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default();
    if !wt_dir_name.starts_with("wt-") {
        return Ok(false);
    }

    let (st_code, st_out, _) = run_git_sync(
        &wt_toplevel,
        &["status", "--porcelain", "--untracked-files=normal"],
    )?;
    if st_code != 0 || !st_out.trim().is_empty() {
        // Dirty worktree: preserve all uncommitted/untracked files on disk!
        return Ok(false);
    }

    let ahead_commits: usize = run_git_sync(
        &base_toplevel,
        &["rev-list", "--count", &format!("HEAD..{branch_name}")],
    )
    .ok()
    .filter(|(c, _, _)| *c == 0)
    .and_then(|(_, out, _)| out.trim().parse::<usize>().ok())
    .unwrap_or(1);

    let wt_plain = strip_verbatim_prefix(&wt_toplevel);
    let (rm_code, _, _) = run_git_sync(&base_toplevel, &["worktree", "remove", &wt_plain])?;
    if rm_code != 0 {
        return Ok(false);
    }

    if ahead_commits == 0 {
        let _ = run_git_sync(&base_toplevel, &["branch", "-d", branch_name]);
    }
    Ok(true)
}

const MAX_GIT_OVERVIEW_FILES: usize = 200;
const MAX_UNTRACKED_DIFF_FILES: usize = 60;
const MAX_UNTRACKED_PREVIEW_BYTES: usize = 128 * 1024;
const MAX_PER_FILE_DIFF_BYTES: usize = 24 * 1024;
const MAX_REVIEW_CONTEXT_BYTES: usize = 44 * 1024;

fn run_git_bytes(cwd: &Path, args: &[&str]) -> Result<(i32, Vec<u8>, String), String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(strip_verbatim_prefix(cwd))
        .arg("-c")
        .arg("core.quotepath=false")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW_FLAG);
    }
    let out = cmd
        .output()
        .map_err(|e| format!("无法调用本机 git 命令：{e}"))?;
    let code = out.status.code().unwrap_or(-1);
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    Ok((code, out.stdout, stderr))
}

fn is_sensitive_secret_path(rel_posix: &str) -> bool {
    let lower = rel_posix.trim().to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(lower.as_str());
    if name == ".env"
        || (name.starts_with(".env.")
            && !matches!(
                name,
                ".env.example" | ".env.sample" | ".env.template"
            ))
    {
        return true;
    }
    if matches!(
        name,
        "id_rsa" | "id_ed25519" | "id_ecdsa" | ".npmrc" | ".pypirc" | "credentials.json"
    ) {
        return true;
    }
    name.ends_with(".pem") || name.ends_with(".key") || name.ends_with(".pfx")
}

fn clip_utf8_bytes(text: &str, max_bytes: usize, suffix: &str) -> String {
    if text.len() <= max_bytes {
        return text.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}

fn classify_porcelain_status(x: char, y: char) -> GitFileStatusKind {
    if x == '?' && y == '?' {
        return GitFileStatusKind::Untracked;
    }
    if matches!(x, 'U' | 'D' | 'A') && matches!(y, 'U' | 'D' | 'A')
        && (x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D'))
    {
        return GitFileStatusKind::Conflicted;
    }
    if x == 'R' || y == 'R' || x == 'C' || y == 'C' {
        return GitFileStatusKind::Renamed;
    }
    if x == 'A' || y == 'A' {
        return GitFileStatusKind::Added;
    }
    if x == 'D' || y == 'D' {
        return GitFileStatusKind::Deleted;
    }
    GitFileStatusKind::Modified
}

fn parse_multi_file_unified_diff(raw_diff: &str) -> HashMap<String, (String, u32, u32)> {
    let mut map: HashMap<String, (String, u32, u32)> = HashMap::new();
    if raw_diff.trim().is_empty() {
        return map;
    }
    let normalized = raw_diff.replace("\r\n", "\n");
    let mut sections: Vec<&str> = Vec::new();
    let mut start = 0usize;
    for (idx, _) in normalized.match_indices("\ndiff --git ") {
        sections.push(&normalized[start..idx]);
        start = idx + 1;
    }
    sections.push(&normalized[start..]);

    for sec in sections {
        let trimmed = sec.trim_matches('\n');
        if !trimmed.starts_with("diff --git ") {
            continue;
        }
        let mut target_path: Option<String> = None;
        let mut fallback_old_path: Option<String> = None;
        let mut added: u32 = 0;
        let mut removed: u32 = 0;
        let mut in_hunk = false;

        for line in trimmed.lines() {
            if !in_hunk {
                if let Some(rest) = line.strip_prefix("+++ b/") {
                    target_path = Some(rest.trim().to_string());
                    continue;
                }
                if let Some(rest) = line.strip_prefix("--- a/") {
                    fallback_old_path = Some(rest.trim().to_string());
                    continue;
                }
                if line.starts_with("@@ ") {
                    in_hunk = true;
                    continue;
                }
            } else if line.starts_with("@@ ") {
                continue;
            } else if line.starts_with('+') && !line.starts_with("+++ ") {
                added = added.saturating_add(1);
            } else if line.starts_with('-') && !line.starts_with("--- ") {
                removed = removed.saturating_add(1);
            }
        }

        let Some(rel_key) = target_path.or(fallback_old_path) else {
            continue;
        };
        let clipped = clip_utf8_bytes(
            trimmed,
            MAX_PER_FILE_DIFF_BYTES,
            "\n...[单文件 Diff 超过 24 KiB 上限，后续已截断]",
        );
        map.entry(rel_key)
            .and_modify(|existing| {
                existing.0.push_str("\n\n");
                existing.0.push_str(&clipped);
                existing.1 = existing.1.saturating_add(added);
                existing.2 = existing.2.saturating_add(removed);
            })
            .or_insert((clipped, added, removed));
    }
    map
}

fn build_untracked_file_diff(full_path: &Path, rel_posix: &str) -> Option<(String, u32)> {
    if is_sensitive_secret_path(rel_posix) {
        return None;
    }
    let meta = std::fs::symlink_metadata(full_path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let f = std::fs::File::open(full_path).ok()?;
    let mut buf = Vec::with_capacity((meta.len() as usize).min(MAX_UNTRACKED_PREVIEW_BYTES + 1));
    f.take((MAX_UNTRACKED_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .ok()?;
    let truncated = buf.len() > MAX_UNTRACKED_PREVIEW_BYTES;
    if truncated {
        buf.truncate(MAX_UNTRACKED_PREVIEW_BYTES);
    }
    if buf.iter().take(4096).any(|&b| b == 0) {
        return None;
    }
    let clean_bytes = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&buf);
    let text = match std::str::from_utf8(clean_bytes) {
        Ok(s) => s,
        Err(err) if truncated && err.error_len().is_none() => {
            std::str::from_utf8(&clean_bytes[..err.valid_up_to()]).ok()?
        }
        Err(_) => return None,
    };
    let norm = text.replace("\r\n", "\n");
    let lines: Vec<&str> = norm.lines().collect();
    let count = lines.len() as u32;
    let mut diff = format!(
        "diff --git a/{rel_posix} b/{rel_posix}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel_posix}\n@@ -0,0 +1,{} @@\n",
        count.max(1)
    );
    for l in &lines {
        diff.push('+');
        diff.push_str(l);
        diff.push('\n');
        if diff.len() >= MAX_PER_FILE_DIFF_BYTES {
            diff.push_str("...[未跟踪新文件预览已截断]\n");
            break;
        }
    }
    if truncated && !diff.ends_with("已截断]\n") {
        diff.push_str("...[文件超过 128 KiB，预览已截断]\n");
    }
    Some((diff, count))
}

/// Inspects live Git working-tree changes scoped strictly to `workspace_root_raw`
/// (supports both repo root and monorepo subdirectories via `--relative` & `rev-parse --show-prefix`).
pub fn inspect_git_working_tree(
    workspace_root_raw: &str,
    worktree_branch: Option<&str>,
    worktree_base_root: Option<&str>,
) -> Result<GitWorkingTreeOverview, String> {
    let trimmed = workspace_root_raw.trim();
    if trimmed.is_empty() {
        return Ok(GitWorkingTreeOverview::default());
    }
    let ws_path = PathBuf::from(trimmed);
    if !ws_path.is_dir() {
        return Ok(GitWorkingTreeOverview::default());
    }
    let canon_ws = std::fs::canonicalize(&ws_path).unwrap_or(ws_path);
    let ws_display = strip_verbatim_prefix(&canon_ws);

    let (tl_code, tl_out, _) = run_git_sync(&canon_ws, &["rev-parse", "--show-toplevel"])?;
    if tl_code != 0 || tl_out.is_empty() {
        return Ok(GitWorkingTreeOverview {
            is_git_repo: false,
            workspace_root: Some(ws_display),
            ..Default::default()
        });
    }
    let toplevel =
        std::fs::canonicalize(Path::new(&tl_out)).unwrap_or_else(|_| PathBuf::from(&tl_out));
    let (_, branch) = detect_git_repo_and_branch(&canon_ws);

    let prefix = run_git_bytes(&canon_ws, &["rev-parse", "--show-prefix"])
        .ok()
        .filter(|(c, _, _)| *c == 0)
        .map(|(_, b, _)| String::from_utf8_lossy(&b).trim().replace('\\', "/"))
        .unwrap_or_default();

    let (st_code, st_bytes, st_err) = run_git_bytes(
        &canon_ws,
        &["status", "--porcelain=v1", "-z", "-uall", "--", "."],
    )?;
    if st_code != 0 {
        return Err(format!(
            "读取 Git 工作树状态失败：{}",
            if st_err.is_empty() {
                format!("退出码 {st_code}")
            } else {
                st_err
            }
        ));
    }

    let has_head = run_git_sync(&toplevel, &["rev-parse", "--verify", "HEAD"])
        .is_ok_and(|(c, _, _)| c == 0);
    let mut diff_map: HashMap<String, (String, u32, u32)> = if has_head {
        let (_, diff_bytes, _) = run_git_bytes(
            &canon_ws,
            &["diff", "--relative", "--no-color", "--unified=3", "HEAD", "--", "."],
        )?;
        parse_multi_file_unified_diff(&String::from_utf8_lossy(&diff_bytes))
    } else {
        let mut combined = String::new();
        if let Ok((_, cached_b, _)) = run_git_bytes(
            &canon_ws,
            &["diff", "--relative", "--no-color", "--unified=3", "--cached", "--", "."],
        ) {
            combined.push_str(&String::from_utf8_lossy(&cached_b));
        }
        if let Ok((_, unstaged_b, _)) = run_git_bytes(
            &canon_ws,
            &["diff", "--relative", "--no-color", "--unified=3", "--", "."],
        ) {
            if !combined.is_empty() && !unstaged_b.is_empty() {
                combined.push('\n');
            }
            combined.push_str(&String::from_utf8_lossy(&unstaged_b));
        }
        parse_multi_file_unified_diff(&combined)
    };

    let tokens: Vec<&[u8]> = st_bytes.split(|&b| b == 0).collect();
    let mut idx = 0usize;
    let mut files: Vec<GitWorkingTreeFile> = Vec::new();
    let mut untracked_diff_count = 0usize;
    let mut total_added: u32 = 0;
    let mut total_removed: u32 = 0;
    let mut truncated = false;

    while idx < tokens.len() {
        let rec = tokens[idx];
        idx += 1;
        if rec.len() < 4 || rec[2] != b' ' {
            continue;
        }
        let x = rec[0] as char;
        let y = rec[1] as char;
        let repo_rel = String::from_utf8_lossy(&rec[3..]).replace('\\', "/");
        let orig_repo_rel = if matches!(x, 'R' | 'C')
            && idx < tokens.len()
            && !tokens[idx].is_empty()
        {
            let orig = String::from_utf8_lossy(tokens[idx]).replace('\\', "/");
            idx += 1;
            Some(orig)
        } else {
            None
        };

        let ws_rel = if !prefix.is_empty() {
            let Some(stripped) = repo_rel.strip_prefix(&prefix) else {
                continue;
            };
            stripped.to_string()
        } else {
            repo_rel
        };
        if ws_rel.is_empty() {
            continue;
        }
        let orig_ws_rel = orig_repo_rel.map(|orig| {
            if !prefix.is_empty() {
                orig.strip_prefix(&prefix).unwrap_or(&orig).to_string()
            } else {
                orig
            }
        });

        if files.len() >= MAX_GIT_OVERVIEW_FILES {
            truncated = true;
            break;
        }

        let status = classify_porcelain_status(x, y);
        let staged = !matches!(x, ' ' | '?' | '!');
        let unstaged = !matches!(y, ' ' | '!');

        let (unified_diff, added_lines, removed_lines) = if is_sensitive_secret_path(&ws_rel) {
            (
                Some(format!(
                    "# 敏感凭据文件 `{ws_rel}` 已隐藏明文 Diff 预览（安全保护红线）"
                )),
                0,
                0,
            )
        } else if let Some((d, add_n, rem_n)) = diff_map.remove(&ws_rel) {
            (Some(d), add_n, rem_n)
        } else if status == GitFileStatusKind::Untracked
            && untracked_diff_count < MAX_UNTRACKED_DIFF_FILES
        {
            untracked_diff_count += 1;
            let full_candidate = canon_ws.join(ws_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
            match build_untracked_file_diff(&full_candidate, &ws_rel) {
                Some((d, add_n)) => (Some(d), add_n, 0),
                None => (None, 0, 0),
            }
        } else {
            (None, 0, 0)
        };

        total_added = total_added.saturating_add(added_lines);
        total_removed = total_removed.saturating_add(removed_lines);
        files.push(GitWorkingTreeFile {
            path: ws_rel,
            orig_path: orig_ws_rel,
            status,
            staged,
            unstaged,
            added_lines,
            removed_lines,
            unified_diff,
        });
    }

    let wt_branch_clean = worktree_branch
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let wt_base_clean = worktree_base_root
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut base_branch: Option<String> = None;
    let mut ahead_of_base: u32 = 0;
    if let (Some(ref wt_br), Some(ref base_raw)) = (&wt_branch_clean, &wt_base_clean) {
        let base_path = PathBuf::from(base_raw);
        if base_path.is_dir() {
            base_branch = detect_git_repo_and_branch(&base_path).1;
            if let Ok((0, base_tl, _)) =
                run_git_sync(&base_path, &["rev-parse", "--show-toplevel"])
            {
                let base_tl_path = PathBuf::from(base_tl);
                if let Ok((0, cnt_str, _)) = run_git_sync(
                    &base_tl_path,
                    &["rev-list", "--count", &format!("HEAD..{wt_br}")],
                ) {
                    ahead_of_base = cnt_str.trim().parse::<u32>().unwrap_or(0);
                }
            }
        }
    }

    Ok(GitWorkingTreeOverview {
        is_git_repo: true,
        workspace_root: Some(ws_display),
        branch,
        base_branch,
        ahead_of_base,
        worktree_branch: wt_branch_clean,
        worktree_base_root: wt_base_clean,
        files,
        total_added,
        total_removed,
        truncated,
    })
}

/// Builds a bounded live Git change snapshot for `/review` Round-0 turn context injection.
pub fn build_git_review_context(workspace_root_raw: &str) -> Result<String, String> {
    let overview = inspect_git_working_tree(workspace_root_raw, None, None)?;
    if !overview.is_git_repo {
        return Err("当前工作区不是有效的 Git 仓库，无法自动采集 Git 变更".into());
    }
    let branch_label = overview.branch.as_deref().unwrap_or("HEAD");
    if overview.files.is_empty() {
        let recent_log = run_git_sync(
            Path::new(workspace_root_raw.trim()),
            &["log", "-n", "3", "--stat", "--no-color"],
        )
        .ok()
        .filter(|(c, _, _)| *c == 0)
        .map(|(_, out, _)| out)
        .unwrap_or_default();
        return Ok(format!(
            "[当前工作区 Git 状态快照 (/review 自动采集 · 分支 `{branch_label}`)]\n\
             当前工作树干净（无未提交改动）。最近提交摘要：\n{}",
            clip_utf8_bytes(&recent_log, 8 * 1024, "\n...[日志已截断]")
        ));
    }

    let mut out = format!(
        "[当前工作区 Git 变更快照 (/review 自动采集 · 分支 `{branch_label}` · 共 {} 个文件 · +{} / -{})]\n### 变更文件清单\n",
        overview.files.len(),
        overview.total_added,
        overview.total_removed
    );
    for f in &overview.files {
        out.push_str(&format!(
            "- `{}` ({:?}, +{} / -{})\n",
            f.path, f.status, f.added_lines, f.removed_lines
        ));
    }
    out.push_str("\n### Unified Diff 详情\n");
    for f in &overview.files {
        let Some(ref diff_text) = f.unified_diff else {
            continue;
        };
        if out.len() + diff_text.len() > MAX_REVIEW_CONTEXT_BYTES {
            let remain = MAX_REVIEW_CONTEXT_BYTES.saturating_sub(out.len());
            if remain > 256 {
                out.push_str(&clip_utf8_bytes(
                    diff_text,
                    remain,
                    "\n...[其余文件 Diff 因长度限制已省略，可按需调用 `file_read` 查看完整代码]",
                ));
            } else {
                out.push_str("\n...[其余文件 Diff 因长度限制已省略，可按需调用 `file_read` 查看完整代码]\n");
            }
            break;
        }
        out.push_str("```diff\n");
        out.push_str(diff_text);
        if !diff_text.ends_with('\n') {
            out.push('\n');
        }
        out.push_str("```\n");
    }
    Ok(out)
}

/// Stages and commits ONLY the specified workspace-relative `paths` inside `workspace_root_raw`,
/// enforcing SuDex path-boundary, `target/stable`, and secret-file protections.
pub fn commit_git_changes(
    workspace_root_raw: &str,
    paths: &[String],
    message: &str,
) -> Result<GitCommitResult, String> {
    let clean_msg = message.trim();
    if clean_msg.is_empty() {
        return Err("Git 提交说明不能为空".into());
    }
    if clean_msg.chars().count() > 4_000 {
        return Err("Git 提交说明过长（上限 4000 字符）".into());
    }
    if paths.is_empty() {
        return Err("请至少勾选 1 个需要提交的变更文件".into());
    }
    if paths.len() > MAX_GIT_OVERVIEW_FILES {
        return Err(format!(
            "单次内联提交最多支持选择 {MAX_GIT_OVERVIEW_FILES} 个文件"
        ));
    }

    let ws_path = PathBuf::from(workspace_root_raw.trim());
    if !ws_path.is_dir() {
        return Err(format!("工作区目录不存在：{}", workspace_root_raw.trim()));
    }
    let canon_ws = std::fs::canonicalize(&ws_path)
        .map_err(|e| format!("无法解析工作区真实目录：{e}"))?;
    let (tl_code, tl_out, tl_err) = run_git_sync(&canon_ws, &["rev-parse", "--show-toplevel"])?;
    if tl_code != 0 || tl_out.is_empty() {
        return Err(format!(
            "当前工作区不是有效的 Git 仓库：{}",
            if tl_err.is_empty() {
                "git rev-parse 失败"
            } else {
                tl_err.as_str()
            }
        ));
    }
    let toplevel =
        std::fs::canonicalize(Path::new(&tl_out)).unwrap_or_else(|_| PathBuf::from(&tl_out));

    let mut clean_rel_paths: Vec<String> = Vec::with_capacity(paths.len());
    for raw_p in paths {
        let trimmed = raw_p.trim();
        if trimmed.is_empty() {
            continue;
        }
        let resolved = resolve_workspace_path(&canon_ws, Some(trimmed), true, AccessMode::Write)?;
        if is_sensitive_secret_path(&resolved.rel_posix) {
            return Err(format!(
                "安全拦截：禁止通过面板直接暂存或提交敏感密钥/环境变量文件（{}）",
                resolved.rel_posix
            ));
        }
        if !clean_rel_paths.contains(&resolved.rel_posix) {
            clean_rel_paths.push(resolved.rel_posix);
        }
    }
    if clean_rel_paths.is_empty() {
        return Err("未找到有效可提交的变更文件路径".into());
    }

    let has_head = run_git_sync(&toplevel, &["rev-parse", "--verify", "HEAD"])
        .is_ok_and(|(c, _, _)| c == 0);

    let mut add_args: Vec<&str> = vec!["add", "-A", "--"];
    for p in &clean_rel_paths {
        add_args.push(p.as_str());
    }
    let (add_code, _, add_err) = run_git_sync(&canon_ws, &add_args)?;
    if add_code != 0 {
        return Err(format!(
            "暂存所选变更文件失败：{}",
            if add_err.is_empty() {
                format!("退出码 {add_code}")
            } else {
                add_err
            }
        ));
    }

    let (commit_code, commit_out, commit_err) = if has_head {
        let mut commit_args: Vec<&str> = vec!["commit", "-m", clean_msg, "--"];
        for p in &clean_rel_paths {
            commit_args.push(p.as_str());
        }
        run_git_sync(&canon_ws, &commit_args)?
    } else {
        run_git_sync(&canon_ws, &["commit", "-m", clean_msg])?
    };

    if commit_code != 0 {
        let detail = if !commit_err.is_empty() {
            commit_err
        } else if !commit_out.is_empty() {
            commit_out
        } else {
            format!("退出码 {commit_code}")
        };
        return Err(format!("执行 git commit 失败：{detail}"));
    }

    let (_, sha_out, _) = run_git_sync(&canon_ws, &["rev-parse", "--short", "HEAD"])?;
    let commit_sha = if sha_out.is_empty() {
        "HEAD".to_string()
    } else {
        sha_out
    };
    let (_, branch) = detect_git_repo_and_branch(&canon_ws);
    let overview = inspect_git_working_tree(&strip_verbatim_prefix(&canon_ws), None, None)?;
    let first_line = clean_msg.lines().next().unwrap_or(clean_msg);
    let summary = format!(
        "已在分支 `{}` 完成本地提交 `{commit_sha}`（{} 个文件）：{first_line}",
        branch.as_deref().unwrap_or("HEAD"),
        clean_rel_paths.len()
    );
    Ok(GitCommitResult {
        commit_sha,
        branch,
        committed_files: clean_rel_paths.len(),
        summary,
        overview,
    })
}

/// Merges a managed `sudex/*` isolated worktree branch back into `base_root_raw`'s active branch,
/// safely aborting on conflict and removing the managed worktree + branch once cleanly merged.
pub fn merge_managed_worktree(
    base_root_raw: &str,
    worktree_path_raw: &str,
    branch_name: &str,
    commit_message: Option<&str>,
) -> Result<WorktreeMergeOutcome, String> {
    merge_with_cleanup(base_root_raw, worktree_path_raw, branch_name, commit_message, || {
        cleanup_managed_worktree(base_root_raw, worktree_path_raw, branch_name.trim())
    })
}

pub(super) fn merge_with_cleanup(
    base_root_raw: &str,
    worktree_path_raw: &str,
    branch_name: &str,
    commit_message: Option<&str>,
    cleanup: impl FnOnce() -> Result<bool, String>,
) -> Result<WorktreeMergeOutcome, String> {
    let clean_branch = branch_name.trim();
    if !clean_branch.starts_with("sudex/") {
        return Err(format!(
            "仅支持合入 SuDex 托管创建的 `sudex/*` 隔离分支（当前：`{clean_branch}`）"
        ));
    }

    let base_path = PathBuf::from(base_root_raw.trim());
    if !base_path.is_dir() {
        return Err(format!("原主项目目录不存在：{}", base_root_raw.trim()));
    }
    let canon_base = std::fs::canonicalize(&base_path)
        .map_err(|e| format!("无法规范化原主项目路径：{e}"))?;
    let (base_tl_code, base_tl_out, base_tl_err) =
        run_git_sync(&canon_base, &["rev-parse", "--show-toplevel"])?;
    if base_tl_code != 0 || base_tl_out.is_empty() {
        return Err(format!(
            "原主项目不是有效的 Git 仓库：{}",
            if base_tl_err.is_empty() {
                "git rev-parse 失败"
            } else {
                base_tl_err.as_str()
            }
        ));
    }
    let base_toplevel = std::fs::canonicalize(Path::new(&base_tl_out))
        .unwrap_or_else(|_| PathBuf::from(&base_tl_out));

    let (_, base_branch_opt) = detect_git_repo_and_branch(&base_toplevel);
    let target_branch = base_branch_opt.ok_or_else(|| {
        "无法识别主仓库当前分支，请确认主仓库处于具名分支后再执行合入".to_string()
    })?;
    if target_branch.starts_with("detached@") {
        return Err(format!(
            "主仓库当前处于游离 HEAD（{target_branch}），请先在主仓库切回目标分支后再合入"
        ));
    }
    if target_branch == clean_branch {
        return Err("主仓库当前已检出同名隔离分支，无法重复合入自身".into());
    }

    let wt_path = PathBuf::from(worktree_path_raw.trim());
    if wt_path.exists() {
        let canon_wt = std::fs::canonicalize(&wt_path)
            .map_err(|e| format!("无法规范化独立 Worktree 路径：{e}"))?;
        let (wt_tl_code, wt_tl_out, _) =
            run_git_sync(&canon_wt, &["rev-parse", "--show-toplevel"])?;
        if wt_tl_code != 0 || wt_tl_out.is_empty() {
            return Err("独立 Worktree 目录不是有效的 Git 工作树".into());
        }
        let wt_toplevel = std::fs::canonicalize(Path::new(&wt_tl_out))
            .unwrap_or_else(|_| PathBuf::from(&wt_tl_out));
        if wt_toplevel == base_toplevel {
            return Err("安全拦截：Worktree 路径与主仓库顶层目录相同，拒绝回收".into());
        }
        let wt_dir_name = wt_toplevel
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        if !wt_dir_name.starts_with("wt-") {
            return Err("安全拦截：目录并非 SuDex 托管创建的 `wt-*` 工作树，拒绝自动回收".into());
        }

        let wt_overview = inspect_git_working_tree(&strip_verbatim_prefix(&wt_toplevel), None, None)?;
        if !wt_overview.files.is_empty() {
            let auto_msg = commit_message
                .map(str::trim)
                .filter(|s| !s.is_empty());
            match auto_msg {
                Some(msg) => {
                    let safe_paths: Vec<String> = wt_overview
                        .files
                        .iter()
                        .filter(|f| !is_sensitive_secret_path(&f.path))
                        .map(|f| f.path.clone())
                        .collect();
                    if safe_paths.is_empty() {
                        return Err("独立 Worktree 仅剩受保护敏感文件未清理，请先手动处理后再合入".into());
                    }
                    commit_git_changes(&strip_verbatim_prefix(&wt_toplevel), &safe_paths, msg)?;
                    let after_commit =
                        inspect_git_working_tree(&strip_verbatim_prefix(&wt_toplevel), None, None)?;
                    if !after_commit.files.is_empty() {
                        return Err(
                            "独立 Worktree 内仍有未纳入提交的文件（如敏感文件或受保护路径），请核查后再合入"
                                .into(),
                        );
                    }
                }
                None => {
                    return Err(format!(
                        "独立 Worktree 内仍有 {} 个未提交改动文件，请先在「Git 工作树」提交改动，或填写合并提交说明一键提交并合入",
                        wt_overview.files.len()
                    ));
                }
            }
        }
    }

    let (code, count, err) = run_git_sync(
        &base_toplevel,
        &["rev-list", "--count", &format!("HEAD..{clean_branch}")],
    )?;
    if code != 0 {
        return Err(format!("读取隔离分支提交数失败：{err}"));
    }
    let ahead_commits: u32 = count.trim().parse().map_err(|e| format!("无效的提交数：{e}"))?;

    if ahead_commits > 0 {
        let (base_st_code, base_st_out, _) = run_git_sync(
            &base_toplevel,
            &["status", "--porcelain=v1", "--untracked-files=no"],
        )?;
        if base_st_code != 0 || !base_st_out.trim().is_empty() {
            return Err(format!(
                "原主项目分支 `{target_branch}` 存在未提交的本地跟踪文件修改，为防止覆盖现场，请先处理主项目未提交改动后再合入"
            ));
        }

        let merge_msg = format!("Merge isolated branch {clean_branch} into {target_branch}");
        let (m_code, m_out, m_err) = run_git_sync(
            &base_toplevel,
            &["merge", "--no-ff", "-m", &merge_msg, clean_branch],
        )?;
        if m_code != 0 {
            let _ = run_git_sync(&base_toplevel, &["merge", "--abort"]);
            let err_detail = if !m_err.is_empty() {
                m_err
            } else if !m_out.is_empty() {
                m_out
            } else {
                format!("退出码 {m_code}")
            };
            return Err(format!(
                "合入主分支 `{target_branch}` 时检测到代码冲突，已自动执行 `git merge --abort` 恢复主仓库干净现场（独立 Worktree 完整保留）：{err_detail}"
            ));
        }
    }

    let removed_worktree = cleanup()?;
    if removed_worktree {
        let _ = run_git_sync(&base_toplevel, &["branch", "-d", clean_branch]);
    }

    let detail = if ahead_commits > 0 {
        format!(
            "已将隔离分支 `{clean_branch}` 的 {ahead_commits} 个提交安全合入主分支 `{target_branch}`{}，当前会话已切回主项目目录。",
            if removed_worktree {
                " 并回收受管 Worktree"
            } else {
                ""
            }
        )
    } else {
        format!(
            "隔离分支 `{clean_branch}` 无新增提交，已切回主项目分支 `{target_branch}`{}。",
            if removed_worktree {
                " 并清理受管 Worktree"
            } else {
                ""
            }
        )
    };

    Ok(WorktreeMergeOutcome {
        merged_branch: clean_branch.to_string(),
        target_branch,
        merged_commits: ahead_commits,
        removed_worktree,
        detail,
    })
}
