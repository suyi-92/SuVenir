use super::{SavedSshPassword, SharedAuthPrompt, SharedTransportState};
use crate::{ssh::{self, SshHost}, tool_jobs::process::NativeProcess};
use serde::{Deserialize, Serialize};
use std::{collections::{HashMap, HashSet, VecDeque}, ffi::OsString, fs::File, io::{BufRead, BufReader, Read, Write}, net::{TcpListener, TcpStream},  sync::{atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering}, Arc, Condvar, Mutex, OnceLock, Weak}, thread, time::Duration};
use zeroize::Zeroizing;
#[path = "ssh_shared_pipe.rs"]
mod pipe;
#[path = "ssh_saved_passwords.rs"]
mod passwords;

pub(super) fn list_saved_passwords() -> Result<Vec<SavedSshPassword>, String> { passwords::list() }
pub(super) fn forget_saved_password(id: &str) -> Result<(), String> { passwords::forget(id) }

const MAX_TRANSPORTS: usize = 16;
const MAX_CHANNELS: usize = 128;
// OpenSSH increments keep_alive_timeouts from 0 -> 1 as soon as probe #1 is
// transmitted (before waiting for a reply). Only treat the transport as suspect
// after at least one full ServerAliveInterval has elapsed without a reply
// (value >= 2), and grant a 60s grace window aligned with ServerAliveCountMax=6.
const SUSPECT_KEEPALIVE_THRESHOLD: u32 = 2;
const SUSPECT_GRACE_MS: u64 = 60_000;

fn update_suspect_since(
    since: &mut Option<std::time::Instant>,
    keepalive_timeouts: u32,
    now: std::time::Instant,
) {
    if keepalive_timeouts < SUSPECT_KEEPALIVE_THRESHOLD {
        *since = None;
    } else if since.is_none() {
        *since = Some(now);
    }
}

fn suspect_grace_remaining_ms(
    since: Option<std::time::Instant>,
    now: std::time::Instant,
) -> Option<u64> {
    since.map(|started| {
        SUSPECT_GRACE_MS.saturating_sub(now.saturating_duration_since(started).as_millis() as u64)
    })
}

fn is_suspect_expired(since: Option<std::time::Instant>, now: std::time::Instant) -> bool {
    suspect_grace_remaining_ms(since, now) == Some(0)
}
static POOL: OnceLock<Mutex<HashMap<String, Weak<Transport>>>> = OnceLock::new();
static GENERATIONS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
fn pool() -> &'static Mutex<HashMap<String, Weak<Transport>>> { POOL.get_or_init(Default::default) }

struct InFlightSpawn {
    result: Mutex<Option<Result<Arc<Transport>, String>>>,
    ready: Condvar,
}
#[derive(Default)]
struct SpawnCoordinator {
    in_flight: HashMap<String, Arc<InFlightSpawn>>,
}
static SPAWNS: OnceLock<Mutex<SpawnCoordinator>> = OnceLock::new();
fn spawns() -> &'static Mutex<SpawnCoordinator> { SPAWNS.get_or_init(Default::default) }

pub(super) fn new_generation(host_id: &str) -> Result<String, String> {
    if host_id.is_empty() { return Err("新建物理 SSH 连接需要主机存档身份".into()); }
    let generation = crate::tool_jobs::process::capability().map_err(|error| error.to_string())?;
    GENERATIONS.get_or_init(Default::default).lock().map_err(|_| "SSH 连接代际状态不可用")?
        .insert(host_id.to_owned(), generation.clone());
    Ok(generation)
}

#[derive(Clone, Debug)]
pub(crate) struct BrokerEvent { pub op: u32, pub value: u32, pub text: String }
#[derive(Default)]
struct ChannelState {
    events: VecDeque<BrokerEvent>,
    error: Option<String>,
    output_source_error: Option<String>,
    closed: bool,
    actions: HashMap<u32, Option<Result<(), String>>>,
    track_output_sources: bool,
    output_sources: [OutputSources; 2],
}
impl ChannelState {
    fn check_output_source(&self) -> Result<(), String> {
        match &self.output_source_error { Some(error) => Err(error.clone()), None => Ok(()) }
    }
    fn next_event(&mut self) -> Result<Option<BrokerEvent>, String> {
        self.check_output_source()?;
        if let Some(event) = self.events.pop_front() { return Ok(Some(event)); }
        if let Some(error) = &self.error { return Err(error.clone()); }
        Ok(None)
    }
}
#[derive(Default)]
struct OutputSources {
    watermark: u64,
    consumed: u64,
    spans: VecDeque<OutputSourceSpan>,
}
struct OutputSourceSpan { end: u64, origin: &'static str }
impl OutputSources {
    fn record(&mut self, text: &str, track: bool) -> Result<(), String> {
        let mut fields = text.split('\t');
        let start = fields.next().and_then(|field| field.parse::<u64>().ok()).ok_or("SSH 输出来源起点无效")?;
        let end = fields.next().and_then(|field| field.parse::<u64>().ok()).ok_or("SSH 输出来源终点无效")?;
        let origin = match fields.next() { Some("0") => "remote", Some("1") => "localCommand", _ => return Err("SSH 输出来源无效".into()) };
        if fields.next().is_some() || start != self.watermark || end <= start {
            return Err("SSH 输出来源水位不连续".into());
        }
        if track {
            if end.saturating_sub(self.consumed) > 4 * 1024 * 1024 { return Err("SSH 输出来源超过 4 MiB 预算".into()); }
            if let Some(tail) = self.spans.back_mut().filter(|tail| tail.origin == origin) { tail.end = end; }
            else {
                if self.spans.len() >= 1024 { return Err("SSH 输出来源超过 1024 段预算".into()); }
                self.spans.push_back(OutputSourceSpan { end, origin });
            }
        }
        self.watermark = end;
        Ok(())
    }
    fn take(&mut self, length: usize) -> Result<Option<Vec<(usize, &'static str)>>, String> {
        let end = self.consumed.checked_add(length as u64).ok_or("SSH 输出偏移达到上限")?;
        if self.watermark < end { return Ok(None); }
        let mut parts = Vec::new();
        while self.consumed < end {
            let span = self.spans.front().ok_or("SSH 输出来源分段不完整")?;
            let part_end = span.end.min(end);
            parts.push(((part_end - self.consumed) as usize, span.origin));
            self.consumed = part_end;
            if part_end == span.end { self.spans.pop_front(); }
        }
        Ok(Some(parts))
    }
}
struct Consumer { label: String, tool_job_id: Option<String>, state: Arc<Mutex<ChannelState>>, output_source_ready: Arc<Condvar>, cancelled: Arc<AtomicBool>, input: Option<Arc<pipe::Pipe>> }
#[derive(Clone)]
struct SecuritySource { path: std::path::PathBuf, digest: String, config: bool }
#[derive(Debug)]
struct ConnectionSources { config: Option<std::path::PathBuf>, known_hosts: Option<std::path::PathBuf> }
impl ConnectionSources {
    fn resolve(files: Option<&crate::tool_jobs::ConnectionFiles>) -> Result<Self,String> {
        if let Some(files) = files {
            return Ok(Self { config: Some(files.config.clone()), known_hosts: files.known_hosts.clone() });
        }
        Ok(Self {
            config: ssh::selected_config_file()?,
            known_hosts: crate::ssh::known_hosts::selected_file(),
        })
    }
}
struct Prompt {
    id: String,
    text: String,
    password_attempt: Option<u32>,
    response: Option<Zeroizing<String>>,
}

struct PendingPassword {
    password: Zeroizing<String>,
    previous_revision: Option<String>,
}

enum PasswordSubmission {
    Manual,
    Remember(PendingPassword),
    Stored(String),
}

#[derive(Default)]
struct PasswordAuth {
    endpoint: Option<passwords::VerifiedEndpoint>,
    attempt: u32,
    checked_vault: bool,
    submission: Option<PasswordSubmission>,
    accepted: Option<PendingPassword>,
}

impl PasswordAuth {
    fn result(&mut self, attempt: u32, result: &str) -> Result<(), String> {
        let submission = self.submission.take().filter(|_| self.attempt == attempt)
            .ok_or("SSH 密码认证结果与请求不匹配")?;
        match result {
            "accepted" => {
                if let PasswordSubmission::Remember(password) = submission {
                    self.accepted = Some(password);
                }
            }
            "rejected" | "change-required" => {
                if let (PasswordSubmission::Stored(revision), Some(endpoint)) = (submission, &self.endpoint) {
                    let _ = endpoint.discard_rejected(&revision);
                }
            }
            "partial" => {}
            _ => return Err("SSH 密码认证结果无效".into()),
        }
        Ok(())
    }
}
#[derive(Default)]
struct SourceState { connected: bool, root_ready: bool, expected: HashSet<u32>, sealed: HashSet<u32> }
struct Controller { writer: Option<File>, sequence: u32 }
struct Transport {
    id: String,
    epoch: String,
    capability: String,
    source_capability: String,
    source_state: Mutex<SourceState>,
    target: String,
    endpoint: String,
    process: Mutex<Option<NativeProcess>>,
    pid: u32,
    controller: Mutex<Controller>,
    users: Mutex<HashMap<u32, Consumer>>,
    prompt: Mutex<Option<Prompt>>,
    prompt_ready: Condvar,
    password_auth: Mutex<PasswordAuth>,
    alive: AtomicBool,
    closing: AtomicBool,
    connected: AtomicBool,
    authenticated: AtomicBool,
    suspect_since: Mutex<Option<std::time::Instant>>,
    next_channel: AtomicU32,
    diagnostics: Mutex<Vec<u8>>,
    security_sources: Mutex<Vec<SecuritySource>>,
    // Populated only for a statically understood default configuration.
    scoped_revision: Option<String>,
    effective_config: Mutex<std::collections::BTreeMap<String, Vec<String>>>,
    proxy_configs: Mutex<Vec<String>>,
    security_context_generation: AtomicU64,
    cached_security_context: Mutex<Option<(u64, String)>>,
    local_proxy: Option<crate::ssh_local_proxy::ProxyCommand>,
    batch_probe: bool,
    direct_route: bool,
    runtime_bundle: Arc<ssh::engine::PinnedRuntimeBundle>,
}

pub(crate) struct SharedChannel {
    transport: Arc<Transport>,
    pub consumer: u32,
    state: Arc<Mutex<ChannelState>>,
    output_source_ready: Arc<Condvar>,
    data: Option<Arc<pipe::Pipe>>,
    output: Option<Arc<pipe::Pipe>>,
    error: Option<Arc<pipe::Pipe>>,
    closed: AtomicBool,
    request_sent: bool,
    next_action: AtomicU32,
    cancelled: Arc<AtomicBool>,
}

impl Transport {
    fn send(&self, op: u32, consumer: u32, a: u32, b: u32, text: &str) -> Result<(), String> {
        if !self.alive.load(Ordering::Acquire) { return Err(self.failure()); }
        if text.len() > 60000 || text.contains('\0') { return Err("SSH channel 请求超过协议预算或含 NUL".into()); }
        if !self.connected.load(Ordering::Acquire) { return Err("SSH broker 尚未连接".into()); }
        let mut control = self.controller.lock().map_err(|_| "SSH broker 控制状态不可用")?;
        control.sequence = control.sequence.checked_add(1).ok_or("SSH broker 序号达到上限")?;
        let mut payload = Zeroizing::new(Vec::with_capacity(156 + text.len()));
        payload.extend_from_slice(self.capability.as_bytes()); payload.extend_from_slice(self.epoch.as_bytes());
        for value in [control.sequence, op, consumer, a, b, text.len() as u32] { payload.extend_from_slice(&value.to_be_bytes()); }
        payload.extend_from_slice(text.as_bytes());
        let writer = control.writer.as_mut().ok_or("SSH broker 尚未连接")?;
        writer.write_all(&(payload.len() as u32).to_be_bytes()).and_then(|_| writer.write_all(&payload)).map_err(|e| format!("SSH broker 请求发送失败：{e}"))
    }
    fn failure(&self) -> String {
        let diagnostics = self.diagnostics.lock().map(|v| String::from_utf8_lossy(&v).trim().to_owned()).unwrap_or_default();
        if diagnostics.is_empty() { "SSH transport 已断开，原 channel 已结束".into() } else { format!("SSH transport 已断开：{diagnostics}") }
    }

