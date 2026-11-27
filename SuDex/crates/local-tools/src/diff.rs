#[derive(Debug, Clone)]
pub struct DiffSummary {
    pub unified_diff: String,
    pub added_lines: usize,
    pub removed_lines: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DiffOp {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
}

pub fn generate_unified_diff(
    rel_path: &str,
    old_text: &str,
    new_text: &str,
    context_lines: usize,
) -> DiffSummary {
    let old_norm = old_text.replace("\r\n", "\n");
    let new_norm = new_text.replace("\r\n", "\n");

    let old_lines: Vec<&str> = if old_norm.is_empty() {
        Vec::new()
    } else {
        old_norm.split('\n').collect()
    };
    let new_lines: Vec<&str> = if new_norm.is_empty() {
        Vec::new()
    } else {
        new_norm.split('\n').collect()
    };

    // Trim trailing empty element when file ends with newline so line counts match editors
    let old_slice = if old_norm.ends_with('\n') && !old_lines.is_empty() {
        &old_lines[..old_lines.len() - 1]
    } else {
        &old_lines[..]
    };
    let new_slice = if new_norm.ends_with('\n') && !new_lines.is_empty() {
        &new_lines[..new_lines.len() - 1]
    } else {
        &new_lines[..]
    };

    // Fast common prefix & suffix trimming before LCS
    let mut prefix_len = 0;
    while prefix_len < old_slice.len()
        && prefix_len < new_slice.len()
        && old_slice[prefix_len] == new_slice[prefix_len]
    {
        prefix_len += 1;
    }

    let mut suffix_len = 0;
    while suffix_len < (old_slice.len() - prefix_len)
        && suffix_len < (new_slice.len() - prefix_len)
        && old_slice[old_slice.len() - 1 - suffix_len]
            == new_slice[new_slice.len() - 1 - suffix_len]
    {
        suffix_len += 1;
    }

    let old_mid = &old_slice[prefix_len..old_slice.len() - suffix_len];
    let new_mid = &new_slice[prefix_len..new_slice.len() - suffix_len];

    let mut ops = Vec::with_capacity(old_slice.len() + new_slice.len());
    for i in 0..prefix_len {
        ops.push(DiffOp::Equal(i, i));
    }

    let mid_ops = compute_mid_ops(old_mid, new_mid, prefix_len);
    ops.extend(mid_ops);

    for s in 0..suffix_len {
        let oi = old_slice.len() - suffix_len + s;
        let ni = new_slice.len() - suffix_len + s;
        ops.push(DiffOp::Equal(oi, ni));
    }

    let added_lines = ops
        .iter()
        .filter(|op| matches!(op, DiffOp::Insert(_)))
        .count();
    let removed_lines = ops
        .iter()
        .filter(|op| matches!(op, DiffOp::Delete(_)))
        .count();

    let old_has_eof_nl = old_norm.ends_with('\n');
    let new_has_eof_nl = new_norm.ends_with('\n');

    if added_lines == 0 && removed_lines == 0 {
        if old_has_eof_nl != new_has_eof_nl && (!old_slice.is_empty() || !new_slice.is_empty()) {
            let last_idx = old_slice.len().saturating_sub(1);
            let last_line = old_slice.get(last_idx).copied().unwrap_or("");
            let line_no = last_idx + 1;
            let unified_diff = if !old_has_eof_nl && new_has_eof_nl {
                format!(
                    "--- a/{rel_path}\n+++ b/{rel_path}\n@@ -{line_no},1 +{line_no},1 @@\n-{last_line}\n\\ No newline at end of file\n+{last_line}\n"
                )
            } else {
                format!(
                    "--- a/{rel_path}\n+++ b/{rel_path}\n@@ -{line_no},1 +{line_no},1 @@\n-{last_line}\n+{last_line}\n\\ No newline at end of file\n"
                )
            };
            return DiffSummary {
                unified_diff,
                added_lines: 1,
                removed_lines: 1,
            };
        }
        return DiffSummary {
            unified_diff: format!("--- a/{rel_path}\n+++ b/{rel_path}\n@@ 无行内容变更 @@\n"),
            added_lines: 0,
            removed_lines: 0,
        };
    }

    // Group non-Equal ops into hunks with `context_lines` surrounding Equal ops
    let mut change_ranges: Vec<(usize, usize)> = Vec::new();
    for (idx, op) in ops.iter().enumerate() {
        if !matches!(op, DiffOp::Equal(_, _)) {
            let start = idx.saturating_sub(context_lines);
            let end = (idx + context_lines + 1).min(ops.len());
            if let Some(last) = change_ranges.last_mut() {
                if start <= last.1 {
                    last.1 = last.1.max(end);
                    continue;
                }
            }
            change_ranges.push((start, end));
        }
    }

    let mut out = String::new();
    out.push_str(&format!("--- a/{rel_path}\n+++ b/{rel_path}\n"));

    for (start, end) in change_ranges {
        let hunk_ops = &ops[start..end];
        let mut old_count = 0usize;
        let mut new_count = 0usize;
        let mut first_old: Option<usize> = None;
        let mut first_new: Option<usize> = None;

        for op in hunk_ops {
            match *op {
                DiffOp::Equal(oi, ni) => {
                    if first_old.is_none() {
                        first_old = Some(oi + 1);
                    }
                    if first_new.is_none() {
                        first_new = Some(ni + 1);
                    }
                    old_count += 1;
                    new_count += 1;
                }
                DiffOp::Delete(oi) => {
                    if first_old.is_none() {
                        first_old = Some(oi + 1);
                    }
                    old_count += 1;
                }
                DiffOp::Insert(ni) => {
                    if first_new.is_none() {
                        first_new = Some(ni + 1);
                    }
                    new_count += 1;
                }
            }
        }

        let old_start = if old_count == 0 {
            0
        } else {
            first_old.unwrap_or(1)
        };
        let new_start = if new_count == 0 {
            0
        } else {
            first_new.unwrap_or(1)
        };

        out.push_str(&format!(
            "@@ -{old_start},{old_count} +{new_start},{new_count} @@\n"
        ));
        for op in hunk_ops {
            match *op {
                DiffOp::Equal(oi, ni) => {
                    out.push(' ');
                    out.push_str(old_slice[oi]);
                    out.push('\n');
                    if (oi + 1 == old_slice.len() && !old_has_eof_nl)
                        || (ni + 1 == new_slice.len() && !new_has_eof_nl)
                    {
                        out.push_str("\\ No newline at end of file\n");
                    }
                }
                DiffOp::Delete(oi) => {
                    out.push('-');
                    out.push_str(old_slice[oi]);
                    out.push('\n');
                    if oi + 1 == old_slice.len() && !old_has_eof_nl {
                        out.push_str("\\ No newline at end of file\n");
                    }
                }
                DiffOp::Insert(ni) => {
                    out.push('+');
                    out.push_str(new_slice[ni]);
                    out.push('\n');
                    if ni + 1 == new_slice.len() && !new_has_eof_nl {
                        out.push_str("\\ No newline at end of file\n");
                    }
                }
            }
        }
    }

    DiffSummary {
        unified_diff: out,
        added_lines,
        removed_lines,
    }
}

fn compute_mid_ops(old_mid: &[&str], new_mid: &[&str], offset: usize) -> Vec<DiffOp> {
    let m = old_mid.len();
    let n = new_mid.len();

    // Bounded DP matrix; if a massive file diff exceeds 1600x1600 lines, fall back to direct block replacement
    if m.saturating_mul(n) > 2_560_000 {
        let mut fallback = Vec::with_capacity(m + n);
        for i in 0..m {
            fallback.push(DiffOp::Delete(offset + i));
        }
        for j in 0..n {
            fallback.push(DiffOp::Insert(offset + j));
        }
        return fallback;
    }

    let cols = n + 1;
    let mut dp = vec![0u32; (m + 1) * cols];
    for i in (0..m).rev() {
        for j in (0..n).rev() {
            dp[i * cols + j] = if old_mid[i] == new_mid[j] {
                dp[(i + 1) * cols + (j + 1)] + 1
            } else {
                dp[(i + 1) * cols + j].max(dp[i * cols + (j + 1)])
            };
        }
    }

    let mut ops = Vec::with_capacity(m + n);
    let mut i = 0;
    let mut j = 0;
    while i < m && j < n {
        if old_mid[i] == new_mid[j] {
            ops.push(DiffOp::Equal(offset + i, offset + j));
            i += 1;
            j += 1;
        } else if dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)] {
            ops.push(DiffOp::Delete(offset + i));
            i += 1;
        } else {
            ops.push(DiffOp::Insert(offset + j));
            j += 1;
        }
    }
    while i < m {
        ops.push(DiffOp::Delete(offset + i));
        i += 1;
    }
    while j < n {
        ops.push(DiffOp::Insert(offset + j));
        j += 1;
    }
    ops
}
