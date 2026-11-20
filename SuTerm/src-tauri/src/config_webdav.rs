use reqwest::{
    header::{self, HeaderMap},
    Client, Method, RequestBuilder, StatusCode, Url,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const FILE_LIMIT: usize = 3 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Credentials {
    username: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Endpoint {
    url: String,
    credentials: Option<Credentials>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Remote {
    Missing,
    Present { data: String, etag: Option<String> },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Precondition {
    Missing,
    Existing { etag: String },
}

fn parse_endpoint(endpoint: &str) -> Result<Url, String> {
    let invalid = || "请输入没有网址内口令、查询参数或片段的 HTTPS 备份文件地址。".to_string();
    if endpoint.len() > 2048
        || endpoint
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(invalid());
    }
    let url = Url::parse(endpoint).map_err(|_| invalid())?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().ends_with('/')
    {
        return Err(invalid());
    }
    Ok(url)
}

fn client(https_only: bool) -> Result<Client, String> {
    Client::builder()
        .https_only(https_only)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .min_tls_version(reqwest::tls::Version::TLS_1_2)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|_| "WebDAV 连接初始化失败。".into())
}

fn request(
    client: &Client,
    method: Method,
    url: Url,
    credentials: Option<Credentials>,
) -> Result<RequestBuilder, String> {
    let mut request = client
        .request(method, url)
        .header(header::ACCEPT, "application/json")
        .header(header::CACHE_CONTROL, "no-cache");
    if let Some(credentials) = credentials {
        if credentials.username.is_empty()
            || credentials.username.len() > 512
            || credentials.password.len() > 4096
            || credentials.username.contains(':')
            || credentials
                .username
                .chars()
                .chain(credentials.password.chars())
                .any(char::is_control)
        {
            return Err("WebDAV 登录资料无效。".into());
        }
        request = request.basic_auth(credentials.username, Some(credentials.password));
    }
    Ok(request)
}

fn strong_etag(value: &str) -> bool {
    value.len() <= 256
        && value
            .strip_prefix('"')
            .and_then(|value| value.strip_suffix('"'))
            .is_some_and(|opaque| {
                opaque
                    .bytes()
                    .all(|byte| byte == b'!' || (b'#'..=b'~').contains(&byte))
            })
}

fn read_etag(headers: &HeaderMap) -> Option<String> {
    let mut values = headers.get_all(header::ETAG).iter();
    let etag = values.next()?.to_str().ok()?;
    (values.next().is_none() && strong_etag(etag)).then(|| etag.to_owned())
}

fn status_error(status: StatusCode) -> String {
    match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            "WebDAV 拒绝访问，请核对账户权限。".into()
        }
        StatusCode::PRECONDITION_FAILED | StatusCode::PRECONDITION_REQUIRED => {
            "远端备份版本已变化或服务拒绝版本校验，请重新读取预览。".into()
        }
        StatusCode::CONFLICT => "WebDAV 无法写入此文件，请核对上级目录和文件位置。".into(),
        status if status.is_redirection() => {
            "WebDAV 返回重定向，请填写最终 HTTPS 文件网址。".into()
        }
        status => format!("WebDAV 返回 HTTP {}。", status.as_u16()),
    }
}

async fn fetch(request: RequestBuilder) -> Result<Remote, String> {
    let mut response = request
        .send()
        .await
        .map_err(|_| "无法读取 WebDAV 备份，请核对 HTTPS 连接。")?;
    match response.status() {
        StatusCode::NOT_FOUND => return Ok(Remote::Missing),
        StatusCode::OK => {}
        status => return Err(status_error(status)),
    }
    if response
        .content_length()
        .is_some_and(|n| n > FILE_LIMIT as u64)
    {
        return Err("远端备份超过 3 MiB。".into());
    }
    let etag = read_etag(response.headers());
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "远端备份读取未完成。")? {
        if chunk.len() > FILE_LIMIT - data.len() {
            return Err("远端备份超过 3 MiB。".into());
        }
        data.extend_from_slice(&chunk);
    }
    let data = String::from_utf8(data).map_err(|_| "远端备份不是 UTF-8 加密备份文件。")?;
    Ok(Remote::Present { data, etag })
}

