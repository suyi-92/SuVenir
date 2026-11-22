use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use flate2::read::{DeflateDecoder, ZlibDecoder};
use quick_xml::events::Event;
use quick_xml::Reader;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use uuid::Uuid;

const SCHEMA_VERSION: i32 = 1;
const MAX_KNOWLEDGE_DOCS: usize = 200;
const MAX_RAW_FILE_BYTES: usize = 16 * 1024 * 1024;
const MAX_BASE64_PAYLOAD_CHARS: usize = ((MAX_RAW_FILE_BYTES + 2) / 3) * 4 + 64;
const MAX_ZIP_ENTRIES: usize = 512;
const MAX_INFLATED_TOTAL_BYTES: usize = 12 * 1024 * 1024;
const MAX_EXTRACTED_CHARS: usize = 240_000;
const CHUNK_TARGET_CHARS: usize = 720;
const CHUNK_OVERLAP_CHARS: usize = 100;
const MAX_CHUNKS_PER_DOC: usize = 500;
const ATTACHMENT_EXCERPT_CHARS: usize = 8_000;
const DEFAULT_DOC_READ_CHARS: usize = 12_000;
const MAX_DB_BUDGET_BYTES: u64 = 64 * 1024 * 1024;

const OPEN_ERROR: &str = "无法打开本地知识库存储。";
const SCHEMA_ERROR: &str = "本地知识库数据库版本不兼容。";

fn lock_sync<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn strip_controls(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .chars()
        .filter(|&ch| ch == '\n' || ch == '\t' || !ch.is_control())
        .collect()
}