    fn apply_source(&self, op: u32, value: u32, text: &str) -> Result<(), String> {
        let (path, expected) = if op == 109 {
            let (digest, path) = text.split_once('\t').ok_or("SSH 配置来源快照无效")?;
            (std::path::PathBuf::from(path), Some(digest))
        } else { (std::path::PathBuf::from(text), None) };
        let digest = source_digest(&path, op == 109)?;
        if expected.is_some_and(|expected| expected != digest) { return Err("SSH 配置在连接解析期间发生变化".into()); }
        let mut sources = self.security_sources.lock().map_err(|_| "SSH 安全上下文状态不可用")?;
        if let Some(source) = sources.iter_mut().find(|s| s.path == path) {
            if op == 108 && value == 1 {
                if !self.authenticated.load(Ordering::Acquire) {
                    source.digest = digest;
                    self.invalidate_security_context();
                }
            } else if source.digest != digest { return Err("SSH 身份或配置在认证期间发生变化".into()); }
        } else {
            if sources.len() >= 128 { return Err("SSH 安全来源超过 128 文件预算".into()); }
            sources.push(SecuritySource { path, digest, config: op == 109 });
            self.invalidate_security_context();
        }
        Ok(())
    }
    fn expect_source(&self, pid: u32) -> Result<(), String> {
        let mut state = self.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用")?;
        if state.expected.len() >= 64 && !state.expected.contains(&pid) { return Err("SSH 自动跳板来源超过 64 进程预算".into()); }
        state.expected.insert(pid);
        Ok(())
    }
    fn try_authenticated(&self) -> Result<(), String> {
        if self.authenticated.load(Ordering::Acquire) { return Ok(()); }
        let state = self.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用")?;
        if !state.connected || !state.root_ready || !state.expected.is_subset(&state.sealed) { return Ok(()); }
        drop(state);
        if !self.security_sources_current() { return Err("SSH 身份或配置在认证期间发生变化".into()); }
        let mut password_auth = self.password_auth.lock().map_err(|_| "SSH 密码认证状态不可用")?;
        if !self.alive.load(Ordering::Acquire) || self.authenticated.load(Ordering::Acquire) { return Ok(()); }
        if let (Some(pending), Some(endpoint)) = (password_auth.accepted.take(), &password_auth.endpoint) {
            if let Err(error) = endpoint.save(pending.previous_revision.as_deref(), &pending.password) {
                super::report_save_error(error);
            }
        }
        self.authenticated.store(true, Ordering::Release);
        Ok(())
    }
    fn wait_prompt_slot(&self) -> Result<std::sync::MutexGuard<'_, Option<Prompt>>, String> {
        let prompt = self.prompt.lock().map_err(|_| "SSH 认证提示状态不可用")?;
        self.prompt_ready.wait_while(prompt, |slot| {
            slot.is_some() && self.alive.load(Ordering::Acquire)
        }).map_err(|_| "SSH 认证提示状态不可用".into())
    }
    fn password_prompt(&self, attempt: u32, text: String) -> Result<(), String> {
        if self.batch_probe {return Err("只读核验需要已准备好的非交互认证".into());}
        let mut prompt = self.wait_prompt_slot()?;
        if !self.alive.load(Ordering::Acquire) { return Ok(()); }
        let mut auth = self.password_auth.lock().map_err(|_| "SSH 密码认证状态不可用")?;
        if self.authenticated.load(Ordering::Acquire)
            || auth.attempt.checked_add(1) != Some(attempt)
            || auth.submission.is_some()
            || auth.accepted.is_some()
        {
            return Err("SSH 密码认证提示过期或乱序".into());
        }
        auth.attempt = attempt;
        let checked_vault = std::mem::replace(&mut auth.checked_vault, true);
        let endpoint = auth.endpoint.as_ref().ok_or("SSH 密码认证缺少有效主机身份")?;
        let stored = if checked_vault { None } else { endpoint.stored_password().ok().flatten() };
        if let Some(stored) = stored {
            self.send(9, 0, attempt, 1, &stored.password)?;
            auth.submission = Some(PasswordSubmission::Stored(stored.revision));
        } else {
            *prompt = Some(Prompt {
                id: crate::tool_jobs::process::capability().map_err(|error| error.to_string())?,
                text,
                password_attempt: Some(attempt),
                response: None,
            });
        }
        self.prompt_ready.notify_all();
        Ok(())
    }
    fn invalidate_security_context(&self) {
        self.security_context_generation.fetch_add(1, Ordering::AcqRel);
    }
    fn proxy_scope(&self, text: &str) {
        if let Ok(mut config) = self.effective_config.lock() {
            config.entry("suterm-proxy-source-scope".into()).or_default().push(text.into());
            self.invalidate_security_context();
        }
    }
    fn security_context(&self) -> String {
        let generation = self.security_context_generation.load(Ordering::Acquire);
        if let Ok(cache) = self.cached_security_context.lock() {
            if let Some((cached_gen, ref value)) = *cache {
                if cached_gen == generation {
                    return value.clone();
                }
            }
        }
        let computed = self.compute_security_context();
        if !computed.is_empty() {
            if let Ok(mut cache) = self.cached_security_context.lock() {
                if self.security_context_generation.load(Ordering::Acquire) == generation {
                    *cache = Some((generation, computed.clone()));
                }
            }
        }
        computed
    }
    fn compute_security_context(&self) -> String {
        use sha2::{Digest, Sha256};
        let Ok(sources) = self.security_sources.lock() else { return String::new(); };
        let Ok(config) = self.effective_config.lock() else { return String::new(); };
        let Ok(config) = serde_json::to_vec(&*config) else { return String::new(); };
        let Ok(proxies) = self.proxy_configs.lock() else { return String::new(); };
        let mut proxies: Vec<_> = proxies.iter().collect();
        proxies.sort();
        let mut values: Vec<_> = sources.iter().map(|s| {
            let version = if s.config { self.scoped_revision.as_ref().unwrap_or(&s.digest) } else { &s.digest };
            format!("{}|{}|{}", s.path.display(), version, s.config)
        }).collect();
        values.sort();
        let mut hash = Sha256::new();
        hash.update(b"broker-v3\0");
        if self.direct_route {
            hash.update(b"direct\0");
        } else if self.local_proxy.is_some() {
            hash.update(format!("socks5:{}\0", crate::ssh_local_proxy::ENDPOINT));
        }
        hash.update(config);
        hash.update([0]);
        hash.update(values.join("\n").as_bytes());
        for proxy in proxies {
            hash.update([0]);
            hash.update(proxy.as_bytes());
        }
        format!("{:x}", hash.finalize())
    }
    fn security_sources_current(&self) -> bool {
        self.security_sources.lock().is_ok_and(|sources| sources.iter().all(|source| source_digest(&source.path, source.config).is_ok_and(|digest| digest == source.digest)))
    }
    fn wait_for_cleanup(&self) {
        if let Ok(process) = self.process.lock() { if let Some(process) = process.as_ref() { let _ = process.wait_tree(); } }
    }
    fn stop(&self) {
        self.closing.store(true, Ordering::Release);
        if !self.alive.swap(false, Ordering::AcqRel) { return; }
        if let Ok(process) = self.process.lock() { if let Some(process) = process.as_ref() { process.terminate(); } }
        if let Ok(mut prompt) = self.prompt.lock() { *prompt = None; }
        if let Ok(mut auth) = self.password_auth.lock() { *auth = PasswordAuth::default(); }
        self.prompt_ready.notify_all();
        let failure = self.failure();
        if let Ok(users) = self.users.lock() { for consumer in users.values() { if let Ok(mut state) = consumer.state.lock() { state.error = Some(failure.clone()); state.closed = true; consumer.output_source_ready.notify_all(); } } }
    }
}

