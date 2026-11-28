use crate::tools::{PreparedAction, ToolCallRequest, ToolExecutionOutput, ToolSpec};
use crate::wait_turn_cancelled;
use reqwest::header::{ACCEPT, CONTENT_TYPE, LOCATION};
use reqwest::Url;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use sudex_protocol::OperationState;
use tokio::sync::watch;

pub const MAX_WEB_FETCH_BYTES: usize = 2 * 1024 * 1024;
pub const DEFAULT_MAX_EXTRACT_CHARS: usize = 24_000;
pub const MAX_REDIRECT_HOPS: usize = 3;

#[derive(Debug, Clone)]
pub struct ValidatedWebFetchTarget {
    pub url: Url,
    pub host_lower: String,
    pub port: u16,
    pub max_chars: usize,
}

pub fn web_fetch_spec() -> ToolSpec {
    ToolSpec {
        name: "web_fetch".into(),
        description: "受控只读拉取指定公网 HTTPS 技术文档或网页并自动提炼为紧凑 Markdown（内置 SSRF 私网/元数据地址硬拦截、DNS 绑定防重绑定与按域名内联授权；不对本地磁盘做任何写入，规划只读模式与常规模式均可用）。".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "要只读查阅的公网 HTTPS 网页地址（仅限 https://，禁止 localhost 与私网地址）"
                },
                "max_chars": {
                    "type": "integer",
                    "minimum": 1000,
                    "maximum": 80000,
                    "description": "提取后的最大字符数上限（默认 24000，超出部分可通过 tool_output_read 分段读取）"
                }
            },
            "required": ["url"]
        }),
    }
}

pub fn is_public_global_ipv4(v4: Ipv4Addr) -> bool {
    let octets = v4.octets();
    if octets[0] == 0 {
        return false; // 0.0.0.0/8 ("this" network / unspecified)
    }
    if v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_broadcast() || v4.is_multicast() {
        return false;
    }
    // Carrier-Grade NAT: 100.64.0.0/10
    if octets[0] == 100 && (octets[1] & 0b1100_0000) == 64 {
        return false;
    }
    // IETF Protocol Assignments: 192.0.0.0/24
    if octets[0] == 192 && octets[1] == 0 && octets[2] == 0 {
        return false;
    }
    // TEST-NET-1 (192.0.2.0/24), TEST-NET-2 (198.51.100.0/24), TEST-NET-3 (203.0.113.0/24)
    if (octets[0] == 192 && octets[1] == 0 && octets[2] == 2)
        || (octets[0] == 198 && octets[1] == 51 && octets[2] == 100)
        || (octets[0] == 203 && octets[1] == 0 && octets[2] == 113)
    {
        return false;
    }
    // Network Interconnect Device Benchmark Testing: 198.18.0.0/15
    if octets[0] == 198 && (octets[1] & 0xfe) == 18 {
        return false;
    }
    // Reserved for future use: 240.0.0.0/4
    if octets[0] >= 240 {
        return false;
    }
    true
}

pub fn is_public_global_ipv6(v6: Ipv6Addr) -> bool {
    if v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() {
        return false;
    }
    let segs = v6.segments();
    // IPv4-mapped (`::ffff:a.b.c.d`) or IPv4-compatible (`::a.b.c.d`)
    if segs[0..5] == [0, 0, 0, 0, 0] && (segs[5] == 0xffff || segs[5] == 0) {
        let embedded = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_public_global_ipv4(embedded);
    }
    // Unique Local Address (fc00::/7)
    if (segs[0] & 0xfe00) == 0xfc00 {
        return false;
    }
    // Link-Local Unicast (fe80::/10)
    if (segs[0] & 0xffc0) == 0xfe80 {
        return false;
    }
    // Documentation prefix (2001:db8::/32)
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return false;
    }
    true
}

pub fn is_public_global_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_global_ipv4(v4),
        IpAddr::V6(v6) => is_public_global_ipv6(v6),
    }
}