fn clean_single_line(raw: &str, max_chars: usize) -> String {
    let compact = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let chars: Vec<char> = compact.chars().collect();
    if chars.len() <= max_chars {
        compact
    } else {
        chars[..max_chars].iter().collect::<String>().trim_end().to_owned()
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocumentSummary {
    pub id: String,
    pub title: String,
    pub file_name: String,
    pub file_type: String,
    pub enabled: bool,
    pub char_count: usize,
    pub chunk_count: usize,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeDocumentDetail {
    pub summary: KnowledgeDocumentSummary,
    pub content: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeStatus {
    pub auto_rag: bool,
    pub document_count: usize,
    pub enabled_count: usize,
    pub chunk_count: usize,
    pub database_bytes: u64,
    pub budget_bytes: u64,
    pub documents: Vec<KnowledgeDocumentSummary>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeImportResult {
    pub document: KnowledgeDocumentSummary,
    pub status: KnowledgeStatus,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeHit {
    pub chunk_id: i64,
    pub doc_id: String,
    pub doc_title: String,
    pub file_name: String,
    pub file_type: String,
    pub chunk_index: usize,
    pub section_title: String,
    pub snippet: String,
    pub score: f64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedAttachment {
    pub label: String,
    pub file_type: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_note: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KnowledgeImportInput {
    pub file_name: String,
    #[serde(default)]
    pub bytes_base64: Option<String>,
    #[serde(default)]
    pub bytes: Option<Vec<u8>>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KnowledgeNoteInput {
    #[serde(default)]
    pub id: Option<String>,
    pub title: String,
    pub content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct KnowledgeSearchInput {
    pub query: String,
    #[serde(default)]
    pub top_k: Option<usize>,
    #[serde(default)]
    pub doc_id: Option<String>,
}

#[derive(Clone, Debug)]
struct DocumentSection {
    title: String,
    text: String,
}

#[derive(Clone, Debug)]
struct DocumentChunk {
    section_title: String,
    content: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PreparedKnowledgeChunk {
    section_title: String,
    content: String,
    segmented_section: String,
    segmented_body: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PreparedKnowledgeDocument {
    title: String,
    file_name: String,
    file_type: String,
    char_count: usize,
    segmented_doc_title: String,
    chunks: Vec<PreparedKnowledgeChunk>,
}

fn decode_document_payload(
    bytes_base64: Option<&str>,
    legacy_bytes: Option<Vec<u8>>,
) -> Result<Vec<u8>, String> {
    if let Some(raw_b64) = bytes_base64 {
        let trimmed = raw_b64.trim();
        if trimmed.is_empty() {
            return Err("所选文件内容为空。".into());
        }
        if trimmed.len() > MAX_BASE64_PAYLOAD_CHARS {
            return Err("文件超过 16 MB 上限，请拆分后再导入。".into());
        }
        let decoded = BASE64_STANDARD
            .decode(trimmed)
            .map_err(|_| "文档 Base64 编码数据无效。".to_string())?;
        if decoded.is_empty() {
            return Err("所选文件内容为空。".into());
        }
        if decoded.len() > MAX_RAW_FILE_BYTES {
            return Err("文件超过 16 MB 上限，请拆分后再导入。".into());
        }
        return Ok(decoded);
    }
    match legacy_bytes {
        Some(bytes) => {
            if bytes.is_empty() {
                return Err("所选文件内容为空。".into());
            }
            if bytes.len() > MAX_RAW_FILE_BYTES {
                return Err("文件超过 16 MB 上限，请拆分后再导入。".into());
            }
            Ok(bytes)
        }
        None => Err("所选文件内容为空。".into()),
    }
}

// ---------- XML & OOXL (DOCX / XLSX) Parser ----------

fn unescape_xml(text: &str) -> String {
    if !text.contains('&') {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let decoded = match entity {
                "lt" => Some('<'),
                "gt" => Some('>'),
                "amp" => Some('&'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
            } else {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
            rest = &after[semi + 1..];
        } else {
            out.push_str(&rest[amp..]);
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn read_u16_le(buf: &[u8], offset: usize) -> Option<u16> {
    let slice = buf.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], offset: usize) -> Option<u32> {
    let slice = buf.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn read_zip_selected_entries(
    bytes: &[u8],
    predicate: impl Fn(&str) -> bool,
) -> Result<HashMap<String, Vec<u8>>, String> {
    if bytes.len() < 22 || bytes.len() > MAX_RAW_FILE_BYTES {
        return Err("Office 压缩文档大小无效或超过 16 MB 上限。".into());
    }
    let min_eocd = bytes.len().saturating_sub(65_557);
    let mut eocd_offset = None;
    for pos in (min_eocd..=bytes.len() - 22).rev() {
        if &bytes[pos..pos + 4] == b"PK\x05\x06" {
            let comment_len = read_u16_le(bytes, pos + 20).unwrap_or(0) as usize;
            if pos + 22 + comment_len <= bytes.len() {
                eocd_offset = Some(pos);
                break;
            }
        }
    }
    let eocd = eocd_offset.ok_or("无法解析 Office 文档压缩目录（非有效的 ZIP/OOXML 文件）。")?;
    let total_entries = read_u16_le(bytes, eocd + 10).ok_or("损坏的 ZIP 目录头。")? as usize;
    if total_entries > MAX_ZIP_ENTRIES {
        return Err("Office 文档内部条目过多，已拒绝解析。".into());
    }
    let cd_offset = read_u32_le(bytes, eocd + 16).ok_or("损坏的 ZIP 中央目录偏移。")? as usize;
    if cd_offset >= bytes.len() {
        return Err("ZIP 中央目录越界。".into());
    }

    let mut cursor = cd_offset;
    let mut total_inflated = 0usize;
    let mut out = HashMap::new();

    for _ in 0..total_entries {
        if cursor + 46 > bytes.len() || &bytes[cursor..cursor + 4] != b"PK\x01\x02" {
            return Err("损坏的 ZIP 中央目录记录。".into());
        }
        let flags = read_u16_le(bytes, cursor + 8).unwrap_or(0);
        if flags & 0x0001 != 0 {
            return Err("不支持受密码加密的 Office 文档。".into());
        }
        let method = read_u16_le(bytes, cursor + 10).unwrap_or(0);
        let comp_size = read_u32_le(bytes, cursor + 20).unwrap_or(0) as usize;
        let name_len = read_u16_le(bytes, cursor + 28).unwrap_or(0) as usize;
        let extra_len = read_u16_le(bytes, cursor + 30).unwrap_or(0) as usize;
        let comment_len = read_u16_le(bytes, cursor + 32).unwrap_or(0) as usize;
        let local_offset = read_u32_le(bytes, cursor + 42).unwrap_or(0) as usize;

        let name_end = cursor
            .checked_add(46)
            .and_then(|v| v.checked_add(name_len))
            .ok_or("ZIP 文件名长度异常。")?;
        let next_cursor = name_end
            .checked_add(extra_len)
            .and_then(|v| v.checked_add(comment_len))
            .ok_or("ZIP 扩展字段长度异常。")?;
        if next_cursor > bytes.len() {
            return Err("ZIP 中央目录记录越界。".into());
        }
        let entry_name = String::from_utf8_lossy(&bytes[cursor + 46..name_end]).replace('\\', "/");
        cursor = next_cursor;

        if !predicate(&entry_name) {
            continue;
        }
        if local_offset + 30 > bytes.len() || &bytes[local_offset..local_offset + 4] != b"PK\x03\x04" {
            return Err("损坏的 ZIP 本地文件头。".into());
        }
        let l_name_len = read_u16_le(bytes, local_offset + 26).unwrap_or(0) as usize;
        let l_extra_len = read_u16_le(bytes, local_offset + 28).unwrap_or(0) as usize;
        let data_start = local_offset
            .checked_add(30)
            .and_then(|v| v.checked_add(l_name_len))
            .and_then(|v| v.checked_add(l_extra_len))
            .ok_or("ZIP 数据偏移越界。")?;
        let data_end = data_start.checked_add(comp_size).ok_or("ZIP 压缩块越界。")?;
        if data_end > bytes.len() {
            return Err("ZIP 压缩数据不完整。".into());
        }
        let slice = &bytes[data_start..data_end];
        let remaining_budget = MAX_INFLATED_TOTAL_BYTES.saturating_sub(total_inflated);
        if remaining_budget == 0 {
            return Err("Office 文档解压后体积超过安全预算。".into());
        }

        let inflated = match method {
            0 => {
                if slice.len() > remaining_budget {
                    return Err("Office 文档解压后体积超过安全预算。".into());
                }
                slice.to_vec()
            }
            8 => {
                let mut decoder = DeflateDecoder::new(slice).take((remaining_budget + 1) as u64);
                let mut buf = Vec::new();
                decoder
                    .read_to_end(&mut buf)
                    .map_err(|_| "解压 Office XML 数据流失败。".to_string())?;
                if buf.len() > remaining_budget {
                    return Err("Office 文档解压后体积超过安全预算。".into());
                }
                buf
            }
            _ => return Err(format!("不支持的 ZIP 压缩算法（method={method}）。")),
        };
        total_inflated += inflated.len();
        out.insert(entry_name, inflated);
    }

    Ok(out)
}

fn parse_docx_sections(bytes: &[u8]) -> Result<Vec<DocumentSection>, String> {
    let entries = read_zip_selected_entries(bytes, |name| name == "word/document.xml")?;
    let xml_bytes = entries
        .get("word/document.xml")
        .ok_or("DOCX 文件缺少 word/document.xml 正文内容。")?;
    let xml_str = std::str::from_utf8(xml_bytes).map_err(|_| "DOCX 正文编码无效。".to_string())?;

    let mut reader = Reader::from_str(xml_str);
    reader.config_mut().trim_text(false);

    let mut sections: Vec<DocumentSection> = Vec::new();
    let mut current_heading = String::from("正文");
    let mut current_lines: Vec<String> = Vec::new();

    let mut in_text = false;
    let mut in_paragraph = false;
    let mut para_is_heading = false;
    let mut para_buf = String::new();
    let mut in_table_row = false;
    let mut in_table_cell = false;
    let mut row_cells: Vec<String> = Vec::new();
    let mut cell_buf = String::new();

    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => {
                let local = e.local_name();
                match local.as_ref() {
                    "p" => {
                        in_paragraph = true;
                        para_is_heading = false;
                        para_buf.clear();
                    }
                    "pStyle" if in_paragraph => {
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref() == "val" {
                                let val = unescape_xml(attr.value.as_ref()).to_ascii_lowercase();
                                if val.starts_with("heading") || val.contains("标题") {
                                    para_is_heading = true;
                                }
                            }
                        }
                    }
                    "tr" => {
                        in_table_row = true;
                        row_cells.clear();
                    }
                    "tc" if in_table_row => {
                        in_table_cell = true;
                        cell_buf.clear();
                    }
                    "t" => in_text = true,
                    "tab" => {
                        if in_table_cell {
                            cell_buf.push('\t');
                        } else if in_paragraph {
                            para_buf.push('\t');
                        }
                    }
                    "br" | "cr" => {
                        if in_table_cell {
                            cell_buf.push(' ');
                        } else if in_paragraph {
                            para_buf.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Empty(e)) => {
                let local = e.local_name();
                match local.as_ref() {
                    "pStyle" if in_paragraph => {
                        for attr in e.attributes().flatten() {
                            if attr.key.local_name().as_ref() == "val" {
                                let val = unescape_xml(attr.value.as_ref()).to_ascii_lowercase();
                                if val.starts_with("heading") || val.contains("标题") {
                                    para_is_heading = true;
                                }
                            }
                        }
                    }
                    "tab" => {
                        if in_table_cell {
                            cell_buf.push('\t');
                        } else if in_paragraph {
                            para_buf.push('\t');
                        }
                    }
                    "br" | "cr" => {
                        if in_table_cell {
                            cell_buf.push(' ');
                        } else if in_paragraph {
                            para_buf.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::Text(t)) if in_text => {
                let piece = unescape_xml(t.as_ref());
                if in_table_cell {
                    cell_buf.push_str(&piece);
                } else if in_paragraph {
                    para_buf.push_str(&piece);
                }
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "t" => in_text = false,
                "p" => {
                    in_paragraph = false;
                    if in_table_cell {
                        if !cell_buf.ends_with(' ') && !cell_buf.is_empty() {
                            cell_buf.push(' ');
                        }
                    } else {
                        let clean = strip_controls(&para_buf);
                        let trimmed = clean.trim();
                        if !trimmed.is_empty() {
                            if para_is_heading && trimmed.chars().count() <= 120 {
                                if !current_lines.is_empty() {
                                    sections.push(DocumentSection {
                                        title: current_heading.clone(),
                                        text: current_lines.join("\n"),
                                    });
                                    current_lines.clear();
                                }
                                current_heading = clean_single_line(trimmed, 100);
                            } else {
                                current_lines.push(trimmed.to_owned());
                            }
                        }
                    }
                    para_buf.clear();
                }
                "tc" if in_table_row => {
                    in_table_cell = false;
                    row_cells.push(clean_single_line(&cell_buf, 500));
                    cell_buf.clear();
                }
                "tr" => {
                    in_table_row = false;
                    if row_cells.iter().any(|c| !c.is_empty()) {
                        current_lines.push(format!("| {} |", row_cells.join(" | ")));
                    }
                    row_cells.clear();
                }
                _ => {}
            },
            Ok(Event::Eof) => break,
            Err(_) => return Err("解析 DOCX XML 结构失败。".into()),
            _ => {}
        }
    }

    if !current_lines.is_empty() {
        sections.push(DocumentSection {
            title: current_heading,
            text: current_lines.join("\n"),
        });
    }
    if sections.is_empty() {
        return Err("DOCX 文档中没有可提取的文本内容。".into());
    }
    Ok(sections)
}

fn col_letters_to_index(cell_ref: &str) -> usize {
    let mut idx = 0usize;
    for b in cell_ref.bytes() {
        if b.is_ascii_alphabetic() {
            idx = idx
                .saturating_mul(26)
                .saturating_add((b.to_ascii_uppercase() - b'A' + 1) as usize);
        } else {
            break;
        }
    }
    idx.saturating_sub(1)
}

fn parse_xlsx_shared_strings(xml_bytes: &[u8]) -> Vec<String> {
    let Ok(xml_str) = std::str::from_utf8(xml_bytes) else {
        return Vec::new();
    };
    let mut reader = Reader::from_str(xml_str);
    reader.config_mut().trim_text(false);
    let mut strings = Vec::new();
    let mut in_si = false;
    let mut in_t = false;
    let mut buf = String::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) => match e.local_name().as_ref() {
                "si" => {
                    in_si = true;
                    buf.clear();
                }
                "t" if in_si => in_t = true,
                _ => {}
            },
            Ok(Event::Text(t)) if in_si && in_t => {
                buf.push_str(&unescape_xml(t.as_ref()));
            }
            Ok(Event::End(e)) => match e.local_name().as_ref() {
                "t" => in_t = false,
                "si" => {
                    in_si = false;
                    strings.push(strip_controls(&buf));
                    buf.clear();
                }
                _ => {}
            },
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    strings
}

fn parse_xlsx_sheet_list(
    entries: &HashMap<String, Vec<u8>>,
) -> Vec<(String, String)> {
    let mut rel_targets = HashMap::new();
    if let Some(rels_bytes) = entries.get("xl/_rels/workbook.xml.rels") {
        if let Ok(rels_str) = std::str::from_utf8(rels_bytes) {
            let mut reader = Reader::from_str(rels_str);
            loop {
                match reader.read_event() {
                    Ok(Event::Start(e) | Event::Empty(e))
                        if e.local_name().as_ref() == "Relationship" =>
                    {
                        let mut id = String::new();
                        let mut target = String::new();
                        for attr in e.attributes().flatten() {
                            match attr.key.local_name().as_ref() {
                                "Id" => id = unescape_xml(attr.value.as_ref()),
                                "Target" => target = unescape_xml(attr.value.as_ref()),
                                _ => {}
                            }
                        }
                        if !id.is_empty() && !target.is_empty() {
                            let normalized = if let Some(stripped) = target.strip_prefix('/') {
                                stripped.to_owned()
                            } else if target.starts_with("xl/") {
                                target
                            } else {
                                format!("xl/{}", target.trim_start_matches("./"))
                            };
                            rel_targets.insert(id, normalized);
                        }
                    }
                    Ok(Event::Eof) | Err(_) => break,
                    _ => {}
                }
            }
        }
    }

    let mut sheets = Vec::new();
    if let Some(wb_bytes) = entries.get("xl/workbook.xml") {
        if let Ok(wb_str) = std::str::from_utf8(wb_bytes) {
            let mut reader = Reader::from_str(wb_str);
            let mut order = 1usize;
            loop {
                match reader.read_event() {
                    Ok(Event::Start(e) | Event::Empty(e))
                        if e.local_name().as_ref() == "sheet" =>
                    {
                        let mut name = String::new();
                        let mut rel_id = String::new();
                        for attr in e.attributes().flatten() {
                            match attr.key.local_name().as_ref() {
                                "name" => name = unescape_xml(attr.value.as_ref()),
                                "id" => rel_id = unescape_xml(attr.value.as_ref()),
                                _ => {}
                            }
                        }
                        let path = rel_targets
                            .get(&rel_id)
                            .cloned()
                            .unwrap_or_else(|| format!("xl/worksheets/sheet{order}.xml"));
                        let title = if name.trim().is_empty() {
                            format!("Sheet{order}")
                        } else {
                            clean_single_line(&name, 80)
                        };
                        sheets.push((title, path));
                        order += 1;
                    }
                    Ok(Event::Eof) | Err(_) => break,
                    _ => {}
                }
            }
        }
    }

    if sheets.is_empty() {
        let mut fallback: Vec<String> = entries
            .keys()
            .filter(|k| k.starts_with("xl/worksheets/sheet") && k.ends_with(".xml"))
            .cloned()
            .collect();
        fallback.sort();
        for (idx, path) in fallback.into_iter().enumerate() {
            sheets.push((format!("Sheet{}", idx + 1), path));
        }
    }
    sheets
}

fn parse_xlsx_sections(bytes: &[u8]) -> Result<Vec<DocumentSection>, String> {
    let entries = read_zip_selected_entries(bytes, |name| {
        name == "xl/sharedStrings.xml"
            || name == "xl/workbook.xml"
            || name == "xl/_rels/workbook.xml.rels"
            || (name.starts_with("xl/worksheets/") && name.ends_with(".xml"))
    })?;

    let shared = entries
        .get("xl/sharedStrings.xml")
        .map(|b| parse_xlsx_shared_strings(b))
        .unwrap_or_default();
    let sheets = parse_xlsx_sheet_list(&entries);
    let mut sections = Vec::new();

    for (sheet_name, sheet_path) in sheets {
        let Some(xml_bytes) = entries.get(&sheet_path) else {
            continue;
        };
        let Ok(xml_str) = std::str::from_utf8(xml_bytes) else {
            continue;
        };
        let mut reader = Reader::from_str(xml_str);
        reader.config_mut().trim_text(false);

        let mut rows_out: Vec<String> = Vec::new();
        let mut in_row = false;
        let mut row_cells: BTreeMap<usize, String> = BTreeMap::new();
        let mut next_col = 0usize;
        let mut cell_col = 0usize;
        let mut cell_type = String::new();
        let mut in_v = false;
        let mut in_inline_t = false;
        let mut val_buf = String::new();

        loop {
            match reader.read_event() {
                Ok(Event::Start(e)) => match e.local_name().as_ref() {
                    "row" => {
                        in_row = true;
                        row_cells.clear();
                        next_col = 0;
                    }
                    "c" if in_row => {
                        cell_type.clear();
                        cell_col = next_col;
                        val_buf.clear();
                        for attr in e.attributes().flatten() {
                            match attr.key.local_name().as_ref() {
                                "r" => {
                                    let r = unescape_xml(attr.value.as_ref());
                                    cell_col = col_letters_to_index(&r);
                                }
                                "t" => cell_type = unescape_xml(attr.value.as_ref()),
                                _ => {}
                            }
                        }
                        next_col = cell_col + 1;
                    }
                    "v" if in_row => {
                        in_v = true;
                        val_buf.clear();
                    }
                    "t" if in_row && cell_type == "inlineStr" => {
                        in_inline_t = true;
                    }
                    _ => {}
                },
                Ok(Event::Text(t)) if in_v || in_inline_t => {
                    val_buf.push_str(&unescape_xml(t.as_ref()));
                }
                Ok(Event::End(e)) => match e.local_name().as_ref() {
                    "v" => in_v = false,
                    "t" => in_inline_t = false,
                    "c" if in_row => {
                        let resolved = match cell_type.as_str() {
                            "s" => val_buf
                                .trim()
                                .parse::<usize>()
                                .ok()
                                .and_then(|idx| shared.get(idx).cloned())
                                .unwrap_or_default(),
                            "b" => {
                                if val_buf.trim() == "1" {
                                    "TRUE".into()
                                } else {
                                    "FALSE".into()
                                }
                            }
                            _ => val_buf.clone(),
                        };
                        let cleaned = clean_single_line(&resolved, 400);
                        if !cleaned.is_empty() && cell_col < 128 {
                            row_cells.insert(cell_col, cleaned);
                        }
                        val_buf.clear();
                    }
                    "row" => {
                        in_row = false;
                        if let Some(&max_col) = row_cells.keys().next_back() {
                            let max_col = max_col.min(63);
                            let cols: Vec<String> = (0..=max_col)
                                .map(|c| row_cells.remove(&c).unwrap_or_default())
                                .collect();
                            if cols.iter().any(|c| !c.is_empty()) {
                                rows_out.push(format!("| {} |", cols.join(" | ")));
                            }
                        }
                    }
                    _ => {}
                },
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }

        if !rows_out.is_empty() {
            sections.push(DocumentSection {
                title: format!("工作表：{sheet_name}"),
                text: rows_out.join("\n"),
            });
        }
    }

    if sections.is_empty() {
        return Err("XLSX 表格中没有可提取的非空单元格数据。".into());
    }
    Ok(sections)
}

// ---------- Native Bounded PDF Text Extractor ----------

fn decode_hex_bytes(hex_str: &str) -> Vec<u8> {
    let nibbles: Vec<u8> = hex_str
        .bytes()
        .filter_map(|b| match b {
            b'0'..=b'9' => Some(b - b'0'),
            b'a'..=b'f' => Some(b - b'a' + 10),
            b'A'..=b'F' => Some(b - b'A' + 10),
            _ => None,
        })
        .collect();
    let mut out = Vec::with_capacity(nibbles.len().div_ceil(2));
    let mut i = 0;
    while i < nibbles.len() {
        let hi = nibbles[i];
        let lo = nibbles.get(i + 1).copied().unwrap_or(0);
        out.push((hi << 4) | lo);
        i += 2;
    }
    out
}

fn decode_utf16be_bytes(bytes: &[u8]) -> String {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut i = 0;
    while i + 1 < bytes.len() {
        units.push(u16::from_be_bytes([bytes[i], bytes[i + 1]]));
        i += 2;
    }
    String::from_utf16_lossy(&units)
}

fn parse_tounicode_cmap(data: &[u8]) -> HashMap<Vec<u8>, String> {
    let text = String::from_utf8_lossy(data);
    let mut map = HashMap::new();

    // Parse beginbfchar ... endbfchar
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("beginbfchar") {
        let after = &rest[start + "beginbfchar".len()..];
        let Some(end) = after.find("endbfchar") else {
            break;
        };
        let block = &after[..end];
        let mut tokens = Vec::new();
        let mut scan = block;
        while let Some(lt) = scan.find('<') {
            let sub = &scan[lt + 1..];
            let Some(gt) = sub.find('>') else {
                break;
            };
            tokens.push(&sub[..gt]);
            scan = &sub[gt + 1..];
        }
        for pair in tokens.chunks_exact(2) {
            let src = decode_hex_bytes(pair[0]);
            let dst_bytes = decode_hex_bytes(pair[1]);
            let dst_str = if dst_bytes.len() >= 2 && dst_bytes.len() % 2 == 0 {
                decode_utf16be_bytes(&dst_bytes)
            } else {
                String::from_utf8_lossy(&dst_bytes).into_owned()
            };
            if !src.is_empty() && !dst_str.is_empty() {
                map.insert(src, dst_str);
            }
        }
        rest = &after[end + "endbfchar".len()..];
    }

    // Parse beginbfrange ... endbfrange
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("beginbfrange") {
        let after = &rest[start + "beginbfrange".len()..];
        let Some(end) = after.find("endbfrange") else {
            break;
        };
        let block = &after[..end];
        let mut pos = 0usize;
        let bytes_blk = block.as_bytes();
        let next_hex = |from: usize| -> Option<(Vec<u8>, usize)> {
            let rel_lt = block[from..].find('<')?;
            let lt = from + rel_lt;
            let rel_gt = block[lt + 1..].find('>')?;
            let gt = lt + 1 + rel_gt;
            Some((decode_hex_bytes(&block[lt + 1..gt]), gt + 1))
        };
        while let Some((lo, p1)) = next_hex(pos) {
            let Some((hi, mut p2)) = next_hex(p1) else {
                break;
            };
            while p2 < bytes_blk.len() && bytes_blk[p2].is_ascii_whitespace() {
                p2 += 1;
            }
            if p2 < bytes_blk.len() && bytes_blk[p2] == b'[' {
                let Some(rel_close) = block[p2 + 1..].find(']') else {
                    break;
                };
                let arr_end = p2 + 1 + rel_close;
                let mut cur = p2 + 1;
                let lo_val = match lo.len() {
                    1 => lo[0] as u32,
                    2 => u16::from_be_bytes([lo[0], lo[1]]) as u32,
                    _ => {
                        pos = arr_end + 1;
                        continue;
                    }
                };
                let hi_val = match hi.len() {
                    1 => hi[0] as u32,
                    2 => u16::from_be_bytes([hi[0], hi[1]]) as u32,
                    _ => lo_val,
                };
                for code in lo_val..=hi_val.min(lo_val + 512) {
                    let Some((dst_bytes, next_cur)) = next_hex(cur) else {
                        break;
                    };
                    if next_cur > arr_end {
                        break;
                    }
                    cur = next_cur;
                    let key = if lo.len() == 1 {
                        vec![code as u8]
                    } else {
                        (code as u16).to_be_bytes().to_vec()
                    };
                    let dst = if dst_bytes.len() >= 2 && dst_bytes.len() % 2 == 0 {
                        decode_utf16be_bytes(&dst_bytes)
                    } else {
                        String::from_utf8_lossy(&dst_bytes).into_owned()
                    };
                    map.insert(key, dst);
                }
                pos = arr_end + 1;
            } else if let Some((dst_start, p3)) = next_hex(p2) {
                let lo_val = match lo.len() {
                    1 => lo[0] as u32,
                    2 => u16::from_be_bytes([lo[0], lo[1]]) as u32,
                    _ => {
                        pos = p3;
                        continue;
                    }
                };
                let hi_val = match hi.len() {
                    1 => hi[0] as u32,
                    2 => u16::from_be_bytes([hi[0], hi[1]]) as u32,
                    _ => lo_val,
                };
                let base_cp = match dst_start.len() {
                    1 => dst_start[0] as u32,
                    2 => u16::from_be_bytes([dst_start[0], dst_start[1]]) as u32,
                    _ => {
                        pos = p3;
                        continue;
                    }
                };
                for offset in 0..=(hi_val.saturating_sub(lo_val)).min(1024) {
                    let code = lo_val + offset;
                    let key = if lo.len() == 1 {
                        vec![code as u8]
                    } else {
                        (code as u16).to_be_bytes().to_vec()
                    };
                    if let Some(ch) = char::from_u32(base_cp + offset) {
                        map.insert(key, ch.to_string());
                    }
                }
                pos = p3;
            } else {
                break;
            }
        }
        rest = &after[end + "endbfrange".len()..];
    }

    map
}

fn decode_pdf_bytes_with_cmap(raw: &[u8], cmap: Option<&HashMap<Vec<u8>, String>>) -> String {
    if raw.len() >= 2 && raw[0] == 0xfe && raw[1] == 0xff {
        return decode_utf16be_bytes(&raw[2..]);
    }
    if let Some(map) = cmap.filter(|m| !m.is_empty()) {
        let prefers_two_byte = map.keys().any(|k| k.len() == 2);
        let mut out = String::new();
        let mut any_mapped = false;
        let mut i = 0usize;
        while i < raw.len() {
            if prefers_two_byte && i + 1 < raw.len() {
                let key2 = &raw[i..i + 2];
                if let Some(mapped) = map.get(key2) {
                    out.push_str(mapped);
                    any_mapped = true;
                    i += 2;
                    continue;
                }
            }
            let key1 = &raw[i..i + 1];
            if let Some(mapped) = map.get(key1) {
                out.push_str(mapped);
                any_mapped = true;
                i += 1;
                continue;
            }
            if raw[i].is_ascii_graphic() || raw[i] == b' ' {
                out.push(raw[i] as char);
                i += 1;
            } else if prefers_two_byte && i + 1 < raw.len() {
                i += 2;
            } else {
                i += 1;
            }
        }
        if any_mapped {
            return out;
        }
    }
    if let Ok(utf8) = std::str::from_utf8(raw) {
        return utf8.to_owned();
    }
    raw.iter()
        .filter_map(|&b| {
            if b >= 0x20 || b == b'\n' || b == b'\t' {
                Some(b as char)
            } else {
                None
            }
        })
        .collect()
}

fn parse_pdf_literal_string(data: &[u8], start: usize) -> (Vec<u8>, usize) {
    let mut out = Vec::new();
    let mut depth = 1i32;
    let mut i = start + 1;
    while i < data.len() && depth > 0 {
        match data[i] {
            b'\\' => {
                i += 1;
                if i >= data.len() {
                    break;
                }
                match data[i] {
                    b'n' => out.push(b'\n'),
                    b'r' => out.push(b'\r'),
                    b't' => out.push(b'\t'),
                    b'b' => out.push(0x08),
                    b'f' => out.push(0x0c),
                    b'(' => out.push(b'('),
                    b')' => out.push(b')'),
                    b'\\' => out.push(b'\\'),
                    b'\r' => {
                        if i + 1 < data.len() && data[i + 1] == b'\n' {
                            i += 1;
                        }
                    }
                    b'\n' => {}
                    b'0'..=b'7' => {
                        let mut oct = (data[i] - b'0') as u32;
                        for _ in 0..2 {
                            if i + 1 < data.len() && (b'0'..=b'7').contains(&data[i + 1]) {
                                i += 1;
                                oct = oct * 8 + (data[i] - b'0') as u32;
                            } else {
                                break;
                            }
                        }
                        out.push((oct & 0xff) as u8);
                    }
                    other => out.push(other),
                }
            }
            b'(' => {
                depth += 1;
                out.push(b'(');
            }
            b')' => {
                depth -= 1;
                if depth > 0 {
                    out.push(b')');
                }
            }
            ch => out.push(ch),
        }
        i += 1;
    }
    (out, i)
}

fn extract_text_from_pdf_content(
    content: &[u8],
    font_cmaps: &HashMap<String, HashMap<Vec<u8>, String>>,
    fallback_cmap: Option<&HashMap<Vec<u8>, String>>,
) -> String {
    #[derive(Clone)]
    enum PdfTok {
        Bytes(Vec<u8>),
        Name(String),
        Num(f64),
        Array(Vec<PdfTok>),
        Op(String),
    }

    fn lex_tokens(data: &[u8], mut i: usize, stop_on_bracket: bool) -> (Vec<PdfTok>, usize) {
        let mut toks = Vec::new();
        while i < data.len() {
            let b = data[i];
            if b.is_ascii_whitespace() || b == 0 {
                i += 1;
                continue;
            }
            if b == b'%' {
                while i < data.len() && data[i] != b'\n' && data[i] != b'\r' {
                    i += 1;
                }
                continue;
            }
            if stop_on_bracket && b == b']' {
                return (toks, i + 1);
            }
            if b == b'(' {
                let (lit, next) = parse_pdf_literal_string(data, i);
                toks.push(PdfTok::Bytes(lit));
                i = next;
                continue;
            }
            if b == b'<' {
                if i + 1 < data.len() && data[i + 1] == b'<' {
                    i += 2;
                    continue;
                }
                let mut end = i + 1;
                while end < data.len() && data[end] != b'>' {
                    end += 1;
                }
                let hex_str = String::from_utf8_lossy(&data[i + 1..end]);
                toks.push(PdfTok::Bytes(decode_hex_bytes(&hex_str)));
                i = (end + 1).min(data.len());
                continue;
            }
            if b == b'>' && i + 1 < data.len() && data[i + 1] == b'>' {
                i += 2;
                continue;
            }
            if b == b'[' {
                let (arr, next) = lex_tokens(data, i + 1, true);
                toks.push(PdfTok::Array(arr));
                i = next;
                continue;
            }
            if b == b'/' {
                let mut end = i + 1;
                while end < data.len()
                    && !data[end].is_ascii_whitespace()
                    && !matches!(data[end], b'/' | b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'%')
                {
                    end += 1;
                }
                toks.push(PdfTok::Name(
                    String::from_utf8_lossy(&data[i + 1..end]).into_owned(),
                ));
                i = end;
                continue;
            }
            let mut end = i;
            while end < data.len()
                && !data[end].is_ascii_whitespace()
                && !matches!(data[end], b'/' | b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'%')
            {
                end += 1;
            }
            let word = String::from_utf8_lossy(&data[i..end]).into_owned();
            if let Ok(num) = word.parse::<f64>() {
                toks.push(PdfTok::Num(num));
            } else {
                toks.push(PdfTok::Op(word));
            }
            i = end;
        }
        (toks, i)
    }

    let (tokens, _) = lex_tokens(content, 0, false);
    let mut out = String::new();
    let mut active_font = String::new();
    let mut args: Vec<PdfTok> = Vec::new();
    let mut in_bt = false;

    for tok in tokens {
        match tok {
            PdfTok::Op(op) => {
                match op.as_str() {
                    "BT" => {
                        in_bt = true;
                        if !out.is_empty() && !out.ends_with('\n') {
                            out.push('\n');
                        }
                    }
                    "ET" => {
                        in_bt = false;
                    }
                    "Tf" => {
                        if let Some(PdfTok::Name(font_name)) = args.iter().rev().nth(1) {
                            active_font = font_name.clone();
                        } else if let Some(PdfTok::Name(font_name)) = args.first() {
                            active_font = font_name.clone();
                        }
                    }
                    "T*" if in_bt => {
                        if !out.ends_with('\n') {
                            out.push('\n');
                        }
                    }
                    "Td" | "TD" if in_bt && args.len() >= 2 => {
                        if let Some(PdfTok::Num(dy)) = args.last() {
                            if dy.abs() > 1.5 && !out.is_empty() && !out.ends_with('\n') {
                                out.push('\n');
                            }
                        }
                    }
                    "Tj" | "'" | "\"" if in_bt => {
                        if op == "'" || op == "\"" {
                            if !out.is_empty() && !out.ends_with('\n') {
                                out.push('\n');
                            }
                        }
                        if let Some(PdfTok::Bytes(raw)) = args.last() {
                            let cmap = font_cmaps.get(&active_font).or(fallback_cmap);
                            out.push_str(&decode_pdf_bytes_with_cmap(raw, cmap));
                        }
                    }
                    "TJ" if in_bt => {
                        if let Some(PdfTok::Array(items)) = args.last() {
                            let cmap = font_cmaps.get(&active_font).or(fallback_cmap);
                            for item in items {
                                match item {
                                    PdfTok::Bytes(raw) => {
                                        out.push_str(&decode_pdf_bytes_with_cmap(raw, cmap));
                                    }
                                    PdfTok::Num(kern) if *kern < -180.0 => {
                                        if !out.ends_with(' ') && !out.ends_with('\n') {
                                            out.push(' ');
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                    _ => {}
                }
                args.clear();
            }
            other => {
                if args.len() >= 16 {
                    args.remove(0);
                }
                args.push(other);
            }
        }
    }
    strip_controls(&out)
}

fn inflate_pdf_stream(dict: &str, raw_stream: &[u8], budget: usize) -> Option<Vec<u8>> {
    if dict.contains("/DCTDecode") || dict.contains("/JPXDecode") || dict.contains("/CCITTFaxDecode")
    {
        return None;
    }
    if dict.contains("/FlateDecode") {
        let mut buf = Vec::new();
        if ZlibDecoder::new(raw_stream)
            .take((budget + 1) as u64)
            .read_to_end(&mut buf)
            .is_ok()
            && buf.len() <= budget
        {
            return Some(buf);
        }
        buf.clear();
        if DeflateDecoder::new(raw_stream)
            .take((budget + 1) as u64)
            .read_to_end(&mut buf)
            .is_ok()
            && buf.len() <= budget
        {
            return Some(buf);
        }
        return None;
    }
    if raw_stream.len() <= budget {
        Some(raw_stream.to_vec())
    } else {
        None
    }
}

fn parse_obj_refs(fragment: &str) -> Vec<u32> {
    let tokens: Vec<&str> = fragment
        .split(|c: char| c.is_ascii_whitespace() || matches!(c, '[' | ']' | '<' | '>' | '/'))
        .filter(|s| !s.is_empty())
        .collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 2 < tokens.len() {
        if tokens[i + 2] == "R" {
            if let (Ok(obj_id), Ok(_gen)) = (tokens[i].parse::<u32>(), tokens[i + 1].parse::<u32>())
            {
                out.push(obj_id);
                i += 3;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn parse_pdf_sections(bytes: &[u8]) -> Result<Vec<DocumentSection>, String> {
    if bytes.len() < 8 || bytes.len() > MAX_RAW_FILE_BYTES {
        return Err("PDF 文件大小无效或超过 16 MB 上限。".into());
    }
    if !bytes.windows(5).take(1024).any(|w| w == b"%PDF-") {
        return Err("无效的 PDF 文件头。".into());
    }
    if bytes.windows(8).any(|w| w == b"/Encrypt") {
        return Err("不支持受密码加密保护的 PDF 文档。".into());
    }

    let lossy = String::from_utf8_lossy(bytes);
    let mut objects: BTreeMap<u32, (String, Option<Vec<u8>>)> = BTreeMap::new();
    let mut total_inflated = 0usize;

    let mut search_pos = 0usize;
    while let Some(rel_obj) = lossy[search_pos..].find(" obj") {
        let obj_kw = search_pos + rel_obj;
        // Walk backwards to find `<num> <gen>`
        let prefix_start = obj_kw.saturating_sub(32);
        let prefix = &lossy[prefix_start..obj_kw];
        let parts: Vec<&str> = prefix.split_ascii_whitespace().collect();
        let parsed_id = if parts.len() >= 2 {
            parts[parts.len() - 2]
                .parse::<u32>()
                .ok()
                .zip(parts[parts.len() - 1].parse::<u32>().ok())
                .map(|(id, _)| id)
        } else {
            None
        };
        let body_start = obj_kw + 4;
        let Some(id) = parsed_id else {
            search_pos = body_start;
            continue;
        };
        let Some(rel_endobj) = lossy[body_start..].find("endobj") else {
            break;
        };
        let obj_end = body_start + rel_endobj;
        let obj_slice = &bytes[body_start..obj_end];
        let obj_str = String::from_utf8_lossy(obj_slice);

        let (dict_part, decoded_stream) = if let Some(stream_kw) = obj_str.find("stream") {
            let dict = obj_str[..stream_kw].to_owned();
            let mut s_start = body_start + stream_kw + 6;
            if s_start < obj_end && bytes[s_start] == b'\r' {
                s_start += 1;
            }
            if s_start < obj_end && bytes[s_start] == b'\n' {
                s_start += 1;
            }
            let s_end = obj_slice
                .windows(9)
                .rposition(|w| w == b"endstream")
                .map(|p| body_start + p)
                .unwrap_or(obj_end);
            let mut trimmed_end = s_end;
            if trimmed_end > s_start && bytes[trimmed_end - 1] == b'\n' {
                trimmed_end -= 1;
            }
            if trimmed_end > s_start && bytes[trimmed_end - 1] == b'\r' {
                trimmed_end -= 1;
            }
            let budget = MAX_INFLATED_TOTAL_BYTES.saturating_sub(total_inflated);
            let inflated = if s_start <= trimmed_end && budget > 0 {
                inflate_pdf_stream(&dict, &bytes[s_start..trimmed_end], budget.min(4 * 1024 * 1024))
            } else {
                None
            };
            if let Some(ref data) = inflated {
                total_inflated += data.len();
            }
            (dict, inflated)
        } else {
            (obj_str.into_owned(), None)
        };

        objects.insert(id, (dict_part, decoded_stream));
        search_pos = obj_end + 6;
    }

    // Collect ToUnicode CMaps
    let mut cmap_by_obj: HashMap<u32, HashMap<Vec<u8>, String>> = HashMap::new();
    let mut merged_cmap: HashMap<Vec<u8>, String> = HashMap::new();
    for (&obj_id, (_, stream)) in &objects {
        if let Some(data) = stream {
            if data.windows(11).any(|w| w == b"beginbfchar" || w == b"beginbfrang") {
                let cmap = parse_tounicode_cmap(data);
                if !cmap.is_empty() {
                    for (k, v) in &cmap {
                        merged_cmap.entry(k.clone()).or_insert_with(|| v.clone());
                    }
                    cmap_by_obj.insert(obj_id, cmap);
                }
            }
        }
    }

    // Map font object ID -> ToUnicode CMap
    let mut font_obj_cmap: HashMap<u32, HashMap<Vec<u8>, String>> = HashMap::new();
    for (&obj_id, (dict, _)) in &objects {
        if let Some(tu_pos) = dict.find("/ToUnicode") {
            let refs = parse_obj_refs(&dict[tu_pos + 10..]);
            if let Some(cmap_id) = refs.first() {
                if let Some(cmap) = cmap_by_obj.get(cmap_id) {
                    font_obj_cmap.insert(obj_id, cmap.clone());
                }
            }
        }
    }

    // Extract page by page (/Type /Page, not /Type /Pages)
    let mut page_entries: Vec<(u32, Vec<u32>, HashMap<String, HashMap<Vec<u8>, String>>)> = Vec::new();
    for (&obj_id, (dict, _)) in &objects {
        let is_page = dict.contains("/Type /Page") || dict.contains("/Type/Page");
        let is_pages = dict.contains("/Type /Pages") || dict.contains("/Type/Pages");
        if !is_page || is_pages {
            continue;
        }
        let content_ids = if let Some(c_pos) = dict.find("/Contents") {
            let after = &dict[c_pos + 9..];
            let slice_end = after
                .find('/')
                .map(|idx| {
                    // If inside `[ ... ]`, take up to `]`
                    if let Some(br_open) = after[..idx].find('[') {
                        after[br_open..].find(']').map(|e| br_open + e + 1).unwrap_or(after.len())
                    } else {
                        idx
                    }
                })
                .unwrap_or(after.len());
            parse_obj_refs(&after[..slice_end])
        } else {
            Vec::new()
        };

        let mut page_fonts = HashMap::new();
        if let Some(f_pos) = dict.find("/Font") {
            let after = &dict[f_pos + 5..];
            let tokens: Vec<&str> = after.split_ascii_whitespace().take(48).collect();
            let mut idx = 0;
            while idx + 3 < tokens.len() {
                if let Some(font_key) = tokens[idx].strip_prefix('/') {
                    if tokens[idx + 3].starts_with('R') {
                        if let Ok(f_obj) = tokens[idx + 1].parse::<u32>() {
                            if let Some(cmap) = font_obj_cmap.get(&f_obj) {
                                page_fonts.insert(font_key.to_owned(), cmap.clone());
                            }
                        }
                    }
                }
                idx += 1;
            }
        }

        if !content_ids.is_empty() {
            page_entries.push((obj_id, content_ids, page_fonts));
        }
    }

    let fallback_ref = (!merged_cmap.is_empty()).then_some(&merged_cmap);
    let mut sections = Vec::new();

    if !page_entries.is_empty() {
        for (page_idx, (_page_obj, content_ids, page_fonts)) in page_entries.into_iter().enumerate() {
            let mut combined = Vec::new();
            for cid in content_ids {
                if let Some((_, Some(stream_bytes))) = objects.get(&cid) {
                    combined.extend_from_slice(stream_bytes);
                    combined.push(b'\n');
                }
            }
            if combined.is_empty() {
                continue;
            }
            let text = extract_text_from_pdf_content(&combined, &page_fonts, fallback_ref);
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                sections.push(DocumentSection {
                    title: format!("第 {} 页", page_idx + 1),
                    text: trimmed.to_owned(),
                });
            }
        }
    }

    if sections.is_empty() {
        let empty_fonts = HashMap::new();
        let mut seq = 1usize;
        for (_, (_, stream)) in &objects {
            if let Some(data) = stream {
                if data.windows(2).any(|w| w == b"BT") && data.windows(2).any(|w| w == b"ET") {
                    let text = extract_text_from_pdf_content(data, &empty_fonts, fallback_ref);
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        sections.push(DocumentSection {
                            title: format!("第 {seq} 页"),
                            text: trimmed.to_owned(),
                        });
                        seq += 1;
                    }
                }
            }
        }
    }

    if sections.is_empty() {
        return Err("该 PDF 未包含可提取的文本层（可能是扫描图片版 PDF），请上传含文本层的文档。".into());
    }
    Ok(sections)
}

// ---------- Text / Markdown / CSV Decoders & Chunking ----------

fn decode_text_bytes(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("文件内容为空。".into());
    }
    if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        let mut units = Vec::with_capacity((bytes.len() - 2) / 2);
        let mut i = 2;
        while i + 1 < bytes.len() {
            units.push(u16::from_le_bytes([bytes[i], bytes[i + 1]]));
            i += 2;
        }
        return Ok(strip_controls(&String::from_utf16_lossy(&units)));
    }
    if bytes.len() >= 2 && bytes[0] == 0xfe && bytes[1] == 0xff {
        return Ok(strip_controls(&decode_utf16be_bytes(&bytes[2..])));
    }
    if bytes.contains(&0) {
        return Err("文件包含二进制字节，无法按纯文本解析。".into());
    }
    let body = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let utf8 = std::str::from_utf8(body)
        .map_err(|_| "文件不是有效的 UTF-8 编码文本，请转换为 UTF-8 后重试。".to_string())?;
    Ok(strip_controls(utf8))
}

fn parse_markdown_sections(text: &str) -> Vec<DocumentSection> {
    let mut sections = Vec::new();
    let mut current_title = String::from("概览");
    let mut current_lines = Vec::new();

    for line in text.lines() {
        let trimmed = line.trim_start();
        let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
        if (1..=4).contains(&hashes) && trimmed.as_bytes().get(hashes) == Some(&b' ') {
            let heading = clean_single_line(&trimmed[hashes + 1..], 100);
            if !heading.is_empty() {
                if !current_lines.is_empty() {
                    let body = current_lines.join("\n").trim().to_owned();
                    if !body.is_empty() {
                        sections.push(DocumentSection {
                            title: current_title.clone(),
                            text: body,
                        });
                    }
                    current_lines.clear();
                }
                current_title = heading;
                continue;
            }
        }
        current_lines.push(line.to_owned());
    }

    let tail = current_lines.join("\n").trim().to_owned();
    if !tail.is_empty() {
        sections.push(DocumentSection {
            title: current_title,
            text: tail,
        });
    }
    sections
}

fn parse_csv_sections(text: &str) -> Vec<DocumentSection> {
    let mut non_empty = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let Some(header) = non_empty.next() else {
        return Vec::new();
    };
    let mut sections = Vec::new();
    let mut batch = vec![header.to_owned()];
    let mut batch_chars = header.chars().count();
    let mut part = 1usize;

    for row in non_empty {
        let row_len = row.chars().count();
        if batch.len() > 1 && batch_chars + row_len > CHUNK_TARGET_CHARS {
            sections.push(DocumentSection {
                title: format!("数据表片段 {part}"),
                text: batch.join("\n"),
            });
            part += 1;
            batch.clear();
            batch.push(header.to_owned());
            batch_chars = header.chars().count();
        }
        batch.push(row.to_owned());
        batch_chars += row_len + 1;
    }
    if batch.len() > 1 || sections.is_empty() {
        sections.push(DocumentSection {
            title: format!("数据表片段 {part}"),
            text: batch.join("\n"),
        });
    }
    sections
}

fn detect_file_type(file_name: &str, bytes: &[u8]) -> &'static str {
    let lower = file_name.trim().to_ascii_lowercase();
    if lower.ends_with(".pdf") || bytes.starts_with(b"%PDF-") {
        "pdf"
    } else if lower.ends_with(".docx") {
        "docx"
    } else if lower.ends_with(".xlsx") {
        "xlsx"
    } else if lower.ends_with(".csv") || lower.ends_with(".tsv") {
        "csv"
    } else if lower.ends_with(".md") || lower.ends_with(".markdown") {
        "markdown"
    } else {
        "text"
    }
}

fn extract_document(file_name: &str, bytes: &[u8]) -> Result<(String, Vec<DocumentSection>), String> {
    if bytes.is_empty() {
        return Err("所选文件内容为空。".into());
    }
    if bytes.len() > MAX_RAW_FILE_BYTES {
        return Err("文件超过 16 MB 上限，请拆分后再导入。".into());
    }
    let file_type = detect_file_type(file_name, bytes);
    let sections = match file_type {
        "pdf" => parse_pdf_sections(bytes)?,
        "docx" => parse_docx_sections(bytes)?,
        "xlsx" => parse_xlsx_sections(bytes)?,
        "csv" => {
            let decoded = decode_text_bytes(bytes)?;
            let parsed = parse_csv_sections(&decoded);
            if parsed.is_empty() {
                return Err("CSV 表格内容为空。".into());
            }
            parsed
        }
        "markdown" => {
            let decoded = decode_text_bytes(bytes)?;
            let parsed = parse_markdown_sections(&decoded);
            if parsed.is_empty() {
                return Err("Markdown 文档内容为空。".into());
            }
            parsed
        }
        _ => {
            let decoded = decode_text_bytes(bytes)?;
            let trimmed = decoded.trim();
            if trimmed.is_empty() {
                return Err("文本文件内容为空。".into());
            }
            vec![DocumentSection {
                title: "正文".into(),
                text: trimmed.to_owned(),
            }]
        }
    };
    Ok((file_type.to_owned(), sections))
}

fn chunk_sections(sections: &[DocumentSection]) -> (Vec<DocumentChunk>, usize) {
    let mut chunks = Vec::new();
    let mut total_chars = 0usize;

    for section in sections {
        if chunks.len() >= MAX_CHUNKS_PER_DOC || total_chars >= MAX_EXTRACTED_CHARS {
            break;
        }
        let chars: Vec<char> = section.text.trim().chars().collect();
        if chars.is_empty() {
            continue;
        }
        let remaining_chars = MAX_EXTRACTED_CHARS.saturating_sub(total_chars);
        let bounded: &[char] = &chars[..chars.len().min(remaining_chars)];
        total_chars += bounded.len();

        if bounded.len() <= CHUNK_TARGET_CHARS {
            chunks.push(DocumentChunk {
                section_title: section.title.clone(),
                content: bounded.iter().collect(),
            });
            continue;
        }

        let mut start = 0usize;
        let mut part = 1usize;
        while start < bounded.len() && chunks.len() < MAX_CHUNKS_PER_DOC {
            let mut end = (start + CHUNK_TARGET_CHARS).min(bounded.len());
            if end < bounded.len() {
                // Prefer breaking at a newline within the last 180 chars
                let search_from = end.saturating_sub(180).max(start + 120);
                if let Some(rel_nl) = bounded[search_from..end].iter().rposition(|&c| c == '\n') {
                    end = search_from + rel_nl + 1;
                }
            }
            let slice_str: String = bounded[start..end].iter().collect();
            let trimmed = slice_str.trim();
            if !trimmed.is_empty() {
                let title = if part == 1 {
                    section.title.clone()
                } else {
                    format!("{}（续 {}）", section.title, part)
                };
                chunks.push(DocumentChunk {
                    section_title: title,
                    content: trimmed.to_owned(),
                });
                part += 1;
            }
            if end >= bounded.len() {
                break;
            }
            start = end.saturating_sub(CHUNK_OVERLAP_CHARS).max(start + 1);
        }
    }
    (chunks, total_chars)
}

// ---------- CJK Bigram + Identifier Tokenizer for SQLite FTS5 ----------

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

pub fn rag_tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();

    let flush_ascii = |buf: &mut String, out: &mut Vec<String>| {
        if buf.is_empty() {
            return;
        }
        let whole = buf.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if whole.len() >= 2 || whole.chars().all(|c| c.is_ascii_digit()) && !whole.is_empty() {
            let normalized: String = whole
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect();
            out.push(normalized);
            for sub in whole.split(|c: char| !c.is_ascii_alphanumeric()) {
                if sub.len() >= 2 && sub != whole {
                    out.push(sub.to_owned());
                }
            }
        }
        buf.clear();
    };

    let flush_cjk = |buf: &mut Vec<char>, out: &mut Vec<String>| {
        if buf.is_empty() {
            return;
        }
        if buf.len() == 1 {
            out.push(buf[0].to_string());
        } else {
            for win in buf.windows(2) {
                let mut bg = String::with_capacity(6);
                bg.push(win[0]);
                bg.push(win[1]);
                out.push(bg);
            }
        }
        buf.clear();
    };

    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.') {
            flush_cjk(&mut cjk_buf, &mut tokens);
            ascii_buf.push(ch.to_ascii_lowercase());
        } else if is_cjk(ch) {
            flush_ascii(&mut ascii_buf, &mut tokens);
            cjk_buf.push(ch);
        } else {
            flush_ascii(&mut ascii_buf, &mut tokens);
            flush_cjk(&mut cjk_buf, &mut tokens);
        }
    }
    flush_ascii(&mut ascii_buf, &mut tokens);
    flush_cjk(&mut cjk_buf, &mut tokens);
    tokens
}

fn build_fts_match_query(raw_query: &str) -> Option<String> {
    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for tok in rag_tokenize(raw_query) {
        if terms.len() >= 24 {
            break;
        }
        if tok.chars().all(|c| c.is_alphanumeric() || c == '_') && seen.insert(tok.clone()) {
            terms.push(format!("\"{tok}\""));
        }
    }
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" OR "))
    }
}

// ---------- SQLite Knowledge Base Store ----------

enum StoreState {
    Unconfigured,
    Ready(PathBuf),
    Failed { error: String },
}

#[derive(Clone)]
pub struct AssistantKnowledge {
    state: Arc<Mutex<StoreState>>,
}

impl Default for AssistantKnowledge {
    fn default() -> Self {
        Self {
            state: Arc::new(Mutex::new(StoreState::Unconfigured)),
        }
    }
}

fn init_database(path: &Path) -> Result<Connection, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| OPEN_ERROR.to_string())?;
    }
    let conn = Connection::open(path).map_err(|_| OPEN_ERROR.to_string())?;
    conn.busy_timeout(std::time::Duration::from_millis(2500))
        .map_err(|_| OPEN_ERROR.to_string())?;
    let _ = conn.pragma_update(None, "journal_mode", "WAL");
    let _ = conn.pragma_update(None, "synchronous", "NORMAL");
    let _ = conn.pragma_update(None, "foreign_keys", "ON");

    let version: i32 = conn
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|_| OPEN_ERROR.to_string())?;
    if version > SCHEMA_VERSION {
        return Err(SCHEMA_ERROR.into());
    }
    if version == 0 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS kb_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                auto_rag INTEGER NOT NULL DEFAULT 1
            );
            INSERT OR IGNORE INTO kb_settings (id, auto_rag) VALUES (1, 1);

            CREATE TABLE IF NOT EXISTS kb_documents (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                file_name TEXT NOT NULL,
                file_type TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                char_count INTEGER NOT NULL,
                chunk_count INTEGER NOT NULL,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS kb_chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
                chunk_index INTEGER NOT NULL,
                section_title TEXT NOT NULL,
                content TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc_id, chunk_index);

            CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
                doc_title,
                section_title,
                segmented_text,
                tokenize = 'unicode61'
            );

            PRAGMA user_version = 1;",
        )
        .map_err(|_| OPEN_ERROR.to_string())?;
    }
    Ok(conn)
}

fn db_file_bytes(path: &Path) -> u64 {
    let base = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let wal = fs::metadata(path.with_extension("sqlite3-wal"))
        .map(|m| m.len())
        .unwrap_or(0);
    base.saturating_add(wal)
}

impl AssistantKnowledge {
    pub fn configure(&self, resolved: Result<PathBuf, String>) {
        let mut guard = lock_sync(&self.state);
        match resolved {
            Ok(path) => match init_database(&path) {
                Ok(_) => *guard = StoreState::Ready(path),
                Err(error) => *guard = StoreState::Failed { error },
            },
            Err(error) => *guard = StoreState::Failed { error },
        }
    }

    fn open(&self) -> Result<(PathBuf, Connection), String> {
        let path = match &*lock_sync(&self.state) {
            StoreState::Ready(p) => p.clone(),
            StoreState::Failed { error } => return Err(error.clone()),
            StoreState::Unconfigured => return Err(OPEN_ERROR.into()),
        };
        let conn = init_database(&path)?;
        Ok((path, conn))
    }

    pub fn status(&self) -> Result<KnowledgeStatus, String> {
        let (path, conn) = self.open()?;
        read_status(&path, &conn)
    }

    pub fn set_auto_rag(&self, auto_rag: bool) -> Result<KnowledgeStatus, String> {
        let (path, conn) = self.open()?;
        conn.execute(
            "INSERT INTO kb_settings (id, auto_rag) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET auto_rag = excluded.auto_rag",
            params![i32::from(auto_rag)],
        )
        .map_err(|_| "保存知识库自动检索设置失败。".to_string())?;
        read_status(&path, &conn)
    }

    fn commit_prepared_document(
        &self,
        prepared: PreparedKnowledgeDocument,
    ) -> Result<KnowledgeImportResult, String> {
        // Stage 2: acquire the knowledge Mutex only for fast quota checks + single SQLite write transaction.
        let guard = lock_sync(&self.state);
        let path = match &*guard {
            StoreState::Ready(p) => p.clone(),
            StoreState::Failed { error } => return Err(error.clone()),
            StoreState::Unconfigured => return Err(OPEN_ERROR.into()),
        };
        let mut conn = init_database(&path)?;
        if db_file_bytes(&path) >= MAX_DB_BUDGET_BYTES {
            return Err("本地知识库已达 64 MB 容量上限，请清理部分旧文档后再导入。".into());
        }
        let doc_count: usize = conn
            .query_row("SELECT COUNT(*) FROM kb_documents", [], |r| r.get(0))
            .unwrap_or(0);
        if doc_count >= MAX_KNOWLEDGE_DOCS {
            return Err(format!("本地知识库最多收录 {MAX_KNOWLEDGE_DOCS} 篇文档。"));
        }

        let doc_id = Uuid::new_v4().to_string();
        let now = now_millis();
        upsert_prepared_document_with_chunks(
            &mut conn,
            &doc_id,
            &prepared.title,
            &prepared.file_name,
            &prepared.file_type,
            true,
            prepared.char_count,
            &prepared.segmented_doc_title,
            &prepared.chunks,
            now,
            now,
        )?;
        let status = read_status(&path, &conn)?;
        let document = status
            .documents
            .iter()
            .find(|d| d.id == doc_id)
            .cloned()
            .ok_or("读取新导入的知识库文档失败。")?;
        Ok(KnowledgeImportResult { document, status })
    }

    pub fn import_file(&self, input: KnowledgeImportInput) -> Result<KnowledgeImportResult, String> {
        let prepared = prepare_knowledge_document(input)?;
        self.commit_prepared_document(prepared)
    }

    pub fn save_note(&self, input: KnowledgeNoteInput) -> Result<KnowledgeImportResult, String> {
        let title = clean_single_line(&input.title, 100);
        if title.is_empty() {
            return Err("请输入知识笔记标题。".into());
        }
        let cleaned_body = strip_controls(&input.content);
        if cleaned_body.trim().is_empty() {
            return Err("知识笔记内容不能为空。".into());
        }
        if cleaned_body.len() > MAX_RAW_FILE_BYTES {
            return Err("知识笔记内容超过上限。".into());
        }
        let sections = parse_markdown_sections(&cleaned_body);
        let (raw_chunks, char_count) = chunk_sections(&sections);
        if raw_chunks.is_empty() {
            return Err("知识笔记内容为空。".into());
        }
        let (segmented_doc_title, prepared_chunks) = tokenize_document_chunks(&title, raw_chunks);

        let guard = lock_sync(&self.state);
        let path = match &*guard {
            StoreState::Ready(p) => p.clone(),
            StoreState::Failed { error } => return Err(error.clone()),
            StoreState::Unconfigured => return Err(OPEN_ERROR.into()),
        };
        let mut conn = init_database(&path)?;
        let now = now_millis();
        let (doc_id, enabled, created_at) = if let Some(existing_id) = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let existing: Option<(i32, i64)> = conn
                .query_row(
                    "SELECT enabled, created_at FROM kb_documents WHERE id = ?1",
                    params![existing_id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|_| OPEN_ERROR.to_string())?;
            let (en, created) = existing.ok_or("未找到要编辑的知识笔记。")?;
            (existing_id.to_owned(), en != 0, created)
        } else {
            if db_file_bytes(&path) >= MAX_DB_BUDGET_BYTES {
                return Err("本地知识库已达 64 MB 容量上限，请先清理部分文档。".into());
            }
            let doc_count: usize = conn
                .query_row("SELECT COUNT(*) FROM kb_documents", [], |r| r.get(0))
                .unwrap_or(0);
            if doc_count >= MAX_KNOWLEDGE_DOCS {
                return Err(format!("本地知识库最多收录 {MAX_KNOWLEDGE_DOCS} 篇文档。"));
            }
            (Uuid::new_v4().to_string(), true, now)
        };

        let file_name = format!("{title}.md");
        upsert_prepared_document_with_chunks(
            &mut conn,
            &doc_id,
            &title,
            &file_name,
            "markdown",
            enabled,
            char_count,
            &segmented_doc_title,
            &prepared_chunks,
            created_at,
            now,
        )?;
        let status = read_status(&path, &conn)?;
        let document = status
            .documents
            .iter()
            .find(|d| d.id == doc_id)
            .cloned()
            .ok_or("读取保存后的知识笔记失败。")?;
        Ok(KnowledgeImportResult { document, status })
    }

    pub fn get_document(
        &self,
        doc_id: &str,
        max_chars: Option<usize>,
    ) -> Result<Option<KnowledgeDocumentDetail>, String> {
        let (_path, conn) = self.open()?;
        let summary: Option<KnowledgeDocumentSummary> = conn
            .query_row(
                "SELECT id, title, file_name, file_type, enabled, char_count, chunk_count, created_at, updated_at
                 FROM kb_documents WHERE id = ?1",
                params![doc_id],
                |row| {
                    Ok(KnowledgeDocumentSummary {
                        id: row.get(0)?,
                        title: row.get(1)?,
                        file_name: row.get(2)?,
                        file_type: row.get(3)?,
                        enabled: row.get::<_, i32>(4)? != 0,
                        char_count: row.get::<_, i64>(5)? as usize,
                        chunk_count: row.get::<_, i64>(6)? as usize,
                        created_at: row.get(7)?,
                        updated_at: row.get(8)?,
                    })
                },
            )
            .optional()
            .map_err(|_| OPEN_ERROR.to_string())?;
        let Some(summary) = summary else {
            return Ok(None);
        };

        let cap = max_chars.unwrap_or(DEFAULT_DOC_READ_CHARS).clamp(500, 60_000);
        let mut stmt = conn
            .prepare(
                "SELECT section_title, content FROM kb_chunks
                 WHERE doc_id = ?1 ORDER BY chunk_index ASC",
            )
            .map_err(|_| OPEN_ERROR.to_string())?;
        let rows = stmt
            .query_map(params![doc_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|_| OPEN_ERROR.to_string())?;

        let mut assembled = String::new();
        let mut last_section = String::new();
        let mut truncated = false;
        let mut total_chars = 0usize;

        for row in rows {
            let (sec, text) = row.map_err(|_| OPEN_ERROR.to_string())?;
            let block = if sec != last_section && sec != "正文" && sec != "概览" {
                last_section = sec.clone();
                format!("### {sec}\n{text}\n\n")
            } else {
                format!("{text}\n\n")
            };
            let block_chars: Vec<char> = block.chars().collect();
            if total_chars + block_chars.len() > cap {
                let take = cap.saturating_sub(total_chars);
                assembled.extend(&block_chars[..take]);
                truncated = true;
                break;
            }
            assembled.push_str(&block);
            total_chars += block_chars.len();
        }

        Ok(Some(KnowledgeDocumentDetail {
            summary,
            content: assembled.trim_end().to_owned(),
            truncated,
        }))
    }

    pub fn toggle_document(&self, doc_id: &str, enabled: bool) -> Result<KnowledgeStatus, String> {
        let (path, conn) = self.open()?;
        let changed = conn
            .execute(
                "UPDATE kb_documents SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
                params![i32::from(enabled), now_millis(), doc_id],
            )
            .map_err(|_| "更新知识库文档状态失败。".to_string())?;
        if changed == 0 {
            return Err("未找到对应的知识库文档。".into());
        }
        read_status(&path, &conn)
    }

    pub fn delete_document(&self, doc_id: &str) -> Result<KnowledgeStatus, String> {
        let (path, mut conn) = self.open()?;
        let tx = conn
            .transaction()
            .map_err(|_| "删除知识库文档失败。".to_string())?;
        tx.execute(
            "DELETE FROM kb_chunks_fts WHERE rowid IN (SELECT id FROM kb_chunks WHERE doc_id = ?1)",
            params![doc_id],
        )
        .map_err(|_| "删除知识库索引失败。".to_string())?;
        tx.execute("DELETE FROM kb_documents WHERE id = ?1", params![doc_id])
            .map_err(|_| "删除知识库文档失败。".to_string())?;
        tx.commit().map_err(|_| "提交删除知识库文档失败。".to_string())?;
        read_status(&path, &conn)
    }

    pub fn clear(&self) -> Result<KnowledgeStatus, String> {
        let (path, mut conn) = self.open()?;
        let tx = conn
            .transaction()
            .map_err(|_| "清空知识库失败。".to_string())?;
        tx.execute("DELETE FROM kb_chunks_fts", [])
            .map_err(|_| "清空知识库索引失败。".to_string())?;
        tx.execute("DELETE FROM kb_documents", [])
            .map_err(|_| "清空知识库失败。".to_string())?;
        tx.commit().map_err(|_| "提交清空知识库失败。".to_string())?;
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
        read_status(&path, &conn)
    }

    pub fn search(&self, input: KnowledgeSearchInput) -> Result<Vec<KnowledgeHit>, String> {
        let trimmed_query = clean_single_line(&input.query, 400);
        if trimmed_query.is_empty() {
            return Ok(Vec::new());
        }
        let top_k = input.top_k.unwrap_or(5).clamp(1, 8);
        let Some(fts_expr) = build_fts_match_query(&trimmed_query) else {
            return Ok(Vec::new());
        };
        let (_path, conn) = self.open()?;
        let doc_filter = input
            .doc_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        let mut stmt = conn
            .prepare(
                "SELECT
                    c.id,
                    d.id,
                    d.title,
                    d.file_name,
                    d.file_type,
                    c.chunk_index,
                    c.section_title,
                    c.content,
                    bm25(kb_chunks_fts, 4.0, 2.5, 1.0) AS raw_bm25
                 FROM kb_chunks_fts
                 JOIN kb_chunks c ON c.id = kb_chunks_fts.rowid
                 JOIN kb_documents d ON d.id = c.doc_id
                 WHERE d.enabled = 1
                   AND (?1 IS NULL OR d.id = ?1)
                   AND kb_chunks_fts MATCH ?2
                 ORDER BY raw_bm25 ASC
                 LIMIT 24",
            )
            .map_err(|_| "执行知识库检索失败。".to_string())?;

        let lower_q = trimmed_query.to_lowercase();
        let rows = stmt
            .query_map(params![doc_filter, fts_expr], |row| {
                let chunk_id: i64 = row.get(0)?;
                let doc_id: String = row.get(1)?;
                let doc_title: String = row.get(2)?;
                let file_name: String = row.get(3)?;
                let file_type: String = row.get(4)?;
                let chunk_index: i64 = row.get(5)?;
                let section_title: String = row.get(6)?;
                let content: String = row.get(7)?;
                let raw_bm25: f64 = row.get(8)?;

                let mut score = (-raw_bm25).max(0.01);
                if doc_title.to_lowercase().contains(&lower_q) {
                    score += 8.0;
                }
                if section_title.to_lowercase().contains(&lower_q) {
                    score += 5.0;
                }
                if content.to_lowercase().contains(&lower_q) {
                    score += 4.0;
                }

                Ok(KnowledgeHit {
                    chunk_id,
                    doc_id,
                    doc_title,
                    file_name,
                    file_type,
                    chunk_index: chunk_index as usize,
                    section_title,
                    snippet: content,
                    score: (score * 100.0).round() / 100.0,
                })
            })
            .map_err(|_| "读取知识库检索结果失败。".to_string())?;

        let mut hits: Vec<KnowledgeHit> = rows.filter_map(Result::ok).collect();
        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        hits.truncate(top_k);
        Ok(hits)
    }
}

fn tokenize_document_chunks(
    title: &str,
    raw_chunks: Vec<DocumentChunk>,
) -> (String, Vec<PreparedKnowledgeChunk>) {
    let segmented_doc_title = rag_tokenize(title).join(" ");
    let mut chunks = Vec::with_capacity(raw_chunks.len());

    for chunk in raw_chunks {
        let segmented_section = rag_tokenize(&chunk.section_title).join(" ");
        let segmented_body = rag_tokenize(&chunk.content).join(" ");
        chunks.push(PreparedKnowledgeChunk {
            section_title: chunk.section_title,
            content: chunk.content,
            segmented_section,
            segmented_body,
        });
    }

    (segmented_doc_title, chunks)
}

// Stage 1: lock-free pure CPU preprocessing (Base64 decode, PKZIP/zlib inflate, CMap/XML/CSV parse, chunking, FTS tokenization).
fn prepare_knowledge_document(input: KnowledgeImportInput) -> Result<PreparedKnowledgeDocument, String> {
    let raw_name = clean_single_line(&input.file_name, 140);
    if raw_name.is_empty() {
        return Err("缺少文件名。".into());
    }
    let raw_bytes = decode_document_payload(input.bytes_base64.as_deref(), input.bytes)?;
    let (file_type, sections) = extract_document(&raw_name, &raw_bytes)?;
    drop(raw_bytes);

    let (raw_chunks, char_count) = chunk_sections(&sections);
    if raw_chunks.is_empty() {
        return Err("未能从文档中提取到可索引的有效内容。".into());
    }
    let default_title = Path::new(&raw_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| clean_single_line(s, 100))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| raw_name.clone());
    let title = input
        .title
        .as_deref()
        .map(|t| clean_single_line(t, 100))
        .filter(|t| !t.is_empty())
        .unwrap_or(default_title);
    let (segmented_doc_title, chunks) = tokenize_document_chunks(&title, raw_chunks);

    Ok(PreparedKnowledgeDocument {
        title,
        file_name: raw_name,
        file_type,
        char_count,
        segmented_doc_title,
        chunks,
    })
}

#[allow(clippy::too_many_arguments)]
fn upsert_prepared_document_with_chunks(
    conn: &mut Connection,
    doc_id: &str,
    title: &str,
    file_name: &str,
    file_type: &str,
    enabled: bool,
    char_count: usize,
    segmented_doc_title: &str,
    chunks: &[PreparedKnowledgeChunk],
    created_at: i64,
    updated_at: i64,
) -> Result<(), String> {
    let tx = conn
        .transaction()
        .map_err(|_| "写入本地知识库事务失败。".to_string())?;
    tx.execute(
        "DELETE FROM kb_chunks_fts WHERE rowid IN (SELECT id FROM kb_chunks WHERE doc_id = ?1)",
        params![doc_id],
    )
    .map_err(|_| "更新知识库索引失败。".to_string())?;
    tx.execute("DELETE FROM kb_chunks WHERE doc_id = ?1", params![doc_id])
        .map_err(|_| "更新知识库分块失败。".to_string())?;

    tx.execute(
        "INSERT INTO kb_documents (id, title, file_name, file_type, enabled, char_count, chunk_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            file_name = excluded.file_name,
            file_type = excluded.file_type,
            enabled = excluded.enabled,
            char_count = excluded.char_count,
            chunk_count = excluded.chunk_count,
            updated_at = excluded.updated_at",
        params![
            doc_id,
            title,
            file_name,
            file_type,
            i32::from(enabled),
            char_count as i64,
            chunks.len() as i64,
            created_at,
            updated_at,
        ],
    )
    .map_err(|_| "保存知识库文档元数据失败。".to_string())?;

    for (idx, chunk) in chunks.iter().enumerate() {
        tx.execute(
            "INSERT INTO kb_chunks (doc_id, chunk_index, section_title, content)
             VALUES (?1, ?2, ?3, ?4)",
            params![doc_id, idx as i64, chunk.section_title, chunk.content],
        )
        .map_err(|_| "写入知识库文本分块失败。".to_string())?;
        let rowid = tx.last_insert_rowid();
        tx.execute(
            "INSERT INTO kb_chunks_fts (rowid, doc_title, section_title, segmented_text)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                rowid,
                segmented_doc_title,
                chunk.segmented_section,
                chunk.segmented_body
            ],
        )
        .map_err(|_| "写入知识库全文检索索引失败。".to_string())?;
    }

    tx.commit()
        .map_err(|_| "提交本地知识库写入失败。".to_string())
}

fn read_status(path: &Path, conn: &Connection) -> Result<KnowledgeStatus, String> {
    let auto_rag: bool = conn
        .query_row("SELECT auto_rag FROM kb_settings WHERE id = 1", [], |r| {
            Ok(r.get::<_, i32>(0)? != 0)
        })
        .unwrap_or(true);

    let mut stmt = conn
        .prepare(
            "SELECT id, title, file_name, file_type, enabled, char_count, chunk_count, created_at, updated_at
             FROM kb_documents
             ORDER BY updated_at DESC, created_at DESC",
        )
        .map_err(|_| OPEN_ERROR.to_string())?;
    let documents: Vec<KnowledgeDocumentSummary> = stmt
        .query_map([], |row| {
            Ok(KnowledgeDocumentSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                file_name: row.get(2)?,
                file_type: row.get(3)?,
                enabled: row.get::<_, i32>(4)? != 0,
                char_count: row.get::<_, i64>(5)? as usize,
                chunk_count: row.get::<_, i64>(6)? as usize,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })
        .map_err(|_| OPEN_ERROR.to_string())?
        .filter_map(Result::ok)
        .collect();

    let document_count = documents.len();
    let enabled_count = documents.iter().filter(|d| d.enabled).count();
    let chunk_count = documents.iter().map(|d| d.chunk_count).sum();

    Ok(KnowledgeStatus {
        auto_rag,
        document_count,
        enabled_count,
        chunk_count,
        database_bytes: db_file_bytes(path),
        budget_bytes: MAX_DB_BUDGET_BYTES,
        documents,
    })
}

pub fn extract_attachment_excerpt(file_name: &str, bytes: &[u8]) -> Result<ExtractedAttachment, String> {
    let label = clean_single_line(file_name, 140);
    if label.is_empty() {
        return Err("缺少文件名。".into());
    }
    let (file_type, sections) = extract_document(&label, bytes)?;
    let prefer_tail = label.to_ascii_lowercase().ends_with(".log");

    let mut full = String::new();
    for sec in &sections {
        if sec.title != "正文" && sec.title != "概览" && sections.len() > 1 {
            if !full.is_empty() {
                full.push_str("\n\n");
            }
            full.push_str(&format!("[{}]\n", sec.title));
        } else if !full.is_empty() {
            full.push_str("\n\n");
        }
        full.push_str(&sec.text);
    }

    let chars: Vec<char> = full.trim().chars().collect();
    if chars.is_empty() {
        return Err("解析后的文档内容为空。".into());
    }
    let (text, truncated) = if chars.len() <= ATTACHMENT_EXCERPT_CHARS {
        (chars.iter().collect::<String>(), false)
    } else if prefer_tail {
        (
            chars[chars.len() - ATTACHMENT_EXCERPT_CHARS..]
                .iter()
                .collect::<String>()
                .trim_start()
                .to_owned(),
            true,
        )
    } else {
        (
            chars[..ATTACHMENT_EXCERPT_CHARS]
                .iter()
                .collect::<String>()
                .trim_end()
                .to_owned(),
            true,
        )
    };

    let source_note = if truncated {
        Some(if prefer_tail {
            format!("文件较长，已截取末尾 {ATTACHMENT_EXCERPT_CHARS} 个字符。")
        } else {
            format!("文档较长（共 {} 个字符），已提取前 {ATTACHMENT_EXCERPT_CHARS} 个字符（如需全文检索可导入本地知识库）。", chars.len())
        })
    } else if matches!(file_type.as_str(), "pdf" | "docx" | "xlsx") {
        Some(format!(
            "已从 {} 文档提取纯文本（{} 节 / 页）。",
            file_type.to_ascii_uppercase(),
            sections.len()
        ))
    } else {
        None
    };

    Ok(ExtractedAttachment {
        label,
        file_type,
        text,
        source_note,
    })
}

pub fn extract_attachment_payload(
    file_name: &str,
    bytes_base64: Option<&str>,
    legacy_bytes: Option<Vec<u8>>,
) -> Result<ExtractedAttachment, String> {
    let label = clean_single_line(file_name, 140);
    if label.is_empty() {
        return Err("缺少文件名。".into());
    }
    let raw_bytes = decode_document_payload(bytes_base64, legacy_bytes)?;
    extract_attachment_excerpt(&label, &raw_bytes)
}

// ---------- Tauri Commands ----------

#[tauri::command]
pub fn assistant_knowledge_status(
    knowledge: State<'_, AssistantKnowledge>,
) -> Result<KnowledgeStatus, String> {
    knowledge.status()
}

#[tauri::command]
pub fn assistant_knowledge_settings_update(
    knowledge: State<'_, AssistantKnowledge>,
    auto_rag: bool,
) -> Result<KnowledgeStatus, String> {
    knowledge.set_auto_rag(auto_rag)
}

#[tauri::command]
pub async fn assistant_knowledge_import_file(
    knowledge: State<'_, AssistantKnowledge>,
    input: KnowledgeImportInput,
) -> Result<KnowledgeImportResult, String> {
    let kb = knowledge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || kb.import_file(input))
        .await
        .map_err(|_| "后台导入知识库文档任务异常中断。".to_string())?
}

#[tauri::command]
pub fn assistant_knowledge_save_note(
    knowledge: State<'_, AssistantKnowledge>,
    input: KnowledgeNoteInput,
) -> Result<KnowledgeImportResult, String> {
    knowledge.save_note(input)
}

#[tauri::command]
pub fn assistant_knowledge_get_document(
    knowledge: State<'_, AssistantKnowledge>,
    doc_id: String,
    max_chars: Option<usize>,
) -> Result<Option<KnowledgeDocumentDetail>, String> {
    knowledge.get_document(&doc_id, max_chars)
}

#[tauri::command]
pub fn assistant_knowledge_toggle_document(
    knowledge: State<'_, AssistantKnowledge>,
    doc_id: String,
    enabled: bool,
) -> Result<KnowledgeStatus, String> {
    knowledge.toggle_document(&doc_id, enabled)
}

#[tauri::command]
pub fn assistant_knowledge_delete_document(
    knowledge: State<'_, AssistantKnowledge>,
    doc_id: String,
) -> Result<KnowledgeStatus, String> {
    knowledge.delete_document(&doc_id)
}

#[tauri::command]
pub fn assistant_knowledge_clear(
    knowledge: State<'_, AssistantKnowledge>,
) -> Result<KnowledgeStatus, String> {
    knowledge.clear()
}

#[tauri::command]
pub fn assistant_knowledge_search(
    knowledge: State<'_, AssistantKnowledge>,
    input: KnowledgeSearchInput,
) -> Result<Vec<KnowledgeHit>, String> {
    knowledge.search(input)
}

#[tauri::command]
pub async fn assistant_knowledge_extract_attachment(
    file_name: String,
    bytes_base64: Option<String>,
    bytes: Option<Vec<u8>>,
) -> Result<ExtractedAttachment, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extract_attachment_payload(&file_name, bytes_base64.as_deref(), bytes)
    })
    .await
    .map_err(|_| "后台解析文档附件任务异常中断。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::{DeflateEncoder, ZlibEncoder};
    use flate2::Compression;
    use std::io::Write;

    fn build_test_zip(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut archive = Vec::new();
        let mut central_dir = Vec::new();

        for &(name, raw) in files {
            let local_offset = archive.len() as u32;
            let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
            encoder.write_all(raw).unwrap();
            let compressed = encoder.finish().unwrap();

            // Local File Header (even with zeroed sizes in local header to test Data Descriptor resilience!)
            archive.extend_from_slice(b"PK\x03\x04");
            archive.extend_from_slice(&20u16.to_le_bytes()); // version needed
            archive.extend_from_slice(&0x0008u16.to_le_bytes()); // bit 3 set!
            archive.extend_from_slice(&8u16.to_le_bytes()); // deflate
            archive.extend_from_slice(&0u16.to_le_bytes()); // mod time
            archive.extend_from_slice(&0u16.to_le_bytes()); // mod date
            archive.extend_from_slice(&0u32.to_le_bytes()); // crc32 (0 in local)
            archive.extend_from_slice(&0u32.to_le_bytes()); // comp size (0 in local)
            archive.extend_from_slice(&0u32.to_le_bytes()); // uncomp size (0 in local)
            archive.extend_from_slice(&(name.len() as u16).to_le_bytes());
            archive.extend_from_slice(&0u16.to_le_bytes()); // extra len
            archive.extend_from_slice(name.as_bytes());
            archive.extend_from_slice(&compressed);

            // Central Directory Header (authoritative sizes)
            central_dir.extend_from_slice(b"PK\x01\x02");
            central_dir.extend_from_slice(&20u16.to_le_bytes());
            central_dir.extend_from_slice(&20u16.to_le_bytes());
            central_dir.extend_from_slice(&0x0008u16.to_le_bytes());
            central_dir.extend_from_slice(&8u16.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u32.to_le_bytes());
            central_dir.extend_from_slice(&(compressed.len() as u32).to_le_bytes());
            central_dir.extend_from_slice(&(raw.len() as u32).to_le_bytes());
            central_dir.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u16.to_le_bytes());
            central_dir.extend_from_slice(&0u32.to_le_bytes());
            central_dir.extend_from_slice(&local_offset.to_le_bytes());
            central_dir.extend_from_slice(name.as_bytes());
        }

        let cd_offset = archive.len() as u32;
        let cd_size = central_dir.len() as u32;
        archive.extend_from_slice(&central_dir);

        // End of Central Directory
        archive.extend_from_slice(b"PK\x05\x06");
        archive.extend_from_slice(&0u16.to_le_bytes());
        archive.extend_from_slice(&0u16.to_le_bytes());
        archive.extend_from_slice(&(files.len() as u16).to_le_bytes());
        archive.extend_from_slice(&(files.len() as u16).to_le_bytes());
        archive.extend_from_slice(&cd_size.to_le_bytes());
        archive.extend_from_slice(&cd_offset.to_le_bytes());
        archive.extend_from_slice(&0u16.to_le_bytes());
        archive
    }

    #[test]
    fn parses_docx_headings_paragraphs_and_tables_with_data_descriptors() {
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Nginx 502 应急排障手册</w:t></w:r></w:p>
            <w:p><w:r><w:t>当出现 ERR_UPSTREAM_TIMEOUT 时，先检查后端 9000 端口连接池。</w:t></w:r></w:p>
            <w:tbl>
              <w:tr>
                <w:tc><w:p><w:r><w:t>错误码</w:t></w:r></w:p></w:tc>
                <w:tc><w:p><w:r><w:t>处置动作</w:t></w:r></w:p></w:tc>
              </w:tr>
              <w:tr>
                <w:tc><w:p><w:r><w:t>502</w:t></w:r></w:p></w:tc>
                <w:tc><w:p><w:r><w:t>检查 php-fpm status</w:t></w:r></w:p></w:tc>
              </w:tr>
            </w:tbl>
          </w:body>
        </w:document>"#;
        let docx_bytes = build_test_zip(&[("word/document.xml", doc_xml.as_bytes())]);
        let excerpt = extract_attachment_excerpt("runbook.docx", &docx_bytes).unwrap();
        assert_eq!(excerpt.file_type, "docx");
        assert!(excerpt.text.contains("ERR_UPSTREAM_TIMEOUT"));
        assert!(excerpt.text.contains("| 502 | 检查 php-fpm status |"));
    }

    #[test]
    fn parses_xlsx_worksheets_and_shared_strings() {
        let shared = r#"<?xml version="1.0" encoding="UTF-8"?>
        <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <si><t>服务名称</t></si>
          <si><t>监听端口</t></si>
          <si><t>订单网关</t></si>
        </sst>"#;
        let wb = r#"<?xml version="1.0" encoding="UTF-8"?>
        <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
          <sheets><sheet name="生产端口矩阵" sheetId="1" r:id="rId1"/></sheets>
        </workbook>"#;
        let rels = r#"<?xml version="1.0" encoding="UTF-8"?>
        <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
          <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
        </Relationships>"#;
        let sheet1 = r#"<?xml version="1.0" encoding="UTF-8"?>
        <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <sheetData>
            <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
            <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>18443</v></c></row>
          </sheetData>
        </worksheet>"#;
        let xlsx_bytes = build_test_zip(&[
            ("xl/sharedStrings.xml", shared.as_bytes()),
            ("xl/workbook.xml", wb.as_bytes()),
            ("xl/_rels/workbook.xml.rels", rels.as_bytes()),
            ("xl/worksheets/sheet1.xml", sheet1.as_bytes()),
        ]);
        let sections = parse_xlsx_sections(&xlsx_bytes).unwrap();
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].title, "工作表：生产端口矩阵");
        assert!(sections[0].text.contains("| 订单网关 | 18443 |"));
    }

    #[test]
    fn parses_pdf_flate_stream_with_chinese_tounicode_cmap() {
        let cmap_stream = b"beginbfchar\n<0001> <7AEF>\n<0002> <53E3>\nendbfchar\n";
        let page_content = b"BT /F1 12 Tf 72 720 Td <00010002> Tj ( 8080 Ready) Tj ET";
        let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
        z.write_all(page_content).unwrap();
        let compressed_content = z.finish().unwrap();

        let mut pdf = Vec::new();
        pdf.extend_from_slice(b"%PDF-1.7\n");
        pdf.extend_from_slice(
            b"1 0 obj\n<< /Type /Page /Resources << /Font << /F1 2 0 R >> >> /Contents 4 0 R >>\nendobj\n",
        );
        pdf.extend_from_slice(b"2 0 obj\n<< /Type /Font /ToUnicode 3 0 R >>\nendobj\n");
        pdf.extend_from_slice(
            format!("3 0 obj\n<< /Length {} >>\nstream\n", cmap_stream.len()).as_bytes(),
        );
        pdf.extend_from_slice(cmap_stream);
        pdf.extend_from_slice(b"\nendstream\nendobj\n");
        pdf.extend_from_slice(
            format!(
                "4 0 obj\n<< /Filter /FlateDecode /Length {} >>\nstream\n",
                compressed_content.len()
            )
            .as_bytes(),
        );
        pdf.extend_from_slice(&compressed_content);
        pdf.extend_from_slice(b"\nendstream\nendobj\n%%EOF\n");

        let sections = parse_pdf_sections(&pdf).unwrap();
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].title, "第 1 页");
        assert_eq!(sections[0].text, "端口 8080 Ready");
    }

    #[test]
    fn sqlite_knowledge_base_indexes_searches_cjk_and_identifiers_toggles_and_clears() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("kb-test.sqlite3");
        let kb = AssistantKnowledge::default();
        kb.configure(Ok(db_path));

        kb.save_note(KnowledgeNoteInput {
            id: None,
            title: "核心数据库故障手册".into(),
            content: "# 连接池排障\n当 PgBouncer 出现 max_client_conn 告警时，检查应用侧连接泄漏。\n\n# 主从延迟\n使用 pg_stat_replication 观察 replay_lag。".into(),
        })
        .unwrap();

        let csv_doc = kb
            .import_file(KnowledgeImportInput {
                file_name: "ports.csv".into(),
                bytes_base64: None,
                bytes: Some(b"service,port,owner\nredis-sentinel,26379,cache-team\n".to_vec()),
                title: Some("端口台账".into()),
            })
            .unwrap();
        assert_eq!(csv_doc.status.document_count, 2);
        assert_eq!(csv_doc.status.enabled_count, 2);

        // Search Chinese phrase without spaces + technical identifier
        let hits = kb
            .search(KnowledgeSearchInput {
                query: "连接泄漏 max_client_conn".into(),
                top_k: Some(4),
                doc_id: None,
            })
            .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].doc_title, "核心数据库故障手册");
        assert_eq!(hits[0].section_title, "连接池排障");
        assert!(hits[0].snippet.contains("PgBouncer"));

        // Search CSV entry
        let port_hits = kb
            .search(KnowledgeSearchInput {
                query: "26379 sentinel".into(),
                top_k: Some(4),
                doc_id: None,
            })
            .unwrap();
        assert_eq!(port_hits.len(), 1);
        assert_eq!(port_hits[0].doc_title, "端口台账");

        // Disabling a document excludes it from RAG hits immediately
        kb.toggle_document(&csv_doc.document.id, false).unwrap();
        let disabled_hits = kb
            .search(KnowledgeSearchInput {
                query: "26379 sentinel".into(),
                top_k: Some(4),
                doc_id: None,
            })
            .unwrap();
        assert!(disabled_hits.is_empty());

        // Read full document detail
        let detail = kb.get_document(&csv_doc.document.id, Some(4000)).unwrap().unwrap();
        assert!(detail.content.contains("redis-sentinel,26379,cache-team"));

        // Delete & clear
        let after_del = kb.delete_document(&csv_doc.document.id).unwrap();
        assert_eq!(after_del.document_count, 1);
        let after_clear = kb.clear().unwrap();
        assert_eq!(after_clear.document_count, 0);
        assert_eq!(after_clear.chunk_count, 0);
    }

    #[test]
    fn base64_payload_import_attachment_bounds_and_lock_free_preparation_consistency() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("kb-base64-test.sqlite3");
        let kb = AssistantKnowledge::default();
        kb.configure(Ok(db_path));

        // 1. Build a DOCX archive and encode as compact Base64
        let doc_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>离线模型与网关排障 SOP</w:t></w:r></w:p>
            <w:p><w:r><w:t>当本机 Ollama 11434 响应缓慢时，检查显存与上下文窗口。</w:t></w:r></w:p>
            <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>端口核查</w:t></w:r></w:p>
            <w:p><w:r><w:t>使用 ss -lntp 核对 127.0.0.1:11434 监听状态。</w:t></w:r></w:p>
          </w:body>
        </w:document>"#;
        let docx_bytes = build_test_zip(&[("word/document.xml", doc_xml.as_bytes())]);
        let docx_b64 = BASE64_STANDARD.encode(&docx_bytes);

        // Attachment extraction via Base64 (no KB mutex needed)
        let attachment =
            extract_attachment_payload("local-ollama-sop.docx", Some(&docx_b64), None).unwrap();
        assert_eq!(attachment.file_type, "docx");
        assert!(attachment.text.contains("11434 响应缓慢"));
        assert!(attachment.text.contains("ss -lntp"));

        // Stage 1 lock-free preparation MUST succeed even while kb.state Mutex is actively held!
        let held_guard = kb.state.lock().unwrap();
        let prepared = prepare_knowledge_document(KnowledgeImportInput {
            file_name: "local-ollama-sop.docx".into(),
            bytes_base64: Some(docx_b64),
            bytes: None,
            title: Some("离线模型排障手册".into()),
        })
        .unwrap();
        assert_eq!(prepared.title, "离线模型排障手册");
        assert_eq!(prepared.file_type, "docx");
        assert_eq!(prepared.chunks.len(), 2);
        assert!(!prepared.segmented_doc_title.is_empty());
        assert!(prepared.chunks.iter().all(|c| !c.segmented_body.is_empty()));
        drop(held_guard);

        // Stage 2 fast commit produces persisted document 100% consistent with PreparedKnowledgeDocument
        let expected_full_content = {
            let mut out = String::new();
            let mut last_sec = String::new();
            for c in &prepared.chunks {
                if c.section_title != last_sec
                    && c.section_title != "正文"
                    && c.section_title != "概览"
                {
                    last_sec = c.section_title.clone();
                    out.push_str(&format!("### {}\n{}\n\n", c.section_title, c.content));
                } else {
                    out.push_str(&format!("{}\n\n", c.content));
                }
            }
            out.trim_end().to_owned()
        };
        let expected_char_count = prepared.char_count;
        let expected_chunk_count = prepared.chunks.len();
        let imported = kb.commit_prepared_document(prepared).unwrap();
        assert_eq!(imported.document.title, "离线模型排障手册");
        assert_eq!(imported.document.file_type, "docx");
        assert_eq!(imported.document.char_count, expected_char_count);
        assert_eq!(imported.document.chunk_count, expected_chunk_count);

        let detail = kb
            .get_document(&imported.document.id, Some(20_000))
            .unwrap()
            .unwrap();
        assert!(!detail.truncated);
        assert_eq!(detail.content, expected_full_content);

        let hits = kb
            .search(KnowledgeSearchInput {
                query: "11434 监听状态".into(),
                top_k: Some(4),
                doc_id: None,
            })
            .unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].doc_id, imported.document.id);
        assert_eq!(hits[0].section_title, "端口核查");

        // 2. Empty payload, malformed Base64, and >16 MB Base64 pre-decode rejection
        assert!(extract_attachment_payload("empty.pdf", Some("   "), None)
            .unwrap_err()
            .contains("为空"));
        assert!(extract_attachment_payload("empty.pdf", None, None)
            .unwrap_err()
            .contains("为空"));
        assert!(extract_attachment_payload("empty.pdf", None, Some(Vec::new()))
            .unwrap_err()
            .contains("为空"));
        assert!(extract_attachment_payload("bad.pdf", Some("%%%not-valid-base64%%%"), None)
            .unwrap_err()
            .contains("Base64"));

        // Oversized Base64 string rejected BEFORE Base64 decode by MAX_BASE64_PAYLOAD_CHARS guard
        let oversized_b64_guard = "A".repeat(MAX_BASE64_PAYLOAD_CHARS + 4);
        assert!(prepare_knowledge_document(KnowledgeImportInput {
            file_name: "huge.pdf".into(),
            bytes_base64: Some(oversized_b64_guard),
            bytes: None,
            title: None,
        })
        .unwrap_err()
        .contains("16 MB"));

        // Exact (MAX_RAW_FILE_BYTES + 1) raw bytes encoded in Base64 (within string guard +64 slack, caught by decoded byte limit)
        let slightly_over_raw = BASE64_STANDARD.encode(vec![b'x'; MAX_RAW_FILE_BYTES + 1]);
        assert!(extract_attachment_payload("slightly-over.txt", Some(&slightly_over_raw), None)
            .unwrap_err()
            .contains("16 MB"));
    }
}
