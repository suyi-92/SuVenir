use crate::tools::{PreparedAction, ToolCallRequest, ToolExecutionOutput, ToolSpec};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use sudex_protocol::OperationState;

/// Outputs smaller than or equal to 24 KiB stay 100% inline.
/// Larger outputs are persisted losslessly to `SpillStore` while the model receives
/// an inline Head + Tail preview plus the `spill_id` handle for `tool_output_read`.
pub const SPILL_THRESHOLD_BYTES: usize = 24 * 1024;
const SPILL_INLINE_HEAD_BYTES: usize = 11 * 1024;
const SPILL_INLINE_TAIL_BYTES: usize = 11 * 1024;
const MAX_MEMORY_SPILLS: usize = 64;
const MAX_DISK_SPILL_FILES: usize = 200;
const MAX_SPILL_READ_LINES: usize = 300;
const MAX_SPILL_QUERY_HITS: usize = 40;

static SPILL_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

enum SpillBackend {
    Disk(PathBuf),
    Memory(Mutex<(VecDeque<String>, HashMap<String, String>)>),
}

pub struct SpillStore {
    backend: SpillBackend,
}

impl SpillStore {
    pub fn disk(dir: PathBuf) -> Self {
        Self {
            backend: SpillBackend::Disk(dir),
        }
    }

    pub fn memory() -> Self {
        Self {
            backend: SpillBackend::Memory(Mutex::new((VecDeque::new(), HashMap::new()))),
        }
    }

    pub fn persist_if_oversized(
        &self,
        turn_id: &str,
        tool_call_id: &str,
        raw_output: &str,
    ) -> (String, Option<String>) {
        if raw_output.len() <= SPILL_THRESHOLD_BYTES {
            return (raw_output.to_string(), None);
        }

        let spill_id = make_safe_spill_id(turn_id, tool_call_id, raw_output);
        if self.write_full(&spill_id, raw_output).is_err() {
            // Graceful fallback to head + tail preview even if disk is read-only/full
            return (format_head_tail_without_spill(raw_output), None);
        }

        let preview = format_spilled_preview(&spill_id, raw_output);
        (preview, Some(spill_id))
    }

    pub fn write_full(&self, spill_id: &str, content: &str) -> Result<(), String> {
        if !is_valid_spill_id(spill_id) {
            return Err("无效的 spill_id 格式".into());
        }
        match &self.backend {
            SpillBackend::Disk(dir) => {
                std::fs::create_dir_all(dir)
                    .map_err(|e| format!("创建大输出落盘目录失败：{e}"))?;
                let final_path = dir.join(format!("{spill_id}.log"));
                if !final_path.exists() {
                    let seq = SPILL_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
                    let tmp_path = dir.join(format!(".{spill_id}.{}.{seq}.tmp", std::process::id()));
                    std::fs::write(&tmp_path, content.as_bytes())
                        .map_err(|e| format!("写入大输出落盘临时文件失败：{e}"))?;
                    if let Err(err) = std::fs::rename(&tmp_path, &final_path) {
                        let _ = std::fs::remove_file(&tmp_path);
                        if !final_path.exists() {
                            return Err(format!("提交大输出落盘文件失败：{err}"));
                        }
                    }
                    prune_disk_spills_best_effort(dir);
                }
                Ok(())
            }
            SpillBackend::Memory(lock) => {
                let mut guard = lock
                    .lock()
                    .map_err(|_| "内存大输出缓存锁异常".to_string())?;
                let (order, map) = &mut *guard;
                if !map.contains_key(spill_id) {
                    if order.len() >= MAX_MEMORY_SPILLS {
                        if let Some(oldest) = order.pop_front() {
                            map.remove(&oldest);
                        }
                    }
                    order.push_back(spill_id.to_string());
                }
                map.insert(spill_id.to_string(), content.to_string());
                Ok(())
            }
        }
    }

    pub fn load_full(&self, spill_id: &str) -> Result<String, String> {
        let clean = spill_id.trim();
        if !is_valid_spill_id(clean) {
            return Err(format!("安全拦截：非法的 spill_id `{clean}`"));
        }
        match &self.backend {
            SpillBackend::Disk(dir) => {
                let path = dir.join(format!("{clean}.log"));
                if !path.is_file() {
                    return Err(format!(
                        "未找到落盘日志 `{clean}`（可能已被清理或不属于当前数据目录）"
                    ));
                }
                let bytes =
                    std::fs::read(&path).map_err(|e| format!("读取落盘日志 `{clean}` 失败：{e}"))?;
                Ok(String::from_utf8_lossy(&bytes).into_owned())
            }
            SpillBackend::Memory(lock) => {
                let guard = lock
                    .lock()
                    .map_err(|_| "内存大输出缓存锁异常".to_string())?;
                guard
                    .1
                    .get(clean)
                    .cloned()
                    .ok_or_else(|| format!("未找到落盘日志 `{clean}`（可能已超出内存保留上限）"))
            }
        }
    }