pub fn validate_web_fetch_url(
    raw_url: &str,
    max_chars: usize,
    allow_loopback_http_for_tests: bool,
) -> Result<ValidatedWebFetchTarget, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("web_fetch 缺少非空 URL 参数".into());
    }
    let mut parsed = Url::parse(trimmed).map_err(|e| format!("无效的 URL 格式：{e}"))?;
    parsed.set_fragment(None);

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("安全拦截：禁止在 web_fetch URL 中携带用户名或凭据信息".into());
    }

    let raw_host = parsed
        .host_str()
        .ok_or_else(|| "URL 缺少有效主机名".to_string())?;
    let host_lower = raw_host
        .trim_matches(|c| c == '[' || c == ']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host_lower.is_empty() {
        return Err("URL 主机名不能为空".into());
    }

    let is_test_loopback = allow_loopback_http_for_tests
        && (host_lower == "127.0.0.1" || host_lower == "localhost");

    match parsed.scheme() {
        "https" => {}
        "http" if is_test_loopback => {}
        other => {
            return Err(format!(
                "安全拦截：web_fetch 仅允许访问公网 `https://` 地址（已拒绝 `{other}://`）"
            ));
        }
    }

    if !is_test_loopback {
        if host_lower == "localhost"
            || host_lower.ends_with(".localhost")
            || host_lower.ends_with(".local")
            || host_lower.ends_with(".internal")
            || host_lower.ends_with(".home.arpa")
            || host_lower.ends_with(".lan")
        {
            return Err(format!(
                "SSRF 安全拦截：禁止通过 web_fetch 访问本机或内网保留域名 (`{host_lower}`)"
            ));
        }

        if let Ok(ip_lit) = host_lower.parse::<IpAddr>() {
            if !is_public_global_ip(ip_lit) {
                return Err(format!(
                    "SSRF 安全拦截：禁止访问回环、私网、链路本地或云元数据 IP 地址 (`{ip_lit}`)"
                ));
            }
        } else if !host_lower.contains('.') {
            return Err(format!(
                "SSRF 安全拦截：禁止访问无顶级域的单标签内网主机名 (`{host_lower}`)"
            ));
        }
    }

    let port = parsed
        .port_or_known_default()
        .ok_or_else(|| "无法解析目标端口".to_string())?;

    Ok(ValidatedWebFetchTarget {
        url: parsed,
        host_lower,
        port,
        max_chars: max_chars.clamp(1_000, 80_000),
    })
}

pub fn prepare_builtin_web_fetch(
    call: &ToolCallRequest,
    allow_loopback_http_for_tests: bool,
) -> Result<PreparedAction, String> {
    let raw_url = call
        .arguments
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "web_fetch 缺少必填参数 url".to_string())?;
    let max_chars = call
        .arguments
        .get("max_chars")
        .or_else(|| call.arguments.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_MAX_EXTRACT_CHARS);

    let validated = validate_web_fetch_url(raw_url, max_chars, allow_loopback_http_for_tests)?;
    let clean_url_str = validated.url.as_str().to_string();

    let mut hasher = Sha256::new();
    hasher.update(b"web_fetch\n");
    hasher.update(clean_url_str.as_bytes());
    let digest: String = hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();

    let display_url: String = clean_url_str.chars().take(72).collect();
    let target_label = if clean_url_str.chars().count() > 72 {
        format!("{display_url}…")
    } else {
        display_url
    };

    Ok(PreparedAction {
        verb: "查阅网页".into(),
        target_label,
        detail: Some(format!("域名 {} · 只读提取 Markdown", validated.host_lower)),
        requires_approval: true,
        approval_category: Some(format!("web_fetch:{}", validated.host_lower)),
        approval_title: Some(format!("确认只读访问外部站点 {}", validated.host_lower)),
        approval_steps: vec![
            format!("目标地址：{clean_url_str}"),
            format!(
                "安全隔离：仅发起无 Cookie/无代理的只读 GET 请求（上限 2 MiB），自动校验全部 DNS 解析 IP 为公网地址"
            ),
            format!(
                "会话放行范围：选择「本会话允许」仅对域名 `{}` 生效，访问其他新域名仍会提示确认",
                validated.host_lower
            ),
        ],
        plan_digest: Some(digest),
        diff_preview: Some(format!(
            "# 只读网页查阅 (GET)\nURL: {clean_url_str}\n域名授权范围: web_fetch:{}\n提取上限: {} 字符",
            validated.host_lower, validated.max_chars
        )),
    })
}