fn encrypted_document(data: &str) -> bool {
    if data.len() > FILE_LIMIT {
        return false;
    }
    let Ok(serde_json::Value::Object(object)) = serde_json::from_str(data) else {
        return false;
    };
    let encoded = |name: &str, min: usize, max: usize| {
        object
            .get(name)
            .and_then(|value| value.as_str())
            .is_some_and(|text| {
                (min..=max).contains(&text.len())
                    && text.len().is_multiple_of(4)
                    && text
                        .trim_end_matches('=')
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
                    && text.len() - text.trim_end_matches('=').len() <= 2
            })
    };
    object.len() == 5
        && object.get("format").and_then(|value| value.as_str()) == Some("suterm.host-backup")
        && object.get("version").and_then(|value| value.as_u64()) == Some(1)
        && encoded("salt", 24, 24)
        && encoded("iv", 16, 16)
        && encoded("ciphertext", 24, FILE_LIMIT)
}

async fn publish(
    request: RequestBuilder,
    data: String,
    precondition: Precondition,
) -> Result<(), String> {
    if !encrypted_document(&data) {
        return Err("仅可发布 3 MiB 以内的 SuTerm 加密主机备份。".into());
    }
    let request = match precondition {
        Precondition::Missing => request.header(header::IF_NONE_MATCH, "*"),
        Precondition::Existing { etag } if strong_etag(&etag) => {
            request.header(header::IF_MATCH, etag)
        }
        Precondition::Existing { .. } => return Err("远端备份缺少可用于比较版本的强 ETag。".into()),
    };
    let response = request
        .header(header::CONTENT_TYPE, "application/json")
        .body(data)
        .send()
        .await
        .map_err(|_| "远端写入结果待核实，请重新读取预览。")?;
    match response.status() {
        StatusCode::OK | StatusCode::CREATED | StatusCode::NO_CONTENT => Ok(()),
        status => Err(status_error(status)),
    }
}

#[tauri::command]
pub async fn config_webdav_fetch(endpoint: Endpoint) -> Result<Remote, String> {
    let url = parse_endpoint(&endpoint.url)?;
    fetch(request(
        &client(true)?,
        Method::GET,
        url,
        endpoint.credentials,
    )?)
    .await
}