    pub fn read_slice_or_query(
        &self,
        spill_id: &str,
        start_line: Option<usize>,
        end_line: Option<usize>,
        query: Option<&str>,
    ) -> Result<(String, String), String> {
        let full = self.load_full(spill_id)?;
        let lines: Vec<&str> = full.lines().collect();
        let total_lines = lines.len();
        let total_bytes = full.len();

        if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
            let needle_lower = q.to_lowercase();
            let mut hit_indices: Vec<usize> = Vec::new();
            for (idx, line) in lines.iter().enumerate() {
                if line.to_lowercase().contains(&needle_lower) {
                    hit_indices.push(idx);
                    if hit_indices.len() >= MAX_SPILL_QUERY_HITS {
                        break;
                    }
                }
            }

            if hit_indices.is_empty() {
                let msg = format!(
                    "[spill_id={spill_id} | 共 {total_lines} 行 / {total_bytes} 字节]\n未检索到包含 `{q}` 的日志行。"
                );
                return Ok((msg, format!("检索 `{q}` · 0 处命中")));
            }

            let mut rendered = Vec::new();
            rendered.push(format!(
                "[spill_id={spill_id} | 共 {total_lines} 行 / {total_bytes} 字节 | 检索 `{q}` 命中 {} 处（展示前 {} 处，含 ±2 行上下文）]",
                hit_indices.len(),
                hit_indices.len()
            ));
            let mut last_printed: Option<usize> = None;
            for &hit in &hit_indices {
                let win_start = hit.saturating_sub(2);
                let win_end = (hit + 2).min(total_lines.saturating_sub(1));
                if let Some(prev) = last_printed {
                    if win_start > prev + 1 {
                        rendered.push("  ...".to_string());
                    }
                }
                for idx in win_start..=win_end {
                    if last_printed.is_some_and(|prev| idx <= prev) {
                        continue;
                    }
                    let marker = if idx == hit { ">" } else { " " };
                    rendered.push(format!("{marker} L{}: {}", idx + 1, lines[idx]));
                    last_printed = Some(idx);
                }
            }
            let detail = format!("检索 `{q}` · 命中 {} 处", hit_indices.len());
            return Ok((rendered.join("\n"), detail));
        }

        if total_lines == 0 {
            return Ok((
                format!("[spill_id={spill_id} | 空输出]"),
                "共 0 行".to_string(),
            ));
        }

        let s_line = start_line.unwrap_or(1).max(1).min(total_lines);
        let requested_end = end_line.unwrap_or(s_line + 199).max(s_line);
        let clamped_end = requested_end
            .min(s_line + MAX_SPILL_READ_LINES - 1)
            .min(total_lines);

        let mut out = Vec::with_capacity(clamped_end - s_line + 3);
        out.push(format!(
            "[spill_id={spill_id} | 第 {s_line}..{clamped_end} 行 / 共 {total_lines} 行（{total_bytes} 字节）]"
        ));
        for idx in (s_line - 1)..clamped_end {
            out.push(format!("L{}: {}", idx + 1, lines[idx]));
        }
        if clamped_end < total_lines {
            out.push(format!(
                "...[后续尚有 {} 行，可继续传入 start_line={} 读取]",
                total_lines - clamped_end,
                clamped_end + 1
            ));
        }
        let detail = format!("读取第 {s_line}..{clamped_end} / {total_lines} 行");
        Ok((out.join("\n"), detail))
    }
}

pub fn tool_output_read_spec() -> ToolSpec {
    ToolSpec {
        name: "tool_output_read".into(),
        description: "按行区间或关键词读取此前因超长而完整落盘的工具原始输出（spill_id），用于查看中段编译报错、测试堆栈或完整日志（只读免审批）。".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "spill_id": {
                    "type": "string",
                    "description": "超长工具输出提示中给出的 spill_id 标识"
                },
                "start_line": {
                    "type": "integer",
                    "description": "起始行号（从 1 开始，未传 query 时生效，默认 1）"
                },
                "end_line": {
                    "type": "integer",
                    "description": "结束行号（含，单次最多返回 300 行）"
                },
                "query": {
                    "type": "string",
                    "description": "可选：大小写不敏感关键词过滤（返回命中行及前后 2 行上下文）"
                }
            },
            "required": ["spill_id"]
        }),
    }
}