pub async fn execute_builtin_web_fetch<F>(
    call: &ToolCallRequest,
    allow_loopback_http_for_tests: bool,
    is_domain_approved: F,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<ToolExecutionOutput, String>
where
    F: Fn(&str) -> bool,
{
    let raw_url = call
        .arguments
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "web_fetch 缺少必填参数 url".to_string())?;
    let max_chars = call
        .arguments
        .get("max_chars")
        .or_else(|| call.arguments.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_MAX_EXTRACT_CHARS);

    let initial = validate_web_fetch_url(raw_url, max_chars, allow_loopback_http_for_tests)?;
    let initial_host = initial.host_lower.clone();
    let mut current = initial;

    for hop in 0..=MAX_REDIRECT_HOPS {
        if *cancel_rx.borrow() {
            return Err("用户已停止，网页查阅已中断".into());
        }

        let is_test_loopback = allow_loopback_http_for_tests
            && (current.host_lower == "127.0.0.1" || current.host_lower == "localhost");

        // Resolve DNS and verify EVERY returned address is a global public IP (anti-rebinding!)
        let lookup_target = format!("{}:{}", current.host_lower, current.port);
        let resolved_addrs: Vec<SocketAddr> = tokio::select! {
            _ = wait_turn_cancelled(cancel_rx) => {
                return Err("用户已停止，DNS 解析已中断".into());
            }
            res = tokio::net::lookup_host(&lookup_target) => {
                res.map_err(|e| format!("解析域名 `{}` 失败：{e}", current.host_lower))?.collect()
            }
        };

        if resolved_addrs.is_empty() {
            return Err(format!("域名 `{}` 未返回任何可用 IP 地址", current.host_lower));
        }

        if !is_test_loopback {
            for sa in &resolved_addrs {
                if !is_public_global_ip(sa.ip()) {
                    return Err(format!(
                        "SSRF 安全拦截：域名 `{}` 解析到了非公网地址 `{}`，已拒绝连接",
                        current.host_lower,
                        sa.ip()
                    ));
                }
            }
        }

        // Pin exact validated socket addresses into a dedicated proxy-free, cookie-free client
        let mut builder = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20))
            .user_agent("SuDex-WebFetch/0.2");

        if current.host_lower.parse::<IpAddr>().is_err() {
            builder = builder.resolve_to_addrs(&current.host_lower, &resolved_addrs);
        }

        let client = builder
            .build()
            .map_err(|e| format!("构建受限网页抓取客户端失败：{e}"))?;

        let send_fut = client
            .get(current.url.clone())
            .header(
                ACCEPT,
                "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, text/plain;q=0.8, application/json;q=0.7",
            )
            .send();

        let mut resp = tokio::select! {
            _ = wait_turn_cancelled(cancel_rx) => {
                return Err("用户已停止，网页请求已中断".into());
            }
            r = send_fut => {
                r.map_err(|e| format!("请求 `{}` 失败：{e}", current.url))?
            }
        };

        let status = resp.status();
        if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            if hop == MAX_REDIRECT_HOPS {
                return Err(format!(
                    "网页重定向次数超过上限（最多 {MAX_REDIRECT_HOPS} 次）"
                ));
            }
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| format!("HTTP {} 重定向缺少 Location 响应头", status.as_u16()))?;
            let next_url = current
                .url
                .join(loc)
                .map_err(|e| format!("解析重定向地址 `{loc}` 失败：{e}"))?;
            let next_validated = validate_web_fetch_url(
                next_url.as_str(),
                current.max_chars,
                allow_loopback_http_for_tests,
            )?;

            if next_validated.host_lower != initial_host
                && !is_domain_approved(&next_validated.host_lower)
            {
                return Err(format!(
                    "安全拦截：网页从 `{initial_host}` 跨域重定向至尚未授权的外部域名 `{}`（目标 URL：`{}`），请直接对新域名发起查阅以完成确认",
                    next_validated.host_lower,
                    next_validated.url
                ));
            }
            current = next_validated;
            continue;
        }

        if !status.is_success() {
            return Err(format!(
                "网页返回非成功状态码 HTTP {} ({})",
                status.as_u16(),
                current.url
            ));
        }

        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("text/html")
            .to_ascii_lowercase();
        let mime = content_type
            .split(';')
            .next()
            .unwrap_or("text/html")
            .trim()
            .to_string();

        if mime.starts_with("image/")
            || mime.starts_with("audio/")
            || mime.starts_with("video/")
            || matches!(
                mime.as_str(),
                "application/octet-stream"
                    | "application/pdf"
                    | "application/zip"
                    | "application/gzip"
                    | "application/wasm"
            )
        {
            return Err(format!(
                "安全拒绝：目标资源 Content-Type 为非文本类型 (`{mime}`)，web_fetch 仅支持 HTML/Markdown/纯文本/JSON 文档"
            ));
        }

        if let Some(len) = resp.content_length() {
            if len > MAX_WEB_FETCH_BYTES as u64 {
                return Err(format!(
                    "目标网页体积 ({len} bytes) 超出 2 MiB 安全下载上限"
                ));
            }
        }

        let mut body_bytes = Vec::with_capacity(32 * 1024);
        let mut hit_byte_cap = false;
        loop {
            let chunk_opt = tokio::select! {
                _ = wait_turn_cancelled(cancel_rx) => {
                    return Err("用户已停止，网页流读取已中断".into());
                }
                c = resp.chunk() => {
                    c.map_err(|e| format!("读取网页响应体失败：{e}"))?
                }
            };
            let Some(chunk) = chunk_opt else {
                break;
            };
            let remain = MAX_WEB_FETCH_BYTES.saturating_sub(body_bytes.len());
            if chunk.len() > remain {
                body_bytes.extend_from_slice(&chunk[..remain]);
                hit_byte_cap = true;
                break;
            }
            body_bytes.extend_from_slice(&chunk);
        }

        if body_bytes.iter().take(4096).any(|&b| b == 0) {
            return Err("安全拒绝：响应包含二进制 NUL 字节，无法按文本文档提取".into());
        }

        let raw_text = String::from_utf8_lossy(&body_bytes);
        let (title_opt, extracted) = if mime.contains("html")
            || raw_text.trim_start().starts_with("<!DOCTYPE")
            || raw_text.trim_start().starts_with("<html")
        {
            html_to_compact_markdown(&raw_text)
        } else if mime == "application/json" || mime.ends_with("+json") {
            let formatted = serde_json::from_str::<Value>(&raw_text)
                .ok()
                .and_then(|v| serde_json::to_string_pretty(&v).ok())
                .unwrap_or_else(|| raw_text.into_owned());
            (None, format!("```json\n{formatted}\n```"))
        } else {
            (None, raw_text.replace("\r\n", "\n"))
        };

        let extracted_chars = extracted.chars().count();
        let (clipped_body, char_truncated) = if extracted_chars > current.max_chars {
            let head: String = extracted.chars().take(current.max_chars).collect();
            (head, true)
        } else {
            (extracted, false)
        };

        let mut header_lines = vec![format!("source_url: {}", current.url)];
        if let Some(ref title) = title_opt {
            header_lines.push(format!("title: {title}"));
        }
        header_lines.push(format!("content_type: {mime}"));
        header_lines.push("---".to_string());

        let mut final_output = format!("{}\n{}", header_lines.join("\n"), clipped_body.trim());
        if hit_byte_cap || char_truncated {
            final_output.push_str(&format!(
                "\n\n[截断提示：原始提取共 {extracted_chars} 字符，已按 {} 字符上限截断]",
                current.max_chars
            ));
        }

        let detail_title = title_opt
            .as_deref()
            .map(|t| format!("《{}》 · ", t.chars().take(28).collect::<String>()))
            .unwrap_or_default();

        return Ok(ToolExecutionOutput {
            operation_id: None,
            state: OperationState::Succeeded,
            output_text: final_output,
            detail: Some(format!(
                "{detail_title}{} 字符 ({})",
                clipped_body.chars().count(),
                current.host_lower
            )),
            diff_preview: None,
            exit_code: Some(0),
            artifact_ref: Some(current.url.to_string()),
        });
    }

    Err("网页重定向未收敛".into())
}

