use super::{connection_arguments, identity_path, SshHost, SshSessions};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;

#[derive(Clone, Default)]
pub(super) struct Previews {
    tasks: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    completed: Arc<Mutex<VecDeque<CompletedPreview>>>,
}

impl Previews {
    pub fn cancel_all(&self) {
        if let Ok(mut completed) = self.completed.lock() {
            completed.clear();
        }
        if let Ok(tasks) = self.tasks.lock() {
            for cancel in tasks.values() {
                cancel.store(true, Ordering::Release);
            }
        }
    }
}

#[derive(Clone)]
struct CompletedPreview {
    request_id: String,
    sources: Vec<ConfigSource>,
    static_revision: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigPreview {
    request_id: String,
    input: String,
    arguments: Vec<String>,
    source: &'static str,
    client_version: String,
    resolved_at: u64,
    values: BTreeMap<String, Vec<String>>,
    sources: Vec<ConfigSource>,
    warnings: Vec<String>,
    overrides: BTreeMap<String, String>,
    override_reason: String,
    #[serde(skip)]
    static_revision: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct ConfigSource {
    path: String,
    sha256: String,
}

fn source_hash(path: &str, remaining: &mut usize) -> Result<String, String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(*remaining as u64 + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("无法核实 SSH 配置来源 {path}：{e}"))?;
    if bytes.len() > *remaining {
        return Err("SSH 配置来源超过 2 MiB 核实预算".into());
    }
    *remaining -= bytes.len();
    // Windows readconf uses CRT text mode. Match exactly its CRLF and EOF normalization.
    let mut normalized = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if cfg!(windows) && bytes[index] == 26 {
            break;
        }
        if cfg!(windows) && bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            index += 1;
        }
        normalized.push(bytes[index]);
        index += 1;
    }
    Ok(format!("{:x}", Sha256::digest(&normalized)))
}

fn sources_current(sources: &[ConfigSource]) -> bool {
    let mut remaining = 2 * 1024 * 1024;
    sources.iter().all(|source| {
        source_hash(&source.path, &mut remaining).is_ok_and(|hash| hash == source.sha256)
    })
}

#[tauri::command]
pub async fn ssh_config_preview_current(
    state: State<'_, SshSessions>,
    request_id: String,
) -> Result<bool, String> {
    let preview = state
        .previews
        .completed
        .lock()
        .map_err(|_| "SSH 配置预览状态不可用")?
        .iter()
        .find(|preview| preview.request_id == request_id)
        .cloned();
    let Some(preview) = preview else {
        return Ok(false);
    };
    tauri::async_runtime::spawn_blocking(move || {
        if !sources_current(&preview.sources) {
            return false;
        }
        preview.static_revision.is_none_or(|revision| {
            super::config::discover(super::home_directory().as_deref()).revision == revision
        })
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn ssh_cancel_config_preview(
    state: State<'_, SshSessions>,
    request_id: String,
) -> Result<(), String> {
    if let Some(cancel) = state
        .previews
        .tasks
        .lock()
        .map_err(|_| "SSH 配置解析状态不可用")?
        .get(&request_id)
    {
        cancel.store(true, Ordering::Release);
    }
    Ok(())
}

#[tauri::command]
pub async fn ssh_resolve_config(
    state: State<'_, SshSessions>,
    tools: State<'_, crate::tool_jobs::ToolJobs>,
    request_id: String,
    host: SshHost,
    common_key_path: Option<String>,
) -> Result<ConfigPreview, String> {
    if request_id.is_empty() || request_id.len() > 200 {
        return Err("SSH 配置解析请求标识无效".into());
    }
    let quota = tools.reserve_auxiliary()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let previews = state.previews.clone();
    {
        let mut tasks = previews
            .tasks
            .lock()
            .map_err(|_| "SSH 配置解析状态不可用")?;
        if tasks.len() >= 2 {
            return Err("最多同时执行两个 SSH 配置解析".into());
        }
        if tasks.contains_key(&request_id) {
            return Err("此 SSH 配置解析请求已在执行".into());
        }
        tasks.insert(request_id.clone(), cancel.clone());
    }
    let result_id = request_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _quota = quota;
        resolve(request_id, host, common_key_path, cancel)
    })
    .await;
    if let Ok(mut tasks) = previews.tasks.lock() {
        tasks.remove(&result_id);
    }
    let report = result.map_err(|error| format!("SSH 配置解析任务失败：{error}"))??;
    if let Ok(mut completed) = previews.completed.lock() {
        completed.push_back(CompletedPreview {
            request_id: report.request_id.clone(),
            sources: report.sources.clone(),
            static_revision: report.static_revision.clone(),
        });
        while completed.len() > 16 {
            completed.pop_front();
        }
    }
    Ok(report)
}

fn parse_values(text: &str) -> Result<BTreeMap<String, Vec<String>>, String> {
    let mut values = BTreeMap::<String, Vec<String>>::new();
    for line in text.lines() {
        let Some((name, value)) = line.split_once(' ') else {
            return Err("OpenSSH 配置报告格式无效".into());
        };
        if name.is_empty() || !name.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
            return Err("OpenSSH 配置报告字段无效".into());
        }
        values.entry(name.into()).or_default().push(value.into());
    }
    if !values.contains_key("hostname")
        || !values.contains_key("user")
        || !values.contains_key("port")
    {
        return Err("OpenSSH 配置报告不完整".into());
    }
    Ok(values)
}