impl SharedChannel {
    pub fn transport_id(&self) -> &str { &self.transport.id }
    pub fn epoch(&self) -> &str { &self.transport.epoch }
    pub fn pid(&self) -> u32 { self.transport.pid }
    pub fn security_context(&self) -> String { self.transport.security_context() }
    pub fn effective_config(&self) -> std::collections::BTreeMap<String, Vec<String>> { self.transport.effective_config.lock().map(|v| v.clone()).unwrap_or_default() }
    pub fn output_sources(&self, stream: usize, length: usize) -> Result<Vec<(usize, &'static str)>, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(30);
        let mut state = self.state.lock().map_err(|_| "SSH 输出来源状态不可用")?;
        loop {
            if let Some(parts) = state.output_sources.get_mut(stream).ok_or("SSH 输出流无效")?.take(length)? { return Ok(parts); }
            state.check_output_source()?;
            if let Some(error) = &state.error { return Err(error.clone()); }
            if self.closed.load(Ordering::Acquire) || self.cancelled.load(Ordering::Acquire) || state.closed || !self.transport.alive.load(Ordering::Acquire) {
                return Err("SSH channel 在输出来源确认前结束".into());
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() { return Err("SSH 输出来源确认已超时".into()); }
            (state, _) = self.output_source_ready.wait_timeout(state, remaining)
                .map_err(|_| "SSH 输出来源状态不可用")?;
        }
    }
    pub fn event(&self) -> Result<Option<BrokerEvent>, String> {
        let mut state = self.state.lock().map_err(|_| "SSH channel 状态不可用")?;
        if self.cancelled.load(Ordering::Acquire) {
            state.check_output_source()?;
            return Err("[SUTERM_CONSUMER_CANCELLED] SSH 连接请求已取消".into());
        }
        state.next_event()
    }
    fn check_output_source(&self) -> Result<(), String> { self.state.lock().map_err(|_| "SSH channel 状态不可用")?.check_output_source() }
    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> { self.check_output_source()?; self.transport.send(2, self.consumer, cols as u32, rows as u32, "") }
    pub fn eof(&self) -> Result<(), String> { self.check_output_source()?; self.transport.send(4, self.consumer, 0, 0, "") }
    pub fn local_command_input(&self, bytes: &[u8]) -> Result<(), String> {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        for chunk in bytes.chunks(4096) {
            let mut text = String::with_capacity(chunk.len() * 2);
            for byte in chunk { text.push(HEX[(byte >> 4) as usize] as char); text.push(HEX[(byte & 15) as usize] as char); }
            self.action(8, 0, &text)?;
        }
        Ok(())
    }
    pub fn signal(&self, signal: &str) -> Result<(), String> {
        if !["ABRT", "ALRM", "FPE", "HUP", "ILL", "INT", "KILL", "PIPE", "QUIT", "SEGV", "TERM", "USR1", "USR2", "CONT", "STOP", "TSTP"].contains(&signal) {
            return Err("SSH signal 名称不受支持".into());
        }
        self.action(6, 0, signal)
    }
    pub fn send_break(&self, duration: u32) -> Result<(), String> {
        if duration > 60_000 { return Err("SSH break 时长应为 0–60000 ms".into()); }
        self.action(7, duration, "")
    }
    fn action(&self, op: u32, argument: u32, text: &str) -> Result<(), String> {
        self.check_output_source()?;
        let request = self.next_action.fetch_add(1, Ordering::AcqRel);
        if request == u32::MAX { return Err("SSH channel 动作序号已耗尽".into()); }
        {
            let mut state = self.state.lock().map_err(|_| "SSH channel 状态不可用")?;
            state.check_output_source()?;
            if state.actions.len() >= 16 { return Err("此 SSH channel 最多同时等待 16 项动作确认".into()); }
            if state.closed || self.closed.load(Ordering::Acquire) { return Err("SSH channel 已结束".into()); }
            state.actions.insert(request, None);
        }
        let result = self.transport.send(op, self.consumer, request, argument, text).and_then(|_| {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let mut state = self.state.lock().map_err(|_| "SSH channel 状态不可用")?;
                state.check_output_source()?;
                if let Some(response) = state.actions.get_mut(&request).and_then(Option::take) { break response; }
                if self.cancelled.load(Ordering::Acquire) || self.closed.load(Ordering::Acquire) || state.closed { break Err("SSH channel 已结束，动作结果未确定".into()); }
                if let Some(error) = &state.error { break Err(error.clone()); }
                drop(state);
                if std::time::Instant::now() >= deadline { break Err("SSH 动作确认已超时，结果未确定，请核实后再操作".into()); }
                thread::sleep(Duration::from_millis(10));
            }
        });
        if let Ok(mut state) = self.state.lock() { state.actions.remove(&request); }
        result
    }

