pub const MAX_SSE_LINE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SSE_EVENT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    pub event: Option<String>,
    pub data: String,
}

/// Byte-buffered SSE parser that waits for complete `\n`-delimited lines before
/// decoding UTF-8, preventing multi-byte Chinese characters split across TCP
/// chunks from ever producing U+FFFD replacement characters, while enforcing
/// strict per-line and per-event memory bounds.
pub struct SseParser {
    line_buf: Vec<u8>,
    cur_event: Option<String>,
    cur_data_lines: Vec<String>,
    cur_data_bytes: usize,
    max_line_bytes: usize,
    max_event_bytes: usize,
}

impl Default for SseParser {
    fn default() -> Self {
        Self::with_limits(MAX_SSE_LINE_BYTES, MAX_SSE_EVENT_BYTES)
    }
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_limits(max_line_bytes: usize, max_event_bytes: usize) -> Self {
        Self {
            line_buf: Vec::new(),
            cur_event: None,
            cur_data_lines: Vec::new(),
            cur_data_bytes: 0,
            max_line_bytes: max_line_bytes.max(64),
            max_event_bytes: max_event_bytes.max(64),
        }
    }

    pub fn push_bytes(&mut self, chunk: &[u8]) -> Result<Vec<SseEvent>, String> {
        if !chunk.contains(&b'\n')
            && self.line_buf.len().saturating_add(chunk.len()) > self.max_line_bytes
        {
            self.reset_buffers();
            return Err(format!(
                "SSE 单行字节数超出安全上限 ({} bytes)",
                self.max_line_bytes
            ));
        }

        self.line_buf.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(nl_pos) = self.line_buf.iter().position(|&b| b == b'\n') {
            if nl_pos > self.max_line_bytes {
                self.reset_buffers();
                return Err(format!(
                    "SSE 单行字节数超出安全上限 ({} bytes)",
                    self.max_line_bytes
                ));
            }
            let mut raw_line: Vec<u8> = self.line_buf.drain(..=nl_pos).collect();
            if raw_line.last() == Some(&b'\n') {
                raw_line.pop();
            }
            if raw_line.last() == Some(&b'\r') {
                raw_line.pop();
            }
            let line = std::str::from_utf8(&raw_line)
                .map_err(|err| format!("SSE 响应包含无效 UTF-8 字节序列：{err}"))?;
            if let Some(ev) = self.process_line(line)? {
                events.push(ev);
            }
        }

        if self.line_buf.len() > self.max_line_bytes {
            self.reset_buffers();
            return Err(format!(
                "SSE 单行字节数超出安全上限 ({} bytes)",
                self.max_line_bytes
            ));
        }

        Ok(events)
    }

    pub fn finish(&mut self) -> Result<Vec<SseEvent>, String> {
        let mut events = Vec::new();
        if !self.line_buf.is_empty() {
            if self.line_buf.len() > self.max_line_bytes {
                self.reset_buffers();
                return Err(format!(
                    "SSE 末尾残留单行超出安全上限 ({} bytes)",
                    self.max_line_bytes
                ));
            }
            let mut raw_line = std::mem::take(&mut self.line_buf);
            if raw_line.last() == Some(&b'\r') {
                raw_line.pop();
            }
            let line = std::str::from_utf8(&raw_line)
                .map_err(|err| format!("SSE 末尾残留无效 UTF-8 字节序列：{err}"))?;
            if let Some(ev) = self.process_line(line)? {
                events.push(ev);
            }
        }
        if let Some(ev) = self.flush_pending() {
            events.push(ev);
        }
        Ok(events)
    }

    fn process_line(&mut self, line: &str) -> Result<Option<SseEvent>, String> {
        if line.is_empty() {
            return Ok(self.flush_pending());
        }
        if line.starts_with(':') {
            return Ok(None);
        }
        let (field, raw_value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => {
                if raw_value.len() > 1024 {
                    self.reset_buffers();
                    return Err("SSE 事件名长度超出限制".into());
                }
                self.cur_event = Some(raw_value.to_string());
                Ok(None)
            }
            "data" => {
                let next_bytes = self
                    .cur_data_bytes
                    .saturating_add(raw_value.len())
                    .saturating_add(usize::from(!self.cur_data_lines.is_empty()));
                if next_bytes > self.max_event_bytes {
                    self.reset_buffers();
                    return Err(format!(
                        "SSE 单事件数据超出安全上限 ({} bytes)",
                        self.max_event_bytes
                    ));
                }
                self.cur_data_bytes = next_bytes;
                self.cur_data_lines.push(raw_value.to_string());
                Ok(None)
            }
            _ => Ok(None),
        }
    }

    fn flush_pending(&mut self) -> Option<SseEvent> {
        if self.cur_event.is_none() && self.cur_data_lines.is_empty() {
            return None;
        }
        let event = self.cur_event.take();
        let data = std::mem::take(&mut self.cur_data_lines).join("\n");
        self.cur_data_bytes = 0;
        Some(SseEvent { event, data })
    }

    fn reset_buffers(&mut self) {
        self.line_buf.clear();
        self.cur_event = None;
        self.cur_data_lines.clear();
        self.cur_data_bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_multibyte_chinese_across_byte_chunks_decodes_cleanly() {
        let payload = "event: message\ndata: {\"delta\":\"中文流式证书测试\"}\n\n";
        let bytes = payload.as_bytes();
        let mut parser = SseParser::new();
        let mut collected = Vec::new();
        for &b in bytes {
            collected.extend(parser.push_bytes(&[b]).unwrap());
        }
        collected.extend(parser.finish().unwrap());
        assert_eq!(collected.len(), 1);
        assert_eq!(collected[0].event.as_deref(), Some("message"));
        assert_eq!(collected[0].data, "{\"delta\":\"中文流式证书测试\"}");
        assert!(!collected[0].data.contains('\u{FFFD}'));
    }

    #[test]
    fn oversized_sse_line_and_event_are_rejected() {
        let mut parser = SseParser::with_limits(128, 200);
        let huge_line = vec![b'a'; 256];
        let err = parser.push_bytes(&huge_line).unwrap_err();
        assert!(err.contains("SSE 单行字节数超出安全上限"));

        let mut parser2 = SseParser::with_limits(128, 150);
        let d1 = format!("data: {}\n", "x".repeat(90));
        let d2 = format!("data: {}\n\n", "y".repeat(90));
        assert!(parser2.push_bytes(d1.as_bytes()).is_ok());
        let err2 = parser2.push_bytes(d2.as_bytes()).unwrap_err();
        assert!(err2.contains("SSE 单事件数据超出安全上限"));
    }
}