#[cfg(windows)]
fn collect_report(
    records: Vec<super::trusted_status::Record>,
    text: &mut String,
    version: &mut String,
    complete: &mut bool,
    sources: &mut Vec<ConfigSource>,
) -> Result<(), String> {
    for record in records {
        match record.kind.as_str() {
            "source" => {
                let (hash, path) = record
                    .detail
                    .split_once('\t')
                    .ok_or("SSH 配置来源报告无效")?;
                if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                    return Err("SSH 配置来源报告无效".into());
                }
                if let Some(previous) = sources.iter().find(|source| source.path == path) {
                    if previous.sha256 != hash {
                        return Err("SSH 配置在解析期间发生变化，请重新解析".into());
                    }
                } else {
                    if sources.len() >= 128 {
                        return Err("SSH 配置来源数量超过预算".into());
                    }
                    sources.push(ConfigSource {
                        path: path.into(),
                        sha256: hash.into(),
                    });
                }
            }
            "version" => *version = record.detail,
            "config" => text.push_str(&record.detail),
            "config-end" => *complete = true,
            _ => return Err("SSH 配置解析收到意外报告".into()),
        }
    }
    Ok(())
}

#[cfg(windows)]
fn resolve(
    request_id: String,
    host: SshHost,
    common_key_path: Option<String>,
    cancel: Arc<AtomicBool>,
) -> Result<ConfigPreview, String> {
    use std::ffi::OsString;
    use std::io::Read;
    use std::thread;
    let identity = identity_path(&host, common_key_path.as_deref())?;
    let mut arguments: Vec<OsString> = vec!["-G".into(), "-tt".into()];
    let local_proxy = crate::ssh_local_proxy::ProxyCommand::prepare(host.uses_local_proxy())?;
    if let Some(proxy) = &local_proxy {
        arguments.extend(proxy.arguments());
    }
    if identity.is_none() { if let Some(path)=super::selected_config_file()? {arguments.extend(["-F".into(),path.into_os_string()]);} }
    arguments.extend(connection_arguments(&host, identity.as_deref())?);
    let directory = tempfile::Builder::new()
        .prefix("suterm-config-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    let binary = super::engine::prepare(directory.path())?;
    let mut report = super::trusted_status::Pipe::new()?;
    let mut environment: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter(|(name, _)| {
            !name
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("SUTERM_")
                && !matches!(
                    name.to_string_lossy().as_ref(),
                    "SSH_ASKPASS" | "SSH_ASKPASS_REQUIRE"
                )
        })
        .collect();
    environment.extend(
        report
            .environment()
            .into_iter()
            .map(|(name, value)| (name.into(), value.into())),
    );
    environment.sort_by_key(|(name, _)| name.to_string_lossy().to_ascii_uppercase());
    let (process, stdout, stderr) =
        crate::tool_jobs::process::NativeProcess::spawn(&binary, &arguments, &environment)
            .map_err(|e| format!("无法启动 SSH 配置解析：{e}"))?;
    let output_bytes = Arc::new(AtomicUsize::new(0));
    let drain = |mut file: std::fs::File, budget: Arc<AtomicUsize>| {
        thread::spawn(move || {
            let mut retained = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(count) = file.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                budget.fetch_add(count, Ordering::Release);
                let keep = count.min((16384usize).saturating_sub(retained.len()));
                retained.extend_from_slice(&buffer[..keep]);
            }
            String::from_utf8_lossy(&retained).into_owned()
        })
    };
    let output = drain(stdout, output_bytes.clone());
    let errors = drain(stderr, output_bytes.clone());
    let started = Instant::now();
    let mut text = String::new();
    let mut version = String::new();
    let mut complete = false;
    let mut sources = Vec::<ConfigSource>::new();
    let result = (|| {
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err("SSH 配置解析已取消".into());
            }
            if started.elapsed() > Duration::from_secs(15) {
                return Err("SSH 配置解析超过 15 秒，已结束所属进程".into());
            }
            if output_bytes.load(Ordering::Acquire) > 512 * 1024 {
                return Err("SSH 配置解析输出超过 512 KiB，已结束所属进程".into());
            }
            collect_report(
                report.poll(process.pid)?,
                &mut text,
                &mut version,
                &mut complete,
                &mut sources,
            )?;
            if let Some(code) = process.try_wait().map_err(|e| e.to_string())? {
                // The pipe remains readable after root exit. Its accepted client PID is pinned.
                collect_report(
                    report.drain_exited(process.pid)?,
                    &mut text,
                    &mut version,
                    &mut complete,
                    &mut sources,
                )?;
                if code != 0 {
                    return Err(format!("OpenSSH 配置解析失败，退出码 {code}"));
                }
                if !complete || version.is_empty() {
                    return Err("受管 OpenSSH 未完成私有配置报告".into());
                }
                return Ok(());
            }
            thread::sleep(Duration::from_millis(20));
        }
    })();
    process.terminate();
    let _ = process.wait_tree();
    let _ = output.join();
    let diagnostics = errors.join().unwrap_or_default();
    result.map_err(|error: String| {
        if diagnostics.trim().is_empty() {
            error
        } else {
            format!("{error}\n{}", diagnostics.trim())
        }
    })?;
    if cancel.load(Ordering::Acquire) {
        return Err("SSH 配置解析已取消".into());
    }
    if !sources_current(&sources) {
        return Err("SSH 配置在解析期间发生变化，请重新解析".into());
    }
    let values = parse_values(&text)?;
    let mut warnings = Vec::new();
    if values
        .get("controlmaster")
        .is_some_and(|v| v.iter().any(|s| s != "false" && s != "no"))
        || values
            .get("controlpath")
            .is_some_and(|v| v.iter().any(|s| s != "none"))
        || values
            .get("controlpersist")
            .is_some_and(|v| v.iter().any(|s| s != "0" && s != "no"))
    {
        warnings.push("SuTerm 使用内部共享连接代理，本次覆盖标准 ControlMaster/ControlPath/ControlPersist。外部命令行互通留待后续。".into());
    }
    let mut overrides = BTreeMap::from([("controlmaster".into(), "no".into()), ("controlpath".into(), "none".into()), ("controlpersist".into(), "no".into())]);
    if host.direct_route() {
        overrides.insert("proxycommand".into(), "none".into());
        overrides.insert("proxyjump".into(), "none".into());
    } else if local_proxy.is_some() {
        overrides.insert("proxycommand".into(), format!("SOCKS5 {}", crate::ssh_local_proxy::ENDPOINT));
        overrides.insert("proxyusefdpass".into(), "no".into());
        warnings.push("已启用本地 SOCKS5 代理，覆盖 SSH config 中的 ProxyJump 和 ProxyCommand。".into());
    }
    Ok(ConfigPreview {
        request_id,
        input: host
            .ssh_alias
            .clone()
            .filter(|_| identity.is_none())
            .unwrap_or(host.address),
        arguments: arguments
            .iter()
            .map(|arg| arg.to_string_lossy().into_owned())
            .collect(),
        source: "managed-openssh-effective-config",
        client_version: version,
        resolved_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        values,
        sources,
        warnings,
        overrides,
        override_reason: "SuTerm 内部终端与工具通过受管 OpenSSH broker 共享连接".into(),
        static_revision: identity
            .is_none()
            .then(|| super::config::discover(super::home_directory().as_deref()).revision),
    })
}