// ---------------------------------------------------------------------------
// Clean-Room Lightweight HTML -> Compact Markdown Extractor
// ---------------------------------------------------------------------------

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let max_end = (i + 14).min(bytes.len());
            if let Some(rel_semi) = bytes[i + 1..max_end].iter().position(|&b| b == b';') {
                let entity = &input[i + 1..i + 1 + rel_semi];
                let decoded: Option<char> = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" | "#39" => Some('\''),
                    "nbsp" => Some(' '),
                    "mdash" => Some('—'),
                    "ndash" => Some('–'),
                    "hellip" => Some('…'),
                    "copy" => Some('©'),
                    "rarr" => Some('→'),
                    "larr" => Some('←'),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                    }
                    _ if entity.starts_with('#') => {
                        entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                    }
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i = i + 2 + rel_semi;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn extract_attr_value(tag_attrs: &str, attr_name: &str) -> Option<String> {
    let lower = tag_attrs.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let pos = lower.find(&needle)?;
    let after = tag_attrs[pos + needle.len()..].trim_start();
    if let Some(rest) = after.strip_prefix('"') {
        let end = rest.find('"')?;
        Some(decode_html_entities(&rest[..end]))
    } else if let Some(rest) = after.strip_prefix('\'') {
        let end = rest.find('\'')?;
        Some(decode_html_entities(&rest[..end]))
    } else {
        let end = after
            .find(|c: char| c.is_whitespace() || c == '>')
            .unwrap_or(after.len());
        Some(decode_html_entities(&after[..end]))
    }
}

