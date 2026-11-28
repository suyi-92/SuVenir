use crate::path_guard::strip_verbatim_prefix;
use crate::process::CREATE_NO_WINDOW_FLAG;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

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