#[cfg(not(windows))]
fn resolve(
    _: String,
    _: SshHost,
    _: Option<String>,
    _: Arc<AtomicBool>,
) -> Result<ConfigPreview, String> {
    Err("实际 SSH 配置解析需要 Windows 受管 OpenSSH 客户端".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn managed_process_reports_effective_config_without_user_config_or_network() {
        let directory = tempfile::tempdir().unwrap();
        let key = directory.path().join("synthetic-key");
        std::fs::write(&key, "-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic\n").unwrap();
        let host = SshHost {
            id: None,
            connection_generation: None,
            address: "127.0.0.1".into(),
            port: 2222,
            use_config_port: None,
            use_config_user: None,
            ssh_route: Some(super::super::SshRoute::Direct),
            use_local_proxy: false, batch_probe: false,
            user: "synthetic".into(),
            auth: Some("dedicated".into()),
            key_path: Some(key.to_string_lossy().into_owned()),
            ssh_alias: None,
        };
        let report = resolve(
            "private-config-fixture".into(),
            host,
            None,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap();
        assert_eq!(report.values["hostname"], ["127.0.0.1"]);
        assert_eq!(report.values["port"], ["2222"]);
        assert_eq!(report.values["user"], ["synthetic"]);
        assert!(report.arguments.iter().any(|argument| argument == "ProxyCommand=none"));
        assert!(report.arguments.iter().any(|argument| argument == "ProxyJump=none"));
        assert_eq!(report.overrides["proxycommand"], "none");
        assert_eq!(report.overrides["proxyjump"], "none");
        assert!(report.client_version.ends_with("+suterm-report-v1"));
        assert!(report.sources.is_empty());
    }

    #[test]
    fn changed_sources_invalidate_an_existing_preview() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("config");
        std::fs::write(&path, b"Host original\r\n").unwrap();
        let path = path.to_string_lossy().into_owned();
        let sources = vec![ConfigSource {
            sha256: source_hash(&path, &mut 4096).unwrap(),
            path: path.clone(),
        }];
        assert!(sources_current(&sources));
        std::fs::write(&path, b"Host changed\r\n").unwrap();
        assert!(!sources_current(&sources));
    }

    #[test]
    fn multiple_identities_and_spaces_are_preserved() {
        let values = parse_values("hostname host\nuser test\nport 22\nidentityfile C:/中文 path/a\nidentityfile ~/.ssh/b\n").unwrap();
        assert_eq!(values["identityfile"], ["C:/中文 path/a", "~/.ssh/b"]);
        assert!(parse_values("forged\nhostname host\n").is_err());
    }
}