    pub fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) { return; }
        // Synchronize with the waiter before it releases the state lock to sleep.
        if let Ok(_state) = self.state.lock() { self.output_source_ready.notify_all(); }
        if self.request_sent && self.transport.connected.load(Ordering::Acquire) { let _ = self.transport.send(3, self.consumer, 0, 0, ""); }
        if let Some(data) = &self.data { data.close(); }
        if let Some(output) = &self.output { output.close(); }
        if let Some(error) = &self.error { error.close(); }
        if let Ok(mut users) = self.transport.users.lock() {
            users.remove(&self.consumer);
            if users.is_empty() { self.transport.closing.store(true, Ordering::Release); drop(users); self.transport.stop(); self.transport.wait_for_cleanup(); }
        }
    }
}
impl Drop for SharedChannel { fn drop(&mut self) { self.close(); } }

pub(crate) struct OpenedChannel {
    pub channel: Arc<SharedChannel>,
    pub input: Option<File>,
    pub output: Option<File>,
    pub error: Option<File>,
}

pub(crate) fn open_checked(
    host: &SshHost,
    common_key: Option<&str>,
    revision: Option<&str>,
    files: Option<&crate::tool_jobs::ConnectionFiles>,
    label: &str,
    tool_job_id: Option<&str>,
    kind: u32,
    command: &str,
    a: u32,
    b: u32,
    expected_security_context: Option<&str>,
    cancelled: impl Fn() -> bool,
) -> Result<OpenedChannel, String> {
    if cancelled() { return Err("[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into()); }
    let (transport, consumer, state, output_source_ready, cancelled_consumer) = loop {
        let transport = acquire(host, common_key, revision, files)?;
        let state = Arc::new(Mutex::new(ChannelState { track_output_sources: kind == 1, ..Default::default() }));
        let output_source_ready = Arc::new(Condvar::new());
        let cancelled_consumer = Arc::new(AtomicBool::new(false));
        let mut users = transport.users.lock().map_err(|_| "SSH transport 消费者不可用")?;
        if transport.closing.load(Ordering::Acquire) || !transport.alive.load(Ordering::Acquire) { drop(users); continue; }
        if users.len() >= MAX_CHANNELS { return Err("此 SSH transport 已达到 128 channel 上限".into()); }
        let consumer = transport.next_channel.fetch_add(1, Ordering::AcqRel);
        if consumer == u32::MAX { return Err("SSH channel 标识已耗尽".into()); }
        users.insert(consumer, Consumer { label: label.into(), tool_job_id: tool_job_id.map(str::to_owned), state: state.clone(), output_source_ready: output_source_ready.clone(), cancelled: cancelled_consumer.clone(), input: None });
        drop(users);
        break (transport, consumer, state, output_source_ready, cancelled_consumer);
    };
    let mut lease = SharedChannel { transport: transport.clone(), consumer, state, output_source_ready, data: None, output: None, error: None, closed: AtomicBool::new(false), request_sent: false, next_action: AtomicU32::new(1), cancelled: cancelled_consumer.clone() };
    let forward = (5..=7).contains(&kind);
    if !forward {
        lease.data = Some(Arc::new(pipe::Pipe::create(&format!("{}-{consumer}-data", transport.endpoint))?));
        lease.output = Some(Arc::new(pipe::Pipe::create(&format!("{}-{consumer}-out", transport.endpoint))?));
        lease.error = Some(Arc::new(pipe::Pipe::create(&format!("{}-{consumer}-err", transport.endpoint))?));
        if let Some(user) = transport.users.lock().map_err(|_| "SSH transport 消费者不可用")?.get_mut(&consumer) { user.input = lease.data.clone(); }
    }
    while !transport.authenticated.load(Ordering::Acquire) {
        if cancelled() || cancelled_consumer.load(Ordering::Acquire) { return Err("[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into()); }
        if !transport.alive.load(Ordering::Acquire) { return Err(transport.failure()); }
        thread::sleep(Duration::from_millis(10));
    }
    if cancelled() || cancelled_consumer.load(Ordering::Acquire) { return Err("[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into()); }
    if expected_security_context.is_some_and(|expected| expected != transport.security_context()) { return Err("[SUTERM_SECURITY_CONTEXT_CHANGED] SSH 身份或主机信任代际已变化，请核实后手动继续。".into()); }
    transport.send(if forward { 5 } else { 1 }, consumer, if forward { kind } else { a }, b, command)?;
    lease.request_sent = true;
    let (input, output, error) = if let (Some(data), Some(output), Some(error)) = (&lease.data, &lease.output, &lease.error) {
        data.connect(transport.pid, || cancelled() || cancelled_consumer.load(Ordering::Acquire) || !transport.alive.load(Ordering::Acquire)).map_err(|error| if cancelled_consumer.load(Ordering::Acquire) { "[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into() } else { error })?;
        output.connect(transport.pid, || cancelled() || cancelled_consumer.load(Ordering::Acquire) || !transport.alive.load(Ordering::Acquire)).map_err(|error| if cancelled_consumer.load(Ordering::Acquire) { "[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into() } else { error })?;
        error.connect(transport.pid, || cancelled() || cancelled_consumer.load(Ordering::Acquire) || !transport.alive.load(Ordering::Acquire)).map_err(|error| if cancelled_consumer.load(Ordering::Acquire) { "[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into() } else { error })?;
        (Some(data.reader().map_err(|e| e.to_string())?), Some(output.reader().map_err(|e| e.to_string())?), Some(error.reader().map_err(|e| e.to_string())?))
    } else { (None, None, None) };
    if cancelled() || cancelled_consumer.load(Ordering::Acquire) { return Err("[SUTERM_CONSUMER_CANCELLED] SSH channel 已取消".into()); }
    lease.check_output_source()?;
    Ok(OpenedChannel { channel: Arc::new(lease), input, output, error })
}

fn source_digest(path: &std::path::Path, config: bool) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("missing".into()),
        Err(error) => return Err(format!("无法核对 SSH 安全来源 {}：{error}", path.display())),
    };
    let mut remaining = 16 * 1024 * 1024usize;
    let mut hash = Sha256::new();
    let mut bytes = [0; 16384];
    let mut pending_cr = false;
    loop {
        let length = file.read(&mut bytes).map_err(|e| e.to_string())?;
        if length == 0 { break; }
        if length > remaining { return Err("SSH 安全来源超过单文件 16 MiB 核对预算".into()); }
        remaining -= length;
        if !config { hash.update(&bytes[..length]); continue; }
        let mut normalized = Vec::with_capacity(length + 1);
        for byte in &bytes[..length] {
            if *byte == 26 {
                if pending_cr { normalized.push(b'\r'); }
                hash.update(normalized);
                return Ok(format!("{:x}", hash.finalize()));
            }
            if pending_cr && *byte != b'\n' { normalized.push(b'\r'); }
            pending_cr = *byte == b'\r';
            if !pending_cr { normalized.push(*byte); }
        }
        hash.update(normalized);
    }
    if pending_cr { hash.update([b'\r']); }
    Ok(format!("{:x}", hash.finalize()))
}

struct SpawnFlightGuard {
    key: String,
    flight: Arc<InFlightSpawn>,
    completed: bool,
}

impl SpawnFlightGuard {
    fn finish(mut self, result: Result<Arc<Transport>, String>) -> Result<Arc<Transport>, String> {
        self.completed = true;
        if let Ok(mut coord) = spawns().lock() {
            if let Ok(ref transport) = result {
                if let Ok(mut pool) = pool().lock() {
                    pool.insert(format!("{}-{}", self.key, transport.epoch), Arc::downgrade(transport));
                }
            }
            coord.in_flight.remove(&self.key);
        }
        if let Ok(mut slot) = self.flight.result.lock() {
            *slot = Some(result.clone());
        }
        self.flight.ready.notify_all();
        result
    }
}

impl Drop for SpawnFlightGuard {
    fn drop(&mut self) {
        if self.completed {
            return;
        }
        if let Ok(mut coord) = spawns().lock() {
            coord.in_flight.remove(&self.key);
        }
        if let Ok(mut slot) = self.flight.result.lock() {
            *slot = Some(Err("SSH 物理连接启动异常中断".into()));
        }
        self.flight.ready.notify_all();
    }
}

enum AcquireDecision {
    Candidate(Vec<Arc<Transport>>),
    Wait(Arc<InFlightSpawn>),
    Spawn(SpawnFlightGuard),
}

fn acquire(host: &SshHost, common_key: Option<&str>, revision: Option<&str>, files: Option<&crate::tool_jobs::ConnectionFiles>) -> Result<Arc<Transport>, String> {
    use sha2::{Digest, Sha256};
    let identity = ssh::identity_path(host, common_key)?;
    let config_revision = if identity.is_some() { String::from("explicit-key") } else { ssh::checked_config_revision(host, revision)? };
    let key_meta = identity.as_ref().map(|path| source_digest(path, false)).transpose()?;
    let sources = ConnectionSources::resolve(files)?;
    let generation = GENERATIONS.get_or_init(Default::default).lock().map_err(|_| "SSH 连接代际状态不可用")?
        .get(host.id.as_deref().unwrap_or_default()).cloned();
    let raw_key = format!("broker-v3|{}|{:?}|{:?}|{}|{:?}|{:?}|{:?}|{:?}", serde_json::to_string(host).map_err(|e| e.to_string())?, identity, key_meta, config_revision, generation, std::env::var_os("SSH_AUTH_SOCK"), std::env::var_os("SSH_AGENT_PID"), sources);
    let key = format!("{:x}", Sha256::digest(raw_key.as_bytes()));
    let mut rejected_epochs = HashSet::<String>::new();

    loop {
        let (dead_for_key, candidates) = {
            let mut pool = pool().lock().map_err(|_| "SSH transport pool 不可用")?;
            let dead: Vec<Arc<Transport>> = pool
                .iter()
                .filter(|(stored, _)| stored.starts_with(&key))
                .filter_map(|(_, weak)| {
                    weak.upgrade()
                        .filter(|t| t.closing.load(Ordering::Acquire) || !t.alive.load(Ordering::Acquire))
                })
                .collect();
            pool.retain(|_, t| t.upgrade().is_some_and(|t| t.alive.load(Ordering::Acquire)));
            let live: Vec<Arc<Transport>> = pool
                .iter()
                .filter(|(stored, _)| stored.starts_with(&key))
                .filter_map(|(_, weak)| {
                    weak.upgrade().filter(|t| {
                        t.alive.load(Ordering::Acquire)
                            && !t.closing.load(Ordering::Acquire)
                            && !rejected_epochs.contains(&t.epoch)
                    })
                })
                .collect();
            (dead, live)
        };

        for transport in dead_for_key {
            transport.stop();
            transport.wait_for_cleanup();
        }
        for transport in candidates {
            if transport.alive.load(Ordering::Acquire) && !transport.closing.load(Ordering::Acquire) {
                if transport.security_sources_current() {
                    return Ok(transport);
                }
                rejected_epochs.insert(transport.epoch.clone());
            }
        }

        let decision = {
            let mut coord = spawns().lock().map_err(|_| "SSH transport 启动协调状态不可用")?;
            let mut pool = pool().lock().map_err(|_| "SSH transport pool 不可用")?;
            pool.retain(|_, t| t.upgrade().is_some_and(|t| t.alive.load(Ordering::Acquire)));
            let newly_registered: Vec<Arc<Transport>> = pool
                .iter()
                .filter(|(stored, _)| stored.starts_with(&key))
                .filter_map(|(_, weak)| {
                    weak.upgrade().filter(|t| {
                        t.alive.load(Ordering::Acquire)
                            && !t.closing.load(Ordering::Acquire)
                            && !rejected_epochs.contains(&t.epoch)
                    })
                })
                .collect();
            if !newly_registered.is_empty() {
                AcquireDecision::Candidate(newly_registered)
            } else if let Some(existing) = coord.in_flight.get(&key) {
                AcquireDecision::Wait(existing.clone())
            } else {
                if pool.len() + coord.in_flight.len() >= MAX_TRANSPORTS {
                    return Err("已达到 16 条 SSH 物理连接上限".into());
                }
                let flight = Arc::new(InFlightSpawn {
                    result: Mutex::new(None),
                    ready: Condvar::new(),
                });
                coord.in_flight.insert(key.clone(), flight.clone());
                AcquireDecision::Spawn(SpawnFlightGuard {
                    key: key.clone(),
                    flight,
                    completed: false,
                })
            }
        };

        match decision {
            AcquireDecision::Candidate(list) => {
                for transport in list {
                    if transport.alive.load(Ordering::Acquire) && !transport.closing.load(Ordering::Acquire) {
                        if transport.security_sources_current() {
                            return Ok(transport);
                        }
                        rejected_epochs.insert(transport.epoch.clone());
                    }
                }
            }
            AcquireDecision::Wait(flight) => {
                let outcome = {
                    let guard = flight.result.lock().map_err(|_| "SSH 连接等待状态不可用")?;
                    let guard = flight
                        .ready
                        .wait_while(guard, |slot| slot.is_none())
                        .map_err(|_| "SSH 连接等待状态不可用")?;
                    guard.clone().unwrap_or_else(|| Err("SSH 物理连接启动异常中断".into()))
                }?;
                if outcome.alive.load(Ordering::Acquire)
                    && !outcome.closing.load(Ordering::Acquire)
                    && outcome.security_sources_current()
                {
                    return Ok(outcome);
                }
                rejected_epochs.insert(outcome.epoch.clone());
            }
            AcquireDecision::Spawn(guard) => {
                let scoped = (sources.config.is_none() && config_revision.starts_with("host-"))
                    .then(|| config_revision.clone());
                let result = spawn_transport(host, identity.as_deref(), &sources, scoped);
                return guard.finish(result);
            }
        }
    }
}

fn spawn_transport(host: &SshHost, identity: Option<&std::path::Path>, connection_sources: &ConnectionSources, scoped_revision: Option<String>) -> Result<Arc<Transport>, String> {
    let local_proxy = crate::ssh_local_proxy::ProxyCommand::prepare(host.uses_local_proxy())?;
    let helper = std::env::current_exe().map_err(|e| e.to_string())?;
    #[cfg(test)]
    let helper = std::env::var_os("SUTERM_NATIVE_HELPER").map(std::path::PathBuf::from).unwrap_or(helper);
    let runtime_bundle = ssh::engine::prepare_shared(&helper)?;
    let epoch = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
    let capability = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
    let source_capability = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
    let endpoint = format!(r"\\.\pipe\suterm-broker-{}", &epoch[..40]);
    let controller = Arc::new(pipe::Pipe::create(&endpoint)?);
    let events = Arc::new(pipe::Pipe::create(&format!("{endpoint}-events"))?);
    let sources = Arc::new(pipe::Pipe::create_messages(&format!("{endpoint}-sources"))?);
    let askpass = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    askpass.set_nonblocking(true).map_err(|e| e.to_string())?;
    let askpass_token = crate::tool_jobs::process::capability().map_err(|e| e.to_string())?;
    let mut environment: Vec<(OsString, OsString)> = std::env::vars_os().filter(|(name, _)| {
        let name = name.to_string_lossy().to_ascii_uppercase();
        !name.starts_with("SUTERM_") && !name.starts_with("SSH_ASKPASS") && name != "PATH"
    }).collect();
    let search = std::env::join_paths(std::iter::once(runtime_bundle.askpass_dir.clone()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()))).map_err(|e| e.to_string())?;
    environment.extend([
        ("PATH".into(), search),
        ("SSH_ASKPASS".into(), "suterm-askpass.exe".into()), ("SSH_ASKPASS_REQUIRE".into(), "force".into()),
        ("SUTERM_ASKPASS_MODE".into(), "1".into()), ("SUTERM_ASKPASS_ENDPOINT".into(), askpass.local_addr().map_err(|e| e.to_string())?.to_string().into()),
        ("SUTERM_ASKPASS_TOKEN".into(), askpass_token.clone().into()),
        ("SUTERM_BROKER_SOURCE_PIPE".into(), format!("{endpoint}-sources").into()), ("SUTERM_BROKER_SOURCE_CAP".into(), source_capability.clone().into()),
        ("SUTERM_BROKER_PIPE".into(), endpoint.clone().into()), ("SUTERM_BROKER_CAP".into(), capability.clone().into()),
        ("SUTERM_BROKER_EPOCH".into(), epoch.clone().into()), ("SUTERM_BROKER_OWNER".into(), std::process::id().to_string().into()),
        ("TERM".into(), "xterm-256color".into()),
    ]);
    environment.sort_by_key(|(name, _)| name.to_string_lossy().to_uppercase());
    let mut arguments: Vec<OsString> = ["-T", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "ControlPersist=no", "-o", "ForkAfterAuthentication=no"].into_iter().map(Into::into).collect();
    if let Some(proxy) = &local_proxy {
        arguments.extend(proxy.arguments());
    }
    if let Some(config) = &connection_sources.config { arguments.extend(["-F".into(), config.clone().into()]); }
    if let Some(known) = &connection_sources.known_hosts { arguments.extend(["-o".into(), format!("UserKnownHostsFile=\"{}\"", known.display()).into(), "-o".into(), "GlobalKnownHostsFile=NUL".into()]); }
    arguments.extend(ssh::connection_arguments(host, identity)?);
    let (process, stdout, stderr) = NativeProcess::spawn(&runtime_bundle.ssh_binary, &arguments, &environment).map_err(|e| format!("无法启动共享 OpenSSH：{e}"))?;
    let pid = process.pid;
    let target = host.ssh_alias.clone().unwrap_or_else(|| {
        let mut target = String::new();
        if !host.user.is_empty() { target.push_str(&host.user); target.push('@'); }
        if host.address.contains(':') { target.push_str(&format!("[{}]", host.address)); } else { target.push_str(&host.address); }
        if host.use_config_port != Some(true) { target.push_str(&format!(":{}", host.port)); }
        target
    });
    let transport = Arc::new(Transport {
        id: epoch[..24].into(), epoch, capability, source_capability, source_state: Mutex::new(SourceState::default()), target, endpoint,
        process: Mutex::new(Some(process)), pid, controller: Mutex::new(Controller { writer: Some(controller.reader().map_err(|e| e.to_string())?), sequence: 0 }),
        users: Mutex::new(HashMap::new()), prompt: Mutex::new(None), prompt_ready: Condvar::new(), password_auth: Mutex::new(PasswordAuth::default()), alive: AtomicBool::new(true), closing: AtomicBool::new(false), connected: AtomicBool::new(false), authenticated: AtomicBool::new(false), suspect_since: Mutex::new(None), next_channel: AtomicU32::new(1), diagnostics: Mutex::new(Vec::new()), effective_config: Mutex::new(Default::default()), proxy_configs: Mutex::new(Vec::new()), security_context_generation: AtomicU64::new(0), cached_security_context: Mutex::new(None), security_sources: Mutex::new(Vec::new()), scoped_revision, local_proxy, batch_probe:host.batch_probe, direct_route: host.direct_route(), runtime_bundle,
    });
    let mut startup = TransportStartup(Some(transport.clone()));
    fn append_diagnostic(diagnostics: &Mutex<Vec<u8>>, error: &str) {
        if error.is_empty() { return; }
        if let Ok(mut output) = diagnostics.lock() {
            if !output.is_empty() && !output.ends_with(b"\n") {
                output.push(b'\n');
            }
            output.extend_from_slice(error.as_bytes());
            if output.len() > 16384 {
                let overflow = output.len() - 16384;
                output.drain(..overflow);
            }
        }
    }
    let reader_transport = transport.clone();
    thread::Builder::new().name("suterm-broker-control".into()).spawn(move || {
        let result = controller.connect(pid, || !reader_transport.alive.load(Ordering::Acquire)).and_then(|_| events.connect(pid, || !reader_transport.alive.load(Ordering::Acquire))).and_then(|_| { reader_transport.connected.store(true, Ordering::Release); receive(&reader_transport, &events) });
        if let Err(error) = result { append_diagnostic(&reader_transport.diagnostics, &error); }
        reader_transport.stop();
    }).map_err(|e| e.to_string())?;

    let source_transport = transport.clone();
    thread::Builder::new().name("suterm-proxy-sources".into()).spawn(move || {
        let result = sources.connect(pid, || !source_transport.alive.load(Ordering::Acquire)).and_then(|_| {
            source_transport.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用".to_owned())?.connected = true;
            source_transport.try_authenticated()?;
            receive_sources(&source_transport, &sources)
        });
        if let Err(error) = result { append_diagnostic(&source_transport.diagnostics, &error); }
        source_transport.stop();
    }).map_err(|e| e.to_string())?;
    let output_transport = transport.clone();
    thread::spawn(move || { let mut reader = stderr; let mut bytes = [0; 4096]; while let Ok(length) = reader.read(&mut bytes) { if length == 0 { break; } if let Ok(mut output) = output_transport.diagnostics.lock() { output.extend_from_slice(&bytes[..length]); if output.len() > 16384 { let n = output.len() - 16384; output.drain(..n); } } } });
    thread::spawn(move || { let mut reader = stdout; let _ = std::io::copy(&mut reader, &mut std::io::sink()); });
    let watch_transport = transport.clone();
    thread::Builder::new().name("suterm-broker-auth".into()).spawn(move || {
        while watch_transport.alive.load(Ordering::Acquire) {
            match askpass.accept() {
                Ok((stream, _)) => serve_prompt(stream, &watch_transport, &askpass_token),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {},
                Err(_) => { watch_transport.stop(); break; }
            }
            let exited = watch_transport.process.lock().map_or(true, |p| p.as_ref().is_none_or(|p| p.try_wait().map_or(true, |code| code.is_some())));
            if exited { watch_transport.stop(); break; }
            thread::sleep(Duration::from_millis(20));
        }
        if let Ok(process) = watch_transport.process.lock() { if let Some(process) = process.as_ref() { let _ = process.wait_tree(); } }
    }).map_err(|e| e.to_string())?;
    startup.0 = None;
    Ok(transport)
}

struct TransportStartup(Option<Arc<Transport>>);
impl Drop for TransportStartup { fn drop(&mut self) { if let Some(transport) = &self.0 { transport.stop(); transport.wait_for_cleanup(); } } }

fn receive(transport: &Arc<Transport>, controller: &pipe::Pipe) -> Result<(), String> {
    let mut reader = controller.reader().map_err(|e| e.to_string())?;
    let mut expected = 0u32;
    let mut config_pending = String::new();
    let mut config_bytes = 0usize;
    loop {
        let mut length = [0u8; 4];
        match reader.read_exact(&mut length) {
            Ok(()) => {}
            Err(error) if matches!(error.kind(), std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::BrokenPipe) => return Ok(()),
            Err(error) => return Err(error.to_string()),
        }
        let length = u32::from_be_bytes(length) as usize;
        if !(148..=65536).contains(&length) { return Err("SSH broker 事件长度无效".into()); }
        let mut bytes = vec![0; length]; reader.read_exact(&mut bytes).map_err(|e| e.to_string())?;
        let u32_at = |offset| u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap());
        expected = expected.checked_add(1).ok_or("SSH broker 事件序号达到上限")?;
        if &bytes[..64] != transport.capability.as_bytes() || &bytes[64..128] != transport.epoch.as_bytes() || u32_at(128) != expected || u32_at(144) as usize + 148 != length { return Err("SSH broker 事件身份或顺序无效".into()); }
        let op = u32_at(132); let consumer = u32_at(136); let value = u32_at(140);
        let text = String::from_utf8(bytes[148..].to_vec()).map_err(|_| "SSH broker 事件编码无效")?;
        match (op, consumer) {
            (120, 0) => {
                let mut auth = transport.password_auth.lock().map_err(|_| "SSH 密码认证状态不可用")?;
                if auth.endpoint.is_some() || transport.authenticated.load(Ordering::Acquire) {
                    return Err("SSH 密码认证主机身份重复".into());
                }
                auth.endpoint = Some(passwords::VerifiedEndpoint::from_broker(value, &text)
                    .ok_or("SSH 密码认证主机身份无效")?);
                continue;
            }
            (121, 0) => {
                transport.password_prompt(value, text)?;
                continue;
            }
            (122, 0) => {
                transport.password_auth.lock().map_err(|_| "SSH 密码认证状态不可用")?.result(value, &text)?;
                continue;
            }
            (120..=122, _) => return Err("SSH 密码认证事件必须属于根连接".into()),
            _ => {}
        }
        if op == 111 {
            if let Ok(mut since) = transport.suspect_since.lock() {
                update_suspect_since(&mut since, value, std::time::Instant::now());
            }
        }
        if op == 108 || op == 109 { transport.apply_source(op, value, &text)?; }
        if op == 117 { transport.expect_source(value)?; }
        if op == 118 { transport.proxy_scope(&text); }
        if op == 107 {
            config_bytes += text.len();
            if config_bytes > 512 * 1024 { return Err("SSH 有效配置超过 512 KiB 快照预算".into()); }
            config_pending.push_str(&text);
            while let Some(end) = config_pending.find('\n') {
                let line: String = config_pending.drain(..=end).collect();
                if let Some((key, value)) = line.trim_end().split_once(' ') {
                    if let Ok(mut config) = transport.effective_config.lock() {
                        config.entry(key.into()).or_default().push(value.into());
                        transport.invalidate_security_context();
                    }
                }
            }
        }
        if op == 100 {
            if !config_pending.is_empty() { return Err("SSH 有效配置快照不完整".into()); }
            transport.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用")?.root_ready = true;
            transport.try_authenticated()?;
        }
        if let Ok(users) = transport.users.lock() {
            if let Some(user) = users.get(&consumer) { if let Ok(mut state) = user.state.lock() {
                if op == 119 {
                    if state.output_source_error.is_some() { continue; }
                    let track = state.track_output_sources;
                    let result = state.output_sources.get_mut(value as usize).ok_or_else(|| "SSH 输出来源流无效".to_owned())
                        .and_then(|sources| sources.record(&text, track));
                    if let Err(error) = result {
                        state.output_source_error = Some(error);
                        state.closed = true;
                        if let Some(input) = &user.input { input.close(); }
                    }
                    user.output_source_ready.notify_all();
                    continue;
                }
                if op == 115 {
                    if let Some(action) = state.actions.get_mut(&value) {
                        *action = Some(if text.starts_with("accepted\t") { Ok(()) } else { Err(format!("SSH channel 动作未获接受：{text}")) });
                    }
                    continue;
                }
                if state.events.len() >= 64 { state.error = Some("SSH channel 控制事件超过预算".into()); }
                else { state.events.push_back(BrokerEvent { op, value, text }); }
                if op == 103 { state.closed = true; }
                if state.closed || state.error.is_some() { user.output_source_ready.notify_all(); }
            } }
        }
    }
}

fn receive_sources(transport: &Arc<Transport>, sources: &pipe::Pipe) -> Result<(), String> {
    let mut reader = sources.reader().map_err(|e| e.to_string())?;
    let mut sequences = HashMap::new();
    let mut config_pending = HashMap::<u32, String>::new();
    let mut bytes = vec![0u8; 65536];
    let mut total = 0usize;
    loop {
        let length = match reader.read(&mut bytes) {
            Ok(0) => return Ok(()),
            Ok(length) => length,
            Err(error) if error.kind() == std::io::ErrorKind::BrokenPipe => return Ok(()),
            Err(error) => return Err(error.to_string()),
        };
        total += length;
        if length < 152 || total > 8 * 1024 * 1024 { return Err("SSH 跳板来源报告超过协议预算".into()); }
        let u32_at = |offset| u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap());
        if u32_at(0) as usize + 4 != length || &bytes[4..68] != transport.source_capability.as_bytes() || &bytes[68..132] != transport.epoch.as_bytes()
            || u32_at(148) as usize + 152 != length { return Err("SSH 跳板来源帧身份或长度无效".into()); }
        let pid = u32_at(132); let sequence = u32_at(136); let op = u32_at(140); let value = u32_at(144);
        if !sequences.contains_key(&pid) {
            if sequences.len() >= 64 { return Err("SSH 跳板来源超过 64 进程预算".into()); }
            let process = transport.process.lock().map_err(|_| "SSH 受管进程状态不可用")?;
            let verified = process.as_ref().ok_or("SSH 受管进程已结束")?.verifies_member_image(pid, &transport.runtime_bundle.ssh_binary).map_err(|e| e.to_string())?;
            if !verified { return Err("SSH 跳板来源进程未归属本 transport 或固定引擎".into()); }
        }
        let expected = sequences.entry(pid).or_insert(0u32);
        *expected = expected.checked_add(1).ok_or("SSH 跳板来源序号已耗尽")?;
        if sequence != *expected { return Err("SSH 跳板来源序号过期或乱序".into()); }
        let text = std::str::from_utf8(&bytes[152..length]).map_err(|_| "SSH 跳板来源编码无效")?;
        match op {
            108 if value == 1 || value == 2 => transport.apply_source(op, value, text)?,
            109 if value == 0 => transport.apply_source(op, value, text)?,
            116 if value == pid => {
                let config = config_pending.remove(&pid).ok_or("SSH 跳板有效配置快照缺失")?;
                if !config.ends_with('\n') { return Err("SSH 跳板有效配置快照不完整".into()); }
                {
                    let mut proxies = transport.proxy_configs.lock().map_err(|_| "SSH 跳板有效配置状态不可用")?;
                    proxies.push(config);
                    transport.invalidate_security_context();
                }
                if !transport.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用")?.sealed.insert(pid) {
                    return Err("SSH 跳板来源重复封存".into());
                }
            },
            117 if value != 0 => transport.expect_source(value)?,
            118 => transport.proxy_scope(text),
            119 if value == 0 => {
                if transport.source_state.lock().map_err(|_| "SSH 跳板来源状态不可用")?.sealed.contains(&pid) {
                    return Err("SSH 跳板有效配置在封存后改变".into());
                }
                let config = config_pending.entry(pid).or_default();
                if config.len() + text.len() > 512 * 1024 { return Err("SSH 跳板有效配置超过 512 KiB 快照预算".into()); }
                config.push_str(text);
            },
            _ => return Err("SSH 跳板来源消息超出只读来源角色".into()),
        }
        transport.try_authenticated()?;
    }
}

#[derive(Deserialize)]
struct AskpassRequest { token: String, prompt: String }
#[derive(Serialize)]
struct AskpassResponse<'a> { response: &'a str }
fn serve_prompt(mut stream: TcpStream, transport: &Arc<Transport>, token: &str) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let mut text = String::new();
    if BufReader::new(&mut stream).take(65536).read_line(&mut text).is_err() || !text.ends_with('\n') { return; }
    let Ok(request) = serde_json::from_str::<AskpassRequest>(&text) else { return; };
    if request.token != token || request.prompt.len() > 32768 { return; }
    if transport.batch_probe {
        let _=serde_json::to_writer(&mut stream,&AskpassResponse{response:"no"});let _=stream.write_all(b"\n");return;
    }
    let Ok(id) = crate::tool_jobs::process::capability() else { return; };
    let Ok(mut prompt) = transport.wait_prompt_slot() else { return; };
    if !transport.alive.load(Ordering::Acquire) { return; }
    *prompt = Some(Prompt { id: id.clone(), text: request.prompt, password_attempt: None, response: None });
    while transport.alive.load(Ordering::Acquire) && prompt.as_ref().is_some_and(|p| p.id == id && p.response.is_none()) {
        let Ok(waited) = transport.prompt_ready.wait_timeout(prompt, Duration::from_millis(100)) else { return; }; prompt = waited.0;
    }
    let response = prompt.take_if(|p| p.id == id).and_then(|p| p.response);
    drop(prompt);
    transport.prompt_ready.notify_all();
    if let Some(response) = response { let _ = stream.set_write_timeout(Some(Duration::from_secs(2))); let _ = serde_json::to_writer(&mut stream, &AskpassResponse { response: &response }); let _ = stream.write_all(b"\n"); }
}

pub(crate) fn auth_state() -> Vec<SharedAuthPrompt> {
    let transports: Vec<Arc<Transport>> = match pool().lock() {
        Ok(pool) => pool.values().filter_map(Weak::upgrade).collect(),
        Err(_) => return Vec::new(),
    };
    transports.into_iter().filter_map(|t| {
        let prompt = t.prompt.lock().ok()?; let p = prompt.as_ref()?;
        let users = t.users.lock().ok()?;
        let mut consumer_labels = std::collections::BTreeMap::new();
        let mut waiting_tool_job_ids = Vec::new();
        for (id, user) in users.iter().filter(|(_, user)| !user.cancelled.load(Ordering::Acquire)) {
            consumer_labels.insert(id.to_string(), user.label.clone());
            if let Some(job_id) = &user.tool_job_id {
                waiting_tool_job_ids.push(job_id.clone());
            }
        }
        waiting_tool_job_ids.sort_unstable();
        let waiting_consumers = consumer_labels.keys().cloned().collect();
        Some(SharedAuthPrompt { transport_id: t.id.clone(), epoch: t.epoch.clone(), prompt_id: p.id.clone(), text: p.text.clone(), target: t.target.clone(), can_remember_password: p.password_attempt.is_some(), waiting_consumers, consumer_labels, waiting_tool_job_ids })
    }).collect()
}
pub(crate) fn auth_respond(id: &str, prompt_id: &str, response: String, remember_password: bool) -> Result<(), String> {
    let response = Zeroizing::new(response);
    if response.len() > 1023 || response.contains(['\0', '\r', '\n']) { return Err("SSH 认证响应无效".into()); }
    let transport = pool().lock().map_err(|_| "SSH pool 不可用")?.values().filter_map(Weak::upgrade).find(|t| t.id == id).ok_or("SSH 认证尝试已结束")?;
    let mut prompt = transport.prompt.lock().map_err(|_| "SSH 认证状态不可用")?;
    let active = prompt.as_mut().filter(|p| p.id == prompt_id && p.response.is_none()).ok_or("SSH 认证提示已过期")?;
    if let Some(attempt) = active.password_attempt {
        let mut auth = transport.password_auth.lock().map_err(|_| "SSH 密码认证状态不可用")?;
        if auth.attempt != attempt || auth.submission.is_some() { return Err("SSH 认证提示已过期".into()); }
        let revision = if remember_password {
            Some(auth.endpoint.as_ref().ok_or("SSH 密码认证缺少有效主机身份")?.revision()?)
        } else {
            None
        };
        transport.send(9, 0, attempt, 0, &response)?;
        auth.submission = Some(match revision {
            Some(previous_revision) => PasswordSubmission::Remember(PendingPassword { password: response, previous_revision }),
            None => PasswordSubmission::Manual,
        });
        *prompt = None;
        transport.prompt_ready.notify_all();
    } else {
        active.response = Some(response);
        transport.prompt_ready.notify_all();
    }
    Ok(())
}
pub(super) fn auth_cancel(id: &str) {
    let targets: Vec<Arc<Transport>> = pool().lock()
        .map(|pool| pool.values().filter_map(Weak::upgrade).filter(|t| t.id == id).collect())
        .unwrap_or_default();
    for transport in targets {
        if let Ok(users) = transport.users.lock() { for user in users.values() { user.cancelled.store(true, Ordering::Release); } }
        transport.stop();
    }
}
pub(super) fn auth_cancel_consumer(id: &str, consumer_id: &str) {
    let Ok(consumer_id) = consumer_id.parse::<u32>() else { return; };
    let targets: Vec<Arc<Transport>> = pool().lock()
        .map(|pool| pool.values().filter_map(Weak::upgrade).filter(|t| t.id == id).collect())
        .unwrap_or_default();
    for transport in targets {
        if let Ok(users) = transport.users.lock() {
            if let Some(user) = users.get(&consumer_id) {
                user.cancelled.store(true, Ordering::Release);
                if let Ok(_state) = user.state.lock() { user.output_source_ready.notify_all(); }
            }
        }
    }
}

#[cfg(test)]
#[path = "ssh_shared_tests.rs"]
mod tests;

pub(super) fn transport_state() -> Vec<SharedTransportState> {
    let transports: Vec<Arc<Transport>> = match pool().lock() {
        Ok(pool) => pool.values().filter_map(Weak::upgrade).collect(),
        Err(_) => return Vec::new(),
    };
    let now = std::time::Instant::now();
    transports.into_iter().map(|t| {
        let remaining = t.suspect_since.lock().ok().and_then(|since| suspect_grace_remaining_ms(*since, now));
        let state = if !t.alive.load(Ordering::Acquire) || t.closing.load(Ordering::Acquire) { "closed" }
            else if !t.authenticated.load(Ordering::Acquire) { "connecting" }
            else if remaining.is_some() { "suspect" } else { "connected" };
        SharedTransportState { transport_id: t.id.clone(), epoch: t.epoch.clone(), pid: t.pid, state, target: t.target.clone(),
            consumer_count: t.users.lock().map_or(0, |users| users.len()), grace_remaining_ms: remaining, security_context: t.security_context() }
    }).collect()
}

pub(super) fn expire_suspect_transport(id: &str, epoch: &str) -> bool {
    let targets: Vec<Arc<Transport>> = pool().lock()
        .map(|pool| pool.values().filter_map(Weak::upgrade).filter(|t| t.id == id && t.epoch == epoch).collect())
        .unwrap_or_default();
    let now = std::time::Instant::now();
    let mut stopped = false;
    for transport in targets {
        // Re-check suspect expiry atomically before stopping so a delayed or
        // throttled IPC call cannot kill a transport that already recovered.
        let expired = transport
            .suspect_since
            .lock()
            .ok()
            .is_some_and(|since| is_suspect_expired(*since, now));
        if expired {
            transport.stop();
            stopped = true;
        }
    }
    stopped
}

#[cfg_attr(not(test), allow(dead_code))]
pub(super) fn expire_transport(id: &str, epoch: &str) {
    let targets: Vec<Arc<Transport>> = pool().lock()
        .map(|pool| pool.values().filter_map(Weak::upgrade).filter(|t| t.id == id && t.epoch == epoch).collect())
        .unwrap_or_default();
    for transport in targets { transport.stop(); }
}
#[cfg(test)]
fn open(host: &SshHost, common_key: Option<&str>, revision: Option<&str>, files: Option<&crate::tool_jobs::ConnectionFiles>, label: &str, kind: u32, command: &str, a: u32, b: u32, cancelled: impl Fn() -> bool) -> Result<OpenedChannel, String> {
    open_checked(host, common_key, revision, files, label, None, kind, command, a, b, None, cancelled)
}