#[tauri::command]
pub async fn config_webdav_publish(
    endpoint: Endpoint,
    data: String,
    precondition: Precondition,
) -> Result<(), String> {
    let url = parse_endpoint(&endpoint.url)?;
    publish(
        request(&client(true)?, Method::PUT, url, endpoint.credentials)?,
        data,
        precondition,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
        thread::{self, JoinHandle},
    };

    const ENCRYPTED: &str = r#"{"format":"suterm.host-backup","version":1,"salt":"AAAAAAAAAAAAAAAAAAAAAA==","iv":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA=="}"#;

    fn serve(reply: String) -> (Url, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!(
            "http://{}/backup.json",
            listener.local_addr().unwrap()
        ))
        .unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut stream);
            let mut headers = String::new();
            let mut length = 0;
            loop {
                let mut line = String::new();
                assert_ne!(reader.read_line(&mut line).unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                headers.push_str(&line);
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let _ = stream.write_all(reply.as_bytes());
            headers.push_str("\r\n");
            headers.push_str(&String::from_utf8(body).unwrap());
            headers
        });
        (url, server)
    }

    #[test]
    fn endpoint_requires_https_file_without_ambient_credentials() {
        assert!(parse_endpoint("https://dav.example.test:8443/backup.json").is_ok());
        for invalid in [
            "http://127.0.0.1/backup.json",
            "https://dav.example.test/",
            "https://dav.example.test/folder/",
            "https://username:secret@dav.example.test/backup.json",
            "https://dav.example.test/file?token=secret",
            "https://dav.example.test/file#fragment",
            "https://dav.example.test/backup\r.json",
        ] {
            assert!(parse_endpoint(invalid).is_err());
        }
        assert!(strong_etag("\"remote-revision\""));
        for invalid in ["*", "W/\"weak\"", "\"a\",\"b\"", "\"a\r\n\""] {
            assert!(!strong_etag(invalid));
        }
    }

    #[test]
    fn fetches_one_document_and_exposes_only_a_single_strong_etag() {
        for (header, expected) in [
            ("ETag: \"revision\"\r\n", Some("\"revision\"")),
            ("ETag: W/\"weak\"\r\n", None),
            ("ETag: \"one\"\r\nETag: \"two\"\r\n", None),
        ] {
            let (url, server) = serve(format!("HTTP/1.1 200 OK\r\n{header}Content-Length: {}\r\nConnection: close\r\n\r\n{ENCRYPTED}", ENCRYPTED.len()));
            let remote = tauri::async_runtime::block_on(async {
                let request = request(
                    &client(false).unwrap(),
                    Method::GET,
                    url,
                    Some(Credentials {
                        username: "fixture".into(),
                        password: "fixture".into(),
                    }),
                )
                .unwrap();
                fetch(request).await.unwrap()
            });
            assert!(
                matches!(remote, Remote::Present { data, etag } if data == ENCRYPTED && etag.as_deref() == expected)
            );
            let received = server.join().unwrap();
            assert!(received.starts_with("GET /backup.json HTTP/1.1\r\n"));
            assert!(received
                .to_ascii_lowercase()
                .contains("authorization: basic "));
        }
    }

    #[test]
    fn publish_uses_create_or_update_precondition_and_reports_conflicts() {
        for (precondition, response, expected_header) in [
            (Precondition::Missing, "201 Created", "if-none-match: *"),
            (
                Precondition::Existing {
                    etag: "\"revision\"".into(),
                },
                "412 Precondition Failed",
                "if-match: \"revision\"",
            ),
        ] {
            let (url, server) = serve(format!(
                "HTTP/1.1 {response}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            ));
            let result = tauri::async_runtime::block_on(async {
                publish(
                    request(&client(false).unwrap(), Method::PUT, url, None).unwrap(),
                    ENCRYPTED.into(),
                    precondition,
                )
                .await
            });
            if response.starts_with("412") {
                assert!(result.unwrap_err().contains("版本已变化"));
            } else {
                result.unwrap();
            }
            let received = server.join().unwrap();
            assert!(received.starts_with("PUT /backup.json HTTP/1.1\r\n"));
            assert!(received.to_ascii_lowercase().contains(expected_header));
            assert!(received.ends_with(ENCRYPTED));
        }
        assert!(!encrypted_document(r#"{"plain":"unprotected"}"#));
        assert!(!encrypted_document(
            &ENCRYPTED.replace("AAAAAAAAAAAAAAAAAAAAAA==", "bad,encoding")
        ));
    }

    #[test]
    fn missing_redirect_and_size_bound_are_kept_distinct() {
        let unrelated = TcpListener::bind("127.0.0.1:0").unwrap();
        unrelated.set_nonblocking(true).unwrap();
        let replies = [
            "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".into(),
            format!("HTTP/1.1 302 Found\r\nLocation: http://{}/unrelated\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", unrelated.local_addr().unwrap()),
            format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", FILE_LIMIT + 1),
            format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{}\r\n0\r\n\r\n",
                FILE_LIMIT + 1, "a".repeat(FILE_LIMIT + 1)),
        ];
        for (index, reply) in replies.into_iter().enumerate() {
            let (url, server) = serve(reply);
            let result = tauri::async_runtime::block_on(async {
                fetch(request(&client(false).unwrap(), Method::GET, url, None).unwrap()).await
            });
            match index {
                0 => assert!(matches!(result, Ok(Remote::Missing))),
                1 => assert!(matches!(result, Err(message) if message.contains("重定向"))),
                _ => assert!(matches!(result, Err(message) if message.contains("超过 3 MiB"))),
            }
            server.join().unwrap();
        }
        assert_eq!(
            unrelated.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }
}
