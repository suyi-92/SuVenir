use crate::diff::generate_unified_diff;
use crate::path_guard::{resolve_workspace_path, AccessMode};
use crate::{is_probably_binary, reject_lexical_symlinks_under_root, sha256_hex};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

pub const MAX_PATCH_OPERATIONS: usize = 32;
pub const EMPTY_FILE_SHA256: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, Clone)]
pub struct PatchChunk {
    pub context_anchor: Option<String>,
    pub old_lines: Vec<String>,
    pub new_lines: Vec<String>,
    pub is_eof: bool,
}

#[derive(Debug, Clone)]
pub enum ParsedPatchOp {
    Add {
        path: String,
        content: String,
    },
    Delete {
        path: String,
    },
    Update {
        path: String,
        move_to: Option<String>,
        chunks: Vec<PatchChunk>,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonEditPair {
    #[serde(alias = "old_text")]
    old_text: String,
    #[serde(alias = "new_text")]
    new_text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct JsonPatchOpInput {
    op: String,
    path: String,
    #[serde(default, alias = "move_to")]
    move_to: Option<String>,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    edits: Vec<JsonEditPair>,
}

#[derive(Debug, Clone)]
pub struct StagedPatchFileMutation {
    pub full_path: PathBuf,
    pub rel_posix: String,
    pub existed_before: bool,
    pub existed_after: bool,
    pub old_sha256: String,
    pub new_sha256: String,
    pub old_bytes: Vec<u8>,
    pub final_bytes: Vec<u8>,
}

#[derive(Debug, Clone)]
pub struct StagedMultiPatch {
    pub prepared_workspace_root: PathBuf,
    pub mutations: Vec<StagedPatchFileMutation>,
    pub summary_steps: Vec<String>,
    pub target_label: String,
    pub verb: String,
    pub combined_diff: String,
    pub total_added: usize,
    pub total_removed: usize,
    pub plan_digest: String,
}

fn strip_outer_markdown_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if !trimmed.starts_with("```") {
        return trimmed;
    }
    let Some(first_nl) = trimmed.find('\n') else {
        return trimmed;
    };
    let rest = &trimmed[first_nl + 1..];
    if let Some(end_fence) = rest.rfind("\n```") {
        let after = rest[end_fence + 4..].trim();
        if after.is_empty() {
            return rest[..end_fence].trim();
        }
    }
    trimmed
}

fn split_lines_preserving_empty(text: &str) -> Vec<String> {
    let norm = text.replace("\r\n", "\n");
    if norm.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<String> = norm.split('\n').map(str::to_string).collect();
    if norm.ends_with('\n') && !out.is_empty() {
        out.pop();
    }
    out
}

pub fn parse_v4a_patch(raw_patch: &str) -> Result<Vec<ParsedPatchOp>, String> {
    let unwrapped = strip_outer_markdown_fence(raw_patch);
    let norm = unwrapped.replace("\r\n", "\n");
    let lines: Vec<&str> = norm.lines().collect();
    if lines.is_empty() {
        return Err("apply_patch 补丁内容不能为空".into());
    }

    let mut idx = 0usize;
    while idx < lines.len() && lines[idx].trim().is_empty() {
        idx += 1;
    }
    if idx >= lines.len() {
        return Err("apply_patch 补丁内容不能为空".into());
    }

    let mut saw_begin = false;
    if lines[idx].trim() == "*** Begin Patch" {
        saw_begin = true;
        idx += 1;
    }

    let mut ops: Vec<ParsedPatchOp> = Vec::new();
    let mut saw_end = false;

    while idx < lines.len() {
        let line = lines[idx];
        let trimmed = line.trim();
        if trimmed.is_empty() {
            idx += 1;
            continue;
        }
        if trimmed == "*** End Patch" {
            saw_end = true;
            break;
        }

        if let Some(raw_path) = trimmed.strip_prefix("*** Add File:") {
            let path = raw_path.trim().to_string();
            if path.is_empty() {
                return Err("`*** Add File:` 缺少目标文件路径".into());
            }
            idx += 1;
            let mut added_lines: Vec<String> = Vec::new();
            while idx < lines.len() {
                let cur = lines[idx];
                if cur.starts_with("*** ") {
                    break;
                }
                if let Some(rest) = cur.strip_prefix('+') {
                    added_lines.push(rest.to_string());
                } else if cur.is_empty() {
                    added_lines.push(String::new());
                } else {
                    return Err(format!(
                        "`*** Add File: {path}` 块内第 {} 行必须以 `+` 开头，实际为：{cur}",
                        idx + 1
                    ));
                }
                idx += 1;
            }
            let mut content = added_lines.join("\n");
            if !content.is_empty() {
                content.push('\n');
            }
            ops.push(ParsedPatchOp::Add { path, content });
            continue;
        }

        if let Some(raw_path) = trimmed.strip_prefix("*** Delete File:") {
            let path = raw_path.trim().to_string();
            if path.is_empty() {
                return Err("`*** Delete File:` 缺少目标文件路径".into());
            }
            idx += 1;
            while idx < lines.len() && lines[idx].trim().is_empty() {
                idx += 1;
            }
            ops.push(ParsedPatchOp::Delete { path });
            continue;
        }

        if let Some(raw_path) = trimmed.strip_prefix("*** Update File:") {
            let path = raw_path.trim().to_string();
            if path.is_empty() {
                return Err("`*** Update File:` 缺少目标文件路径".into());
            }
            idx += 1;

            let mut move_to: Option<String> = None;
            if idx < lines.len() {
                if let Some(raw_dest) = lines[idx].trim().strip_prefix("*** Move to:") {
                    let dest = raw_dest.trim().to_string();
                    if dest.is_empty() {
                        return Err(format!("`*** Update File: {path}` 的 `*** Move to:` 目标路径不能为空"));
                    }
                    move_to = Some(dest);
                    idx += 1;
                }
            }

            let mut chunks: Vec<PatchChunk> = Vec::new();
            while idx < lines.len() {
                let cur = lines[idx];
                let cur_trim = cur.trim();
                if cur_trim.starts_with("*** ") && cur_trim != "*** End of File" {
                    break;
                }
                if cur_trim.is_empty() && chunks.is_empty() {
                    idx += 1;
                    continue;
                }

                let mut anchor: Option<String> = None;
                if let Some(after_at) = cur_trim.strip_prefix("@@") {
                    let clean_anchor = after_at.trim_end_matches('@').trim();
                    if !clean_anchor.is_empty() {
                        anchor = Some(clean_anchor.to_string());
                    }
                    idx += 1;
                }

                let mut old_lines: Vec<String> = Vec::new();
                let mut new_lines: Vec<String> = Vec::new();
                let mut is_eof = false;

                while idx < lines.len() {
                    let hline = lines[idx];
                    let htrim = hline.trim();
                    if htrim == "*** End of File" {
                        is_eof = true;
                        idx += 1;
                        break;
                    }
                    if htrim.starts_with("*** ") || htrim.starts_with("@@") {
                        break;
                    }
                    if let Some(rest) = hline.strip_prefix(' ') {
                        old_lines.push(rest.to_string());
                        new_lines.push(rest.to_string());
                    } else if let Some(rest) = hline.strip_prefix('-') {
                        old_lines.push(rest.to_string());
                    } else if let Some(rest) = hline.strip_prefix('+') {
                        new_lines.push(rest.to_string());
                    } else if hline.is_empty() {
                        // Tolerate bare empty context lines produced by models
                        old_lines.push(String::new());
                        new_lines.push(String::new());
                    } else {
                        return Err(format!(
                            "`*** Update File: {path}` 块内第 {} 行缺少有效补丁前缀（` ` / `+` / `-` / `@@`）：{hline}",
                            idx + 1
                        ));
                    }
                    idx += 1;
                }

                if !old_lines.is_empty() || !new_lines.is_empty() {
                    chunks.push(PatchChunk {
                        context_anchor: anchor,
                        old_lines,
                        new_lines,
                        is_eof,
                    });
                }
            }

            if chunks.is_empty() && move_to.is_none() {
                return Err(format!(
                    "`*** Update File: {path}` 未包含任何有效修改片段或移动指令"
                ));
            }
            ops.push(ParsedPatchOp::Update {
                path,
                move_to,
                chunks,
            });
            continue;
        }

        return Err(format!(
            "无法解析补丁第 {} 行指令 `{trimmed}`（支持 `*** Add File:`、`*** Update File:`、`*** Delete File:`）",
            idx + 1
        ));
    }

    if saw_begin && !saw_end {
        // Tolerate missing trailing `*** End Patch` only if at least one valid operation was parsed cleanly,
        // wait — requiring `*** End Patch` prevents truncated patches from ever passing!
        return Err("补丁以 `*** Begin Patch` 开头但缺少结尾标记 `*** End Patch`".into());
    }
    if ops.is_empty() {
        return Err("apply_patch 未解析出任何文件操作".into());
    }
    if ops.len() > MAX_PATCH_OPERATIONS {
        return Err(format!(
            "单次 apply_patch 最多支持 {MAX_PATCH_OPERATIONS} 个文件操作（当前 {} 个），请分批提交",
            ops.len()
        ));
    }
    Ok(ops)
}

pub fn parse_patch_arguments(args: &Value) -> Result<Vec<ParsedPatchOp>, String> {
    if let Some(patch_text) = args
        .get("patch")
        .or_else(|| args.get("input"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return parse_v4a_patch(patch_text);
    }

    if let Some(ops_val) = args.get("operations") {
        let raw_ops: Vec<JsonPatchOpInput> = serde_json::from_value(ops_val.clone())
            .map_err(|e| format!("解析 apply_patch.operations 参数失败：{e}"))?;
        if raw_ops.is_empty() {
            return Err("apply_patch 的 operations 数组不能为空".into());
        }
        if raw_ops.len() > MAX_PATCH_OPERATIONS {
            return Err(format!(
                "单次 apply_patch 最多支持 {MAX_PATCH_OPERATIONS} 个文件操作（当前 {} 个）",
                raw_ops.len()
            ));
        }
        let mut out = Vec::with_capacity(raw_ops.len());
        for (idx, item) in raw_ops.into_iter().enumerate() {
            let op_kind = item.op.trim().to_ascii_lowercase();
            match op_kind.as_str() {
                "add" | "create" => {
                    let content = item.content.unwrap_or_default();
                    out.push(ParsedPatchOp::Add {
                        path: item.path,
                        content,
                    });
                }
                "delete" | "remove" => {
                    out.push(ParsedPatchOp::Delete { path: item.path });
                }
                "update" | "edit" | "move" | "rename" => {
                    let mut chunks = Vec::with_capacity(item.edits.len());
                    for ed in item.edits {
                        if ed.old_text.is_empty() && ed.new_text.is_empty() {
                            continue;
                        }
                        chunks.push(PatchChunk {
                            context_anchor: None,
                            old_lines: split_lines_preserving_empty(&ed.old_text),
                            new_lines: split_lines_preserving_empty(&ed.new_text),
                            is_eof: false,
                        });
                    }
                    if chunks.is_empty() && item.move_to.as_deref().map_or(true, |s| s.trim().is_empty()) {
                        return Err(format!(
                            "operations[{}] (`{}`) 既没有 edits 也没有 move_to 目标",
                            idx, item.path
                        ));
                    }
                    out.push(ParsedPatchOp::Update {
                        path: item.path,
                        move_to: item.move_to.filter(|s| !s.trim().is_empty()),
                        chunks,
                    });
                }
                other => {
                    return Err(format!(
                        "operations[{}] 不支持的操作类型 `{other}`（支持 add / update / delete / move）",
                        idx
                    ));
                }
            }
        }
        return Ok(out);
    }

    Err("apply_patch 缺少必填参数 `patch`（V4A 补丁文本）或 `operations` 数组".into())
}

fn leading_ws(s: &str) -> &str {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    &s[..i]
}

fn normalize_unicode_punct(s: &str) -> String {
    s.trim()
        .chars()
        .map(|ch| match ch {
            '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' => '\'',
            '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' => '"',
            '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2013}' | '\u{2014}' | '\u{2212}' => '-',
            '\u{00A0}' | '\u{2002}' | '\u{2003}' | '\u{2009}' | '\u{3000}' => ' ',
            other => other,
        })
        .collect()
}

fn find_chunk_match(
    work_lines: &[String],
    chunk: &PatchChunk,
    cursor: usize,
    chunk_idx: usize,
    rel_posix: &str,
) -> Result<(usize, Vec<String>), String> {
    if chunk.old_lines.is_empty() {
        let insert_at = if chunk.is_eof {
            work_lines.len()
        } else if let Some(ref anchor) = chunk.context_anchor {
            let norm_anchor = anchor.trim();
            if let Some(pos) = work_lines
                .iter()
                .enumerate()
                .skip(cursor.min(work_lines.len()))
                .find(|(_, l)| l.trim() == norm_anchor || l.contains(norm_anchor))
                .map(|(i, _)| i + 1)
            {
                pos
            } else {
                work_lines.len()
            }
        } else {
            work_lines.len()
        };
        return Ok((insert_at, chunk.new_lines.clone()));
    }

    let win = chunk.old_lines.len();
    if win > work_lines.len() {
        return Err(format!(
            "`{rel_posix}` 的第 {} 处补丁块待匹配行数 ({win}) 超出文件当前总行数 ({})",
            chunk_idx + 1,
            work_lines.len()
        ));
    }

    let max_start = work_lines.len() - win;
    let preferred_start = if chunk.is_eof {
        max_start
    } else {
        cursor.min(max_start)
    };

    // Helper searching `[range_start..=max_start]` across 4 progressive tiers
    let search_in_range = |range_start: usize| -> Result<Option<(usize, bool)>, String> {
        // Tier 1: Exact line match
        let mut exact_hits = Vec::new();
        for s in range_start..=max_start {
            if (0..win).all(|k| work_lines[s + k] == chunk.old_lines[k]) {
                exact_hits.push(s);
            }
        }
        if exact_hits.len() == 1 {
            return Ok(Some((exact_hits[0], false)));
        }
        if exact_hits.len() > 1 {
            if chunk.is_eof && exact_hits.contains(&max_start) {
                return Ok(Some((max_start, false)));
            }
            if let Some(ref anchor) = chunk.context_anchor {
                let anc = anchor.trim();
                let filtered: Vec<usize> = exact_hits
                    .iter()
                    .copied()
                    .filter(|&s| {
                        let lookback = s.saturating_sub(25);
                        work_lines[lookback..=s].iter().any(|l| l.contains(anc))
                    })
                    .collect();
                if filtered.len() == 1 {
                    return Ok(Some((filtered[0], false)));
                }
            }
            let locs: Vec<String> = exact_hits.iter().take(5).map(|i| format!("L{}", i + 1)).collect();
            return Err(format!(
                "`{rel_posix}` 第 {} 处补丁块命中 {} 处相同上下文（{}），请增加前后上下文行消除歧义",
                chunk_idx + 1,
                exact_hits.len(),
                locs.join(", ")
            ));
        }

        // Tier 2: Trailing-whitespace tolerant match (`trim_end`)
        let mut rtrim_hits = Vec::new();
        for s in range_start..=max_start {
            if (0..win).all(|k| work_lines[s + k].trim_end() == chunk.old_lines[k].trim_end()) {
                rtrim_hits.push(s);
            }
        }
        if rtrim_hits.len() == 1 {
            return Ok(Some((rtrim_hits[0], false)));
        }
        if rtrim_hits.len() > 1 {
            let locs: Vec<String> = rtrim_hits.iter().take(5).map(|i| format!("L{}", i + 1)).collect();
            return Err(format!(
                "`{rel_posix}` 第 {} 处补丁块在忽略行尾空白后命中 {} 处（{}），请补充上下文行",
                chunk_idx + 1,
                rtrim_hits.len(),
                locs.join(", ")
            ));
        }

        // Tier 3: Leading/trailing whitespace tolerant match (`trim`) with relative indentation preservation
        if chunk.old_lines.iter().any(|l| !l.trim().is_empty()) {
            let mut trim_hits = Vec::new();
            for s in range_start..=max_start {
                if (0..win).all(|k| work_lines[s + k].trim() == chunk.old_lines[k].trim()) {
                    trim_hits.push(s);
                }
            }
            if trim_hits.len() == 1 {
                return Ok(Some((trim_hits[0], true)));
            }
            if trim_hits.len() > 1 {
                let locs: Vec<String> = trim_hits.iter().take(5).map(|i| format!("L{}", i + 1)).collect();
                return Err(format!(
                    "`{rel_posix}` 第 {} 处补丁块在忽略缩进后命中 {} 处相似片段（{}），请补充上下文行",
                    chunk_idx + 1,
                    trim_hits.len(),
                    locs.join(", ")
                ));
            }

            // Tier 4: Unicode punctuation & NBSP normalized match
            let norm_old: Vec<String> = chunk
                .old_lines
                .iter()
                .map(|l| normalize_unicode_punct(l))
                .collect();
            let mut uni_hits = Vec::new();
            for s in range_start..=max_start {
                if (0..win).all(|k| normalize_unicode_punct(&work_lines[s + k]) == norm_old[k]) {
                    uni_hits.push(s);
                }
            }
            if uni_hits.len() == 1 {
                return Ok(Some((uni_hits[0], true)));
            }
            if uni_hits.len() > 1 {
                let locs: Vec<String> = uni_hits.iter().take(5).map(|i| format!("L{}", i + 1)).collect();
                return Err(format!(
                    "`{rel_posix}` 第 {} 处补丁块在归一化标点后存在 {} 处相似片段（{}），请补充上下文行",
                    chunk_idx + 1,
                    uni_hits.len(),
                    locs.join(", ")
                ));
            }
        }

        Ok(None)
    };

    let matched = match search_in_range(preferred_start)? {
        Some(hit) => Some(hit),
        None if preferred_start > 0 => search_in_range(0)?,
        None => None,
    };

    let Some((start_idx, adjust_indent)) = matched else {
        return Err(format!(
            "`{rel_posix}` 的第 {} 处补丁块未找到匹配的原文上下文，请先调用 `file_read` 核对最新文件内容",
            chunk_idx + 1
        ));
    };

    let replacement = if adjust_indent {
        let anchor_k = chunk
            .old_lines
            .iter()
            .position(|l| !l.trim().is_empty())
            .unwrap_or(0);
        let old_lead = leading_ws(&chunk.old_lines[anchor_k]);
        let actual_lead = leading_ws(&work_lines[start_idx + anchor_k]);
        chunk
            .new_lines
            .iter()
            .map(|nl| {
                if nl.trim().is_empty() {
                    String::new()
                } else if old_lead == actual_lead {
                    nl.clone()
                } else if !old_lead.is_empty() && nl.starts_with(old_lead) {
                    format!("{actual_lead}{}", &nl[old_lead.len()..])
                } else if old_lead.is_empty() && !actual_lead.is_empty() {
                    format!("{actual_lead}{nl}")
                } else {
                    nl.clone()
                }
            })
            .collect()
    } else {
        chunk.new_lines.clone()
    };

    Ok((start_idx, replacement))
}

fn apply_chunks_to_text(
    clean_disk_text: &str,
    chunks: &[PatchChunk],
    rel_posix: &str,
) -> Result<String, String> {
    if chunks.is_empty() {
        return Ok(clean_disk_text.replace("\r\n", "\n"));
    }
    let norm = clean_disk_text.replace("\r\n", "\n");
    let had_trailing_nl = norm.is_empty() || norm.ends_with('\n');
    let mut work_lines = split_lines_preserving_empty(&norm);
    let mut cursor = 0usize;

    for (idx, chunk) in chunks.iter().enumerate() {
        let (match_start, replacement) =
            find_chunk_match(&work_lines, chunk, cursor, idx, rel_posix)?;
        let remove_len = chunk.old_lines.len();
        let rep_len = replacement.len();
        work_lines.splice(match_start..match_start + remove_len, replacement);
        cursor = match_start + rep_len;
    }

    let mut out = work_lines.join("\n");
    if had_trailing_nl && !out.is_empty() {
        out.push('\n');
    }
    Ok(out)
}

pub fn stage_multi_patch(root: &Path, args: &Value) -> Result<StagedMultiPatch, String> {
    let ops = parse_patch_arguments(args)?;
    let mut seen_paths = HashSet::<String>::new();
    let mut mutations = Vec::<StagedPatchFileMutation>::new();
    let mut summary_steps = Vec::<String>::new();
    let mut diff_blocks = Vec::<String>::new();
    let mut total_added = 0usize;
    let mut total_removed = 0usize;
    let mut file_labels = Vec::<String>::new();

    let mut claim_unique_path = |rel_posix: &str| -> Result<(), String> {
        let key = rel_posix.to_ascii_lowercase();
        if !seen_paths.insert(key) {
            return Err(format!(
                "同一 apply_patch 批次中路径 `{rel_posix}` 重复或与其他移动/修改目标冲突，请将同一文件的修改合并至单个块内"
            ));
        }
        Ok(())
    };

    for op in ops {
        match op {
            ParsedPatchOp::Add { path, content } => {
                reject_lexical_symlinks_under_root(root, &path)?;
                let resolved = resolve_workspace_path(root, Some(&path), false, AccessMode::Write)?;
                claim_unique_path(&resolved.rel_posix)?;
                if resolved.full_path.exists() {
                    return Err(format!(
                        "`*** Add File: {}` 目标文件已存在（如需修改现有文件请使用 `*** Update File:`）",
                        resolved.rel_posix
                    ));
                }

                let clean_new = content.strip_prefix('\u{FEFF}').unwrap_or(&content);
                let norm_new = clean_new.replace("\r\n", "\n");
                #[cfg(windows)]
                let final_text = norm_new.replace('\n', "\r\n");
                #[cfg(not(windows))]
                let final_text = norm_new.clone();

                let final_bytes = final_text.as_bytes().to_vec();
                let new_sha256 = sha256_hex(&final_bytes);
                let diff = generate_unified_diff(&resolved.rel_posix, "", &norm_new, 3);
                total_added += diff.added_lines;
                total_removed += diff.removed_lines;
                diff_blocks.push(diff.unified_diff);
                summary_steps.push(format!(
                    "新建文件 `{}`（+{} 行）",
                    resolved.rel_posix, diff.added_lines
                ));
                file_labels.push(resolved.rel_posix.clone());

                mutations.push(StagedPatchFileMutation {
                    full_path: resolved.full_path,
                    rel_posix: resolved.rel_posix,
                    existed_before: false,
                    existed_after: true,
                    old_sha256: EMPTY_FILE_SHA256.to_string(),
                    new_sha256,
                    old_bytes: Vec::new(),
                    final_bytes,
                });
            }
            ParsedPatchOp::Delete { path } => {
                reject_lexical_symlinks_under_root(root, &path)?;
                let resolved = resolve_workspace_path(root, Some(&path), false, AccessMode::Write)?;
                claim_unique_path(&resolved.rel_posix)?;
                if !resolved.full_path.exists() {
                    return Err(format!(
                        "`*** Delete File: {}` 目标文件不存在",
                        resolved.rel_posix
                    ));
                }
                if !resolved.full_path.is_file() {
                    return Err(format!(
                        "`*** Delete File: {}` 目标不是普通文件",
                        resolved.rel_posix
                    ));
                }
                let raw_bytes = std::fs::read(&resolved.full_path)
                    .map_err(|e| format!("读取待删除文件失败 ({})：{e}", resolved.rel_posix))?;
                if is_probably_binary(&raw_bytes) {
                    return Err(format!(
                        "安全拒绝：禁止通过文本补丁删除二进制文件 ({})",
                        resolved.rel_posix
                    ));
                }
                let old_text = std::str::from_utf8(&raw_bytes)
                    .map_err(|_| format!("待删除文件不是有效 UTF-8 文本 ({})", resolved.rel_posix))?;
                let clean_old = old_text.strip_prefix('\u{FEFF}').unwrap_or(old_text);
                let old_sha256 = sha256_hex(&raw_bytes);

                let diff = generate_unified_diff(&resolved.rel_posix, clean_old, "", 3);
                total_added += diff.added_lines;
                total_removed += diff.removed_lines;
                diff_blocks.push(diff.unified_diff);
                summary_steps.push(format!(
                    "删除文件 `{}`（-{} 行，原快照已入账本可完整恢复）",
                    resolved.rel_posix, diff.removed_lines
                ));
                file_labels.push(resolved.rel_posix.clone());

                mutations.push(StagedPatchFileMutation {
                    full_path: resolved.full_path,
                    rel_posix: resolved.rel_posix,
                    existed_before: true,
                    existed_after: false,
                    old_sha256,
                    new_sha256: EMPTY_FILE_SHA256.to_string(),
                    old_bytes: raw_bytes,
                    final_bytes: Vec::new(),
                });
            }
            ParsedPatchOp::Update {
                path,
                move_to,
                chunks,
            } => {
                reject_lexical_symlinks_under_root(root, &path)?;
                let src_res = resolve_workspace_path(root, Some(&path), false, AccessMode::Write)?;
                claim_unique_path(&src_res.rel_posix)?;
                if !src_res.full_path.exists() {
                    return Err(format!(
                        "`*** Update File: {}` 目标文件不存在",
                        src_res.rel_posix
                    ));
                }
                if !src_res.full_path.is_file() {
                    return Err(format!(
                        "`*** Update File: {}` 目标路径不是普通文件",
                        src_res.rel_posix
                    ));
                }
                let raw_bytes = std::fs::read(&src_res.full_path)
                    .map_err(|e| format!("读取目标文件失败 ({})：{e}", src_res.rel_posix))?;
                if is_probably_binary(&raw_bytes) {
                    return Err(format!(
                        "安全拒绝：目标文件为二进制文件 ({})",
                        src_res.rel_posix
                    ));
                }
                let disk_text = std::str::from_utf8(&raw_bytes)
                    .map_err(|_| format!("目标文件不是有效 UTF-8 文本 ({})", src_res.rel_posix))?;
                let old_sha256 = sha256_hex(&raw_bytes);
                let (has_bom, clean_disk) = match disk_text.strip_prefix('\u{FEFF}') {
                    Some(s) => (true, s),
                    None => (false, disk_text),
                };
                let uses_crlf = clean_disk.contains("\r\n");

                let patched_lf = apply_chunks_to_text(clean_disk, &chunks, &src_res.rel_posix)?;
                let restored_clean = if uses_crlf {
                    patched_lf.replace('\n', "\r\n")
                } else {
                    patched_lf.clone()
                };
                let final_with_bom = if has_bom {
                    format!("\u{FEFF}{restored_clean}")
                } else {
                    restored_clean.clone()
                };
                let final_bytes = final_with_bom.as_bytes().to_vec();
                let new_sha256 = sha256_hex(&final_bytes);

                let dst_opt = match move_to {
                    Some(raw_dst) => {
                        reject_lexical_symlinks_under_root(root, &raw_dst)?;
                        let dst =
                            resolve_workspace_path(root, Some(&raw_dst), false, AccessMode::Write)?;
                        if dst.rel_posix != src_res.rel_posix {
                            Some(dst)
                        } else {
                            None
                        }
                    }
                    None => None,
                };

                if let Some(dst_res) = dst_opt {
                    claim_unique_path(&dst_res.rel_posix)?;
                    if dst_res.full_path.exists() {
                        return Err(format!(
                            "`*** Move to: {}` 目标路径已存在，安全拒绝覆盖现有文件",
                            dst_res.rel_posix
                        ));
                    }
                    let diff_label = format!("{} -> {}", src_res.rel_posix, dst_res.rel_posix);
                    let diff = generate_unified_diff(&diff_label, clean_disk, &patched_lf, 3);
                    total_added += diff.added_lines;
                    total_removed += diff.removed_lines;
                    diff_blocks.push(format!(
                        "rename from {}\nrename to {}\n{}",
                        src_res.rel_posix, dst_res.rel_posix, diff.unified_diff
                    ));
                    summary_steps.push(format!(
                        "移动并更新 `{}` -> `{}`（+{} / -{} 行）",
                        src_res.rel_posix, dst_res.rel_posix, diff.added_lines, diff.removed_lines
                    ));
                    file_labels.push(format!("{} -> {}", src_res.rel_posix, dst_res.rel_posix));

                    // Represent move atomically as (delete old path + create new path) sharing the batch undo token!
                    mutations.push(StagedPatchFileMutation {
                        full_path: src_res.full_path,
                        rel_posix: src_res.rel_posix,
                        existed_before: true,
                        existed_after: false,
                        old_sha256,
                        new_sha256: EMPTY_FILE_SHA256.to_string(),
                        old_bytes: raw_bytes,
                        final_bytes: Vec::new(),
                    });
                    mutations.push(StagedPatchFileMutation {
                        full_path: dst_res.full_path,
                        rel_posix: dst_res.rel_posix,
                        existed_before: false,
                        existed_after: true,
                        old_sha256: EMPTY_FILE_SHA256.to_string(),
                        new_sha256,
                        old_bytes: Vec::new(),
                        final_bytes,
                    });
                } else {
                    let diff =
                        generate_unified_diff(&src_res.rel_posix, clean_disk, &patched_lf, 3);
                    total_added += diff.added_lines;
                    total_removed += diff.removed_lines;
                    diff_blocks.push(diff.unified_diff);
                    summary_steps.push(format!(
                        "修改文件 `{}`（+{} / -{} 行）",
                        src_res.rel_posix, diff.added_lines, diff.removed_lines
                    ));
                    file_labels.push(src_res.rel_posix.clone());

                    mutations.push(StagedPatchFileMutation {
                        full_path: src_res.full_path,
                        rel_posix: src_res.rel_posix,
                        existed_before: true,
                        existed_after: true,
                        old_sha256,
                        new_sha256,
                        old_bytes: raw_bytes,
                        final_bytes,
                    });
                }
            }
        }
    }

    let mut digest_input = String::new();
    for m in &mutations {
        digest_input.push_str(&format!(
            "{}:{}:{}:{}:{}\n",
            m.full_path.to_string_lossy(),
            m.existed_before,
            m.existed_after,
            m.old_sha256,
            m.new_sha256
        ));
    }
    let plan_digest = sha256_hex(digest_input.as_bytes());
    let combined_diff = diff_blocks.join("\n");

    let (verb, target_label) = if file_labels.len() == 1 {
        ("应用补丁".to_string(), file_labels[0].clone())
    } else {
        (
            "批量补丁".to_string(),
            format!(
                "{} 等 {} 项变更",
                file_labels[0],
                file_labels.len()
            ),
        )
    };

    Ok(StagedMultiPatch {
        prepared_workspace_root: root.to_path_buf(),
        mutations,
        summary_steps,
        target_label,
        verb,
        combined_diff,
        total_added,
        total_removed,
        plan_digest,
    })
}