pub fn html_to_compact_markdown(html: &str) -> (Option<String>, String) {
    let mut out = String::with_capacity(html.len() / 2);
    let mut title_buf = String::new();
    let mut in_title = false;
    let mut skip_tag: Option<&'static str> = None;
    let mut in_pre = false;
    let mut pre_fence_header_end: Option<usize> = None;
    let mut in_inline_code = false;
    let mut pending_href: Option<String> = None;
    let mut link_text_start: Option<usize> = None;
    let mut in_table_row = false;
    let mut row_cells: Vec<String> = Vec::new();
    let mut cell_buf = String::new();
    let mut in_table_cell = false;
    let mut row_is_header = false;

    let push_newline = |buf: &mut String, count: usize| {
        let trailing_nls = buf
            .chars()
            .rev()
            .take_while(|&c| c == '\n')
            .count();
        for _ in trailing_nls..count {
            buf.push('\n');
        }
    };

    let mut i = 0usize;
    let len = html.len();

    while i < len {
        // HTML comment `<!-- ... -->`
        if html[i..].starts_with("<!--") {
            if let Some(end_c) = html[i + 4..].find("-->") {
                i += 4 + end_c + 3;
                continue;
            } else {
                break;
            }
        }

        if html.as_bytes()[i] == b'<' {
            if let Some(rel_gt) = html[i + 1..].find('>') {
                let inside = html[i + 1..i + 1 + rel_gt].trim();
                i += rel_gt + 2;

                if inside.starts_with('!') || inside.starts_with('?') {
                    continue;
                }
                let is_closing = inside.starts_with('/');
                let body = if is_closing {
                    inside[1..].trim()
                } else {
                    inside.trim_end_matches('/').trim()
                };
                let (raw_tag, raw_attrs) = match body.find(|c: char| c.is_whitespace()) {
                    Some(sp) => (&body[..sp], &body[sp..]),
                    None => (body, ""),
                };
                let tag = raw_tag.to_ascii_lowercase();

                if let Some(skipped) = skip_tag {
                    if is_closing && tag == skipped {
                        skip_tag = None;
                    }
                    continue;
                }

                if !is_closing {
                    match tag.as_str() {
                        "script" => {
                            skip_tag = Some("script");
                            continue;
                        }
                        "style" => {
                            skip_tag = Some("style");
                            continue;
                        }
                        "noscript" => {
                            skip_tag = Some("noscript");
                            continue;
                        }
                        "svg" => {
                            skip_tag = Some("svg");
                            continue;
                        }
                        "nav" => {
                            skip_tag = Some("nav");
                            continue;
                        }
                        "footer" => {
                            skip_tag = Some("footer");
                            continue;
                        }
                        "iframe" => {
                            skip_tag = Some("iframe");
                            continue;
                        }
                        "title" => {
                            in_title = true;
                            continue;
                        }
                        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                            let lvl = tag[1..].parse::<usize>().unwrap_or(2).clamp(1, 6);
                            push_newline(&mut out, 2);
                            out.push_str(&"#".repeat(lvl));
                            out.push(' ');
                        }
                        "p" | "div" | "section" | "article" | "main" | "header" => {
                            if !in_pre && !in_table_cell {
                                push_newline(&mut out, 2);
                            }
                        }
                        "br" => {
                            if in_table_cell {
                                cell_buf.push(' ');
                            } else {
                                out.push('\n');
                            }
                        }
                        "hr" => {
                            push_newline(&mut out, 2);
                            out.push_str("---\n\n");
                        }
                        "li" => {
                            push_newline(&mut out, 1);
                            out.push_str("- ");
                        }
                        "blockquote" => {
                            push_newline(&mut out, 2);
                            out.push_str("> ");
                        }
                        "pre" => {
                            in_pre = true;
                            let lang = extract_attr_value(raw_attrs, "class")
                                .and_then(|cls| {
                                    cls.split_whitespace().find_map(|tok| {
                                        tok.strip_prefix("language-")
                                            .or_else(|| tok.strip_prefix("lang-"))
                                            .map(str::to_string)
                                    })
                                })
                                .unwrap_or_default();
                            push_newline(&mut out, 2);
                            out.push_str("```");
                            out.push_str(&lang);
                            out.push('\n');
                            pre_fence_header_end = lang.is_empty().then_some(out.len());
                        }
                        "code" => {
                            if in_pre {
                                if let Some(fence_end) = pre_fence_header_end.take() {
                                    if out.len() >= fence_end && out[fence_end..].trim().is_empty()
                                    {
                                        if let Some(lang) = extract_attr_value(raw_attrs, "class")
                                            .and_then(|cls| {
                                                cls.split_whitespace().find_map(|tok| {
                                                    tok.strip_prefix("language-")
                                                        .or_else(|| tok.strip_prefix("lang-"))
                                                        .map(str::to_string)
                                                })
                                            })
                                        {
                                            out.truncate(fence_end - 1);
                                            out.push_str(&lang);
                                            out.push('\n');
                                        }
                                    }
                                }
                            } else if !in_inline_code {
                                in_inline_code = true;
                                if in_table_cell {
                                    cell_buf.push('`');
                                } else {
                                    out.push('`');
                                }
                            }
                        }
                        "strong" | "b" => {
                            if !in_pre {
                                if in_table_cell {
                                    cell_buf.push_str("**");
                                } else {
                                    out.push_str("**");
                                }
                            }
                        }
                        "a" => {
                            if !in_pre && !in_table_cell {
                                if let Some(href) = extract_attr_value(raw_attrs, "href") {
                                    let h = href.trim();
                                    if h.starts_with("https://")
                                        || h.starts_with("http://")
                                        || h.starts_with('/')
                                    {
                                        out.push('[');
                                        link_text_start = Some(out.len());
                                        pending_href = Some(h.to_string());
                                    }
                                }
                            }
                        }
                        "tr" => {
                            in_table_row = true;
                            row_cells.clear();
                            row_is_header = false;
                        }
                        "th" | "td" if in_table_row => {
                            in_table_cell = true;
                            cell_buf.clear();
                            if tag == "th" {
                                row_is_header = true;
                            }
                        }
                        _ => {}
                    }
                } else {
                    match tag.as_str() {
                        "title" => {
                            in_title = false;
                        }
                        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "p" | "blockquote" => {
                            if !in_pre && !in_table_cell {
                                push_newline(&mut out, 2);
                            }
                        }
                        "li" => {
                            if !in_pre && !in_table_cell {
                                push_newline(&mut out, 1);
                            }
                        }
                        "pre" => {
                            if in_pre {
                                in_pre = false;
                                pre_fence_header_end = None;
                                if !out.ends_with('\n') {
                                    out.push('\n');
                                }
                                out.push_str("```\n\n");
                            }
                        }
                        "code" => {
                            if !in_pre && in_inline_code {
                                in_inline_code = false;
                                if in_table_cell {
                                    cell_buf.push('`');
                                } else {
                                    out.push('`');
                                }
                            }
                        }
                        "strong" | "b" => {
                            if !in_pre {
                                if in_table_cell {
                                    cell_buf.push_str("**");
                                } else {
                                    out.push_str("**");
                                }
                            }
                        }
                        "a" => {
                            if let (Some(href), Some(start_pos)) =
                                (pending_href.take(), link_text_start.take())
                            {
                                let label = out[start_pos..].trim().to_string();
                                if label.is_empty() {
                                    out.truncate(start_pos.saturating_sub(1));
                                } else {
                                    out.push_str("](");
                                    out.push_str(&href);
                                    out.push(')');
                                }
                            }
                        }
                        "th" | "td" if in_table_cell => {
                            in_table_cell = false;
                            let cleaned = cell_buf
                                .split_whitespace()
                                .collect::<Vec<_>>()
                                .join(" ")
                                .replace('|', "\\|");
                            row_cells.push(cleaned);
                        }
                        "tr" if in_table_row => {
                            in_table_row = false;
                            if !row_cells.is_empty() && row_cells.iter().any(|c| !c.is_empty()) {
                                push_newline(&mut out, 1);
                                out.push_str("| ");
                                out.push_str(&row_cells.join(" | "));
                                out.push_str(" |\n");
                                if row_is_header {
                                    out.push_str("| ");
                                    out.push_str(
                                        &row_cells
                                            .iter()
                                            .map(|_| "---")
                                            .collect::<Vec<_>>()
                                            .join(" | "),
                                    );
                                    out.push_str(" |\n");
                                }
                            }
                        }
                        "table" => {
                            push_newline(&mut out, 2);
                        }
                        _ => {}
                    }
                }
                continue;
            }
        }

        let next_lt = html[i..].find('<').map(|off| i + off).unwrap_or(len);
        let text_slice = &html[i..next_lt];
        i = next_lt;

        if skip_tag.is_some() {
            continue;
        }

        let decoded = decode_html_entities(text_slice);
        if in_title {
            title_buf.push_str(&decoded);
            continue;
        }
        if in_pre {
            out.push_str(&decoded.replace("\r\n", "\n"));
            continue;
        }
        if in_table_cell {
            cell_buf.push_str(&decoded);
            continue;
        }

        // Collapse runs of whitespace in flow text while keeping word separation
        let mut prev_space = out
            .chars()
            .last()
            .is_some_and(|c| c == ' ' || c == '\n' || c == '[');
        for ch in decoded.chars() {
            if ch.is_whitespace() {
                if !prev_space {
                    out.push(' ');
                    prev_space = true;
                }
            } else {
                out.push(ch);
                prev_space = false;
            }
        }
    }

    // Final cleanup: trim trailing spaces per line and cap consecutive blank lines at 2
    let mut cleaned_lines: Vec<String> = Vec::new();
    let mut blank_run = 0usize;
    let mut inside_fence = false;
    for raw_line in out.lines() {
        if raw_line.trim_start().starts_with("```") {
            inside_fence = !inside_fence;
            blank_run = 0;
            cleaned_lines.push(raw_line.trim_end().to_string());
            continue;
        }
        if inside_fence {
            cleaned_lines.push(raw_line.to_string());
            continue;
        }
        let trimmed_end = raw_line.trim_end();
        if trimmed_end.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 1 && !cleaned_lines.is_empty() {
                cleaned_lines.push(String::new());
            }
        } else {
            blank_run = 0;
            cleaned_lines.push(trimmed_end.to_string());
        }
    }

    let clean_title = {
        let t = title_buf.split_whitespace().collect::<Vec<_>>().join(" ");
        (!t.is_empty()).then_some(t)
    };
    (clean_title, cleaned_lines.join("\n").trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssrf_validator_rejects_http_private_loopback_metadata_and_mapped_ipv6() {
        assert!(validate_web_fetch_url("http://example.com/docs", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://localhost/admin", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://api.internal/v1", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://intranet-host/v1", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://user:secret@example.com/", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://127.0.0.1/test", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://10.0.0.5/test", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://172.16.12.1/test", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://192.168.1.1/test", 10_000, false).is_err());
        assert!(
            validate_web_fetch_url("https://169.254.169.254/latest/meta-data/", 10_000, false)
                .is_err()
        );
        assert!(validate_web_fetch_url("https://100.64.1.1/cgnat", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://[::1]/loopback", 10_000, false).is_err());
        assert!(
            validate_web_fetch_url("https://[::ffff:127.0.0.1]/mapped", 10_000, false).is_err()
        );
        assert!(
            validate_web_fetch_url("https://[::ffff:169.254.169.254]/mapped", 10_000, false)
                .is_err()
        );
        assert!(validate_web_fetch_url("https://[fe80::1]/ll", 10_000, false).is_err());
        assert!(validate_web_fetch_url("https://[fc00::1]/ula", 10_000, false).is_err());

        let ok = validate_web_fetch_url(
            "https://doc.rust-lang.org/std/vec/struct.Vec.html#method.push",
            12_000,
            false,
        )
        .expect("public https docs URL should pass");
        assert_eq!(ok.host_lower, "doc.rust-lang.org");
        assert_eq!(ok.port, 443);
        assert!(!ok.url.as_str().contains("#method.push"));
    }

    #[test]
    fn html_extractor_strips_scripts_nav_and_preserves_headings_code_links_and_tables() {
        let html = r#"
        <!DOCTYPE html>
        <html>
          <head>
            <title>SuDex &amp; Rust API Guide</title>
            <style>body { color: red; }</style>
            <script>window.steal = "secret_script_token";</script>
          </head>
          <body>
            <nav><a href="/home">Nav Ignored</a></nav>
            <main>
              <h1>Getting Started</h1>
              <p>Use <code>apply_patch</code> and read <a href="https://example.com/spec">the spec</a>.</p>
              <pre><code class="language-rust">fn main() {
    println!("hello &lt;world&gt;");
}</code></pre>
              <table>
                <tr><th>Mode</th><th>Auto</th></tr>
                <tr><td>WorkspaceAuto</td><td>Yes</td></tr>
              </table>
            </main>
            <footer>Footer copyright noise</footer>
          </body>
        </html>
        "#;
        let (title, md) = html_to_compact_markdown(html);
        assert_eq!(title.as_deref(), Some("SuDex & Rust API Guide"));
        assert!(!md.contains("secret_script_token"));
        assert!(!md.contains("Nav Ignored"));
        assert!(!md.contains("Footer copyright noise"));
        assert!(md.contains("# Getting Started"));
        assert!(md.contains("`apply_patch`"));
        assert!(md.contains("[the spec](https://example.com/spec)"));
        assert!(md.contains("```rust\nfn main() {\n    println!(\"hello <world>\");\n}\n```"));
        assert!(md.contains("| Mode | Auto |"));
        assert!(md.contains("| WorkspaceAuto | Yes |"));
    }
}