pub fn prepare_builtin_tool_output_read(
    spills: &SpillStore,
    call: &ToolCallRequest,
) -> Result<PreparedAction, String> {
    let spill_id = call
        .arguments
        .get("spill_id")
        .or_else(|| call.arguments.get("spillId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "tool_output_read 缺少必填参数 spill_id".to_string())?;
    if !is_valid_spill_id(spill_id) {
        return Err(format!("非法的 spill_id 格式：{spill_id}"));
    }
    // Verify existence up front so missing spill_ids fail cleanly at prepare time
    let _ = spills.load_full(spill_id)?;
    let query = call
        .arguments
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let label = match query {
        Some(q) => format!("{spill_id} · `{q}`"),
        None => spill_id.to_string(),
    };
    Ok(PreparedAction {
        verb: "读取落盘日志".into(),
        target_label: label,
        detail: None,
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    })
}

pub fn execute_builtin_tool_output_read(
    spills: &SpillStore,
    call: &ToolCallRequest,
) -> Result<ToolExecutionOutput, String> {
    let spill_id = call
        .arguments
        .get("spill_id")
        .or_else(|| call.arguments.get("spillId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "tool_output_read 缺少必填参数 spill_id".to_string())?;
    let start_line = call
        .arguments
        .get("start_line")
        .or_else(|| call.arguments.get("startLine"))
        .and_then(Value::as_u64)
        .map(|n| n.max(1) as usize);
    let end_line = call
        .arguments
        .get("end_line")
        .or_else(|| call.arguments.get("endLine"))
        .and_then(Value::as_u64)
        .map(|n| n.max(1) as usize);
    let query = call.arguments.get("query").and_then(Value::as_str);

    let (text, detail) = spills.read_slice_or_query(spill_id, start_line, end_line, query)?;
    Ok(ToolExecutionOutput {
        operation_id: None,
        state: OperationState::Succeeded,
        output_text: text,
        detail: Some(detail),
        diff_preview: None,
        exit_code: Some(0),
        artifact_ref: Some(spill_id.to_string()),
    })
}

fn is_valid_spill_id(id: &str) -> bool {
    (id.starts_with("spill-") || id.starts_with("txtatt-"))
        && id.len() >= 10
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn sanitize_id_part(raw: &str, max_len: usize) -> String {
    let s: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(max_len)
        .collect();
    if s.is_empty() {
        "x".to_string()
    } else {
        s
    }
}

fn make_safe_spill_id(turn_id: &str, tool_call_id: &str, content: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(turn_id.as_bytes());
    hasher.update(b":");
    hasher.update(tool_call_id.as_bytes());
    hasher.update(b":");
    hasher.update(content.as_bytes());
    let hex = format!("{:x}", hasher.finalize());
    let short_hash = &hex[..10];
    format!(
        "spill-{}-{}-{short_hash}",
        sanitize_id_part(turn_id, 32),
        sanitize_id_part(tool_call_id, 32)
    )
}

fn utf8_head_slice(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    if let Some(nl) = s[..end].rfind('\n') {
        if nl > max_bytes / 2 {
            return &s[..nl];
        }
    }
    &s[..end]
}

fn utf8_tail_slice(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut start = s.len().saturating_sub(max_bytes);
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    if let Some(nl_rel) = s[start..].find('\n') {
        let candidate = start + nl_rel + 1;
        if candidate < s.len() && s.len() - candidate > max_bytes / 2 {
            return &s[candidate..];
        }
    }
    &s[start..]
}

fn format_spilled_preview(spill_id: &str, raw: &str) -> String {
    let head = utf8_head_slice(raw, SPILL_INLINE_HEAD_BYTES);
    let tail = utf8_tail_slice(raw, SPILL_INLINE_TAIL_BYTES);
    let total_bytes = raw.len();
    let total_lines = raw.lines().count();
    let omitted_bytes = total_bytes.saturating_sub(head.len() + tail.len());
    format!(
        "{head}\n\n...[输出共 {total_bytes} 字节（{total_lines} 行），中段已折叠 {omitted_bytes} 字节以保护上下文窗口；完整无损原件已落盘保存为 spill_id=`{spill_id}`，如需查看中段诊断或搜索错误关键字，请调用 `tool_output_read`（传入 spill_id 与 start_line/end_line 或 query）]...\n\n{tail}"
    )
}

fn format_head_tail_without_spill(raw: &str) -> String {
    let head = utf8_head_slice(raw, SPILL_INLINE_HEAD_BYTES);
    let tail = utf8_tail_slice(raw, SPILL_INLINE_TAIL_BYTES);
    let total_bytes = raw.len();
    let omitted_bytes = total_bytes.saturating_sub(head.len() + tail.len());
    format!(
        "{head}\n\n...[输出共 {total_bytes} 字节，中段已省略 {omitted_bytes} 字节，以下保留末尾输出]...\n\n{tail}"
    )
}

fn prune_disk_spills_best_effort(dir: &PathBuf) {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(std::time::SystemTime, PathBuf)> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.extension().and_then(|x| x.to_str()) != Some("log") {
                return None;
            }
            let mtime = e
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::UNIX_EPOCH);
            Some((mtime, p))
        })
        .collect();
    if entries.len() <= MAX_DISK_SPILL_FILES {
        return;
    }
    entries.sort_by_key(|(mtime, _)| *mtime);
    let to_remove = entries.len() - MAX_DISK_SPILL_FILES;
    for (_, p) in entries.into_iter().take(to_remove) {
        let _ = std::fs::remove_file(p);
    }
}
