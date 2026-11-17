use crate::port_forward::{ForwardReady, ForwardSpec, ReadyParser};
use crate::ssh::{self, SshHost};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, State};

#[cfg(windows)]
#[path = "tool_process.rs"]
pub(crate) mod process;

#[cfg(windows)]
pub(crate) fn new_capability() -> std::io::Result<String> { process::capability() }

const OUTPUT_WINDOW: usize = 256 * 1024;
const MAX_SEQUENCE: u64 = 9_007_199_254_740_991;
pub type EventSink = Arc<dyn Fn(ToolEvent) -> bool + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EndReason {
    Completed,
    Cancelled,
    TimedOut,
    Failed,
}

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ToolEvent {
    Sftp { event: crate::sftp_files::Event, sequence: u64 },
    Started {
        pid: u32,
    },
    Ready { #[serde(flatten)] forward: Option<ForwardReady> },
    Output {
        stream: String,
        data: Vec<u8>,
        sequence: u64,
    },
    Prompt {
        id: String,
        text: String,
    },
    PromptClosed {
        id: String,
    },
    Finished {
        reason: EndReason,
        #[serde(rename = "exitCode")]
        exit_code: Option<u32>,
        message: String,
    },
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRequest {
    pub job_id: String,
    pub host: SshHost,
    pub common_key_path: Option<String>,
    #[serde(default)]
    pub expected_config_revision: Option<String>,
    #[serde(default)]
    pub forward: Option<ForwardSpec>,
    #[serde(default)]
    pub command: String,
    pub timeout_ms: Option<u64>,
    pub output_budget: usize,
    #[serde(default)]
    pub sftp: bool,
    #[serde(default)]
    pub sftp_target: Option<SftpTarget>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all="camelCase")]
pub struct SftpTarget { pub host_id: String, pub label: String }

#[derive(Default)]
struct Registry {
    jobs: HashMap<String, Arc<Job>>,
    sftp_completed: VecDeque<(String, Arc<crate::sftp_files::Control>)>,
    in_flight: usize,
    external_count: usize,
    shutting_down: bool,
}

#[derive(Clone)]
pub struct ToolJobs {
    registry: Arc<Mutex<Registry>>,
    completion: Arc<Condvar>,
    journal: Arc<Mutex<Result<Arc<crate::sftp_journal::Store>,String>>>,
}
pub(crate) struct AuxiliaryReservation { owner: ToolJobs }
impl Drop for AuxiliaryReservation {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.owner.registry.lock() {
            registry.external_count = registry.external_count.saturating_sub(1);
            registry.in_flight = registry.in_flight.saturating_sub(1);
            self.owner.completion.notify_all();
        }
    }
}
impl Default for ToolJobs {
    fn default()->Self { Self { registry:Default::default(),completion:Default::default(),journal:Arc::new(Mutex::new({
        #[cfg(test)] { Ok(crate::sftp_journal::Store::isolated()) }
        #[cfg(not(test))] { Err("SFTP 可靠记录尚未初始化".into()) }
    })) } }
}

pub(crate) struct ConnectionFiles {
    pub(crate) config: std::path::PathBuf,
    pub(crate) known_hosts: Option<std::path::PathBuf>,
    #[cfg(test)]
    pub(crate) fail_after_spawn: bool,
}

#[derive(Default)]
struct Credit {
    sequence: u64,
    bytes: usize,
    pending: VecDeque<(u64, usize)>,
    draining: bool,
    #[cfg(test)]
    waiting_bytes: Option<usize>,
}

#[derive(Default)]
struct Reply {
    value: Mutex<Option<String>>,
    ready: Condvar,
    submitted: AtomicBool,
}

pub(crate) struct Job {
    sink: EventSink,
    deadline: Mutex<Option<Instant>>,
    local_port: Option<u16>,
    ready: AtomicBool,
    stopped: AtomicBool,
    reason: Mutex<Option<(EndReason, String)>>,
    credit: Mutex<Credit>,
    output_ready: Condvar,
    emission: Mutex<()>,
    prompts: Mutex<HashMap<String, Arc<Reply>>>,
    pub(crate) sftp: Option<Arc<crate::sftp_files::Control>>,
}

impl Job {
    #[cfg(test)]
    pub(crate) fn sftp_for_test(control: Arc<crate::sftp_files::Control>) -> Arc<Self> {
        Arc::new(Self { sink:Arc::new(|_|true),deadline:Mutex::new(None),local_port:None,ready:AtomicBool::new(false),stopped:AtomicBool::new(false),reason:Mutex::new(None),credit:Mutex::new(Credit::default()),output_ready:Condvar::new(),emission:Mutex::new(()),prompts:Mutex::new(HashMap::new()),sftp:Some(control) })
    }
    pub(crate) fn sftp_event(&self, event: crate::sftp_files::Event) {
        let Ok(cost) = serde_json::to_vec(&event).map(|v| v.len() + 128) else { return; };
        if cost > 192 * 1024 { self.cancel(EndReason::Failed, "SFTP 元数据事件超过预算"); return; }
        let Ok(_emission) = self.emission.lock() else { return; };
        let Ok(mut credit) = self.credit.lock() else { return; };
        // Waiting for the consumer is not a stalled remote protocol request.
        self.request_deadline(false);
        while !self.cancelled() && !credit.draining && credit.bytes + cost > OUTPUT_WINDOW {
            #[cfg(test)] { credit.waiting_bytes = Some(cost); }
            let Ok(next) = self.output_ready.wait(credit) else { return; }; credit = next;
        }
        #[cfg(test)] { credit.waiting_bytes = None; }
        if self.cancelled() || credit.draining { return; }
        if credit.sequence == MAX_SEQUENCE { drop(credit); self.cancel(EndReason::Failed, "工具输出序号达到上限"); return; }
        credit.sequence += 1; let sequence = credit.sequence;
        credit.bytes += cost; credit.pending.push_back((sequence, cost)); drop(credit);
        self.emit(ToolEvent::Sftp { event, sequence });
    }
    fn expired(&self) -> bool {
        self.deadline.lock().map_or(true, |deadline| {
            deadline.is_some_and(|at| Instant::now() >= at)
        })
    }
    fn forward_ready(&self, forward: ForwardReady) {
        if self.cancelled() {
            return;
        }
        if let Ok(mut deadline) = self.deadline.lock() {
            if deadline.is_none_or(|at| Instant::now() >= at) {
                drop(deadline);
                self.cancel(
                    EndReason::TimedOut,
                    "等待转发就绪已超时（含认证等待，最多 60 秒）",
                );
                return;
            }
            *deadline = None;
        } else {
            self.cancel(EndReason::Failed, "转发状态不可用");
            return;
        }
        if !self.cancelled() && !self.ready.swap(true, Ordering::AcqRel) {
            self.emit(ToolEvent::Ready { forward: Some(forward) });
        }
    }
    pub(crate) fn emit(&self, event: ToolEvent) -> bool {
        let sent = (self.sink)(event);
        if !sent {
            self.cancel(EndReason::Cancelled, "工具页面已关闭");
        }
        sent
    }

    pub(crate) fn cancel(&self, reason: EndReason, message: &str) {
        if let Some(control) = &self.sftp { control.invalidate(); }
        if let Ok(mut current) = self.reason.lock() {
            if current.is_none() && !self.stopped.load(Ordering::Acquire) {
                *current = Some((reason, message.to_owned()));
            }
        }
        if let Ok(_credit) = self.credit.lock() {
            self.output_ready.notify_all();
        }
        if let Ok(prompts) = self.prompts.lock() {
            for reply in prompts.values() {
                if let Ok(_value) = reply.value.lock() {
                    reply.ready.notify_all();
                }
            }
        }
    }

    pub(crate) fn cancelled(&self) -> bool {
        self.stopped.load(Ordering::Acquire)
            || self.reason.lock().map_or(true, |reason| reason.is_some())
    }

    pub(crate) fn request_deadline(&self, active: bool) {
        if let Ok(mut deadline) = self.deadline.lock() {
            *deadline = active.then(|| Instant::now() + Duration::from_secs(30));
        }
    }

    fn output(&self, stream: &str, data: &[u8]) {
        // Serialize reservations and sends so cumulative ACKs cannot overtake
        // an earlier packet reserved by the other pipe reader.
        let Ok(_emission) = self.emission.lock() else {
            return;
        };
        let Ok(mut credit) = self.credit.lock() else {
            return;
        };
        while !self.cancelled() && !credit.draining && credit.bytes + data.len() > OUTPUT_WINDOW {
            #[cfg(test)]
            {
                credit.waiting_bytes = Some(data.len());
            }
            let Ok(next) = self.output_ready.wait(credit) else {
                return;
            };
            credit = next;
        }
        #[cfg(test)]
        {
            credit.waiting_bytes = None;
        }
        if self.cancelled() {
            return;
        }
        if credit.sequence == MAX_SEQUENCE {
            drop(credit);
            self.cancel(EndReason::Failed, "工具输出序号达到上限");
            return;
        }
        credit.sequence += 1;
        let sequence = credit.sequence;
        credit.bytes += data.len();
        credit.pending.push_back((sequence, data.len()));
        drop(credit);
        self.emit(ToolEvent::Output {
            stream: stream.to_owned(),
            data: data.to_vec(),
            sequence,
        });
    }
}

struct Reservation {
    owner: ToolJobs,
    id: String,
    job: Arc<Job>,
}
impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.owner.registry.lock() {
            if registry
                .jobs
                .get(&self.id)
                .is_some_and(|job| Arc::ptr_eq(job, &self.job))
            {
                registry.jobs.remove(&self.id);
                if let Some(control) = &self.job.sftp {
                    registry.sftp_completed.push_back((self.id.clone(), control.clone()));
                    while registry.sftp_completed.len() > 16 { registry.sftp_completed.pop_front(); }
                }
            }
            registry.in_flight -= 1;
            self.owner.completion.notify_all();
        }
    }
}

impl ToolJobs {
    pub(crate) fn configure_journal(&self, store:Result<Arc<crate::sftp_journal::Store>,String>) { *self.journal.lock().unwrap()=store; }
    pub(crate) fn journal(&self)->Result<Arc<crate::sftp_journal::Store>,String>{self.journal.lock().map_err(|_|"可靠记录状态不可用")?.clone()}
    pub fn start(&self, request: ToolRequest, sink: EventSink) -> Result<(), String> {
        self.start_internal(request, sink, None)
    }
    pub(crate) fn reserve_auxiliary(&self) -> Result<AuxiliaryReservation, String> {
        let mut registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        if registry.shutting_down { return Err("SuTerm 正在退出".into()); }
        if registry.jobs.len() + registry.external_count >= 16 { return Err("工具作业数量已达到上限".into()); }
        registry.external_count += 1;
        registry.in_flight += 1;
        Ok(AuxiliaryReservation { owner: self.clone() })
    }

    pub(crate) fn start_internal(
        &self,
        request: ToolRequest,
        sink: EventSink,
        files: Option<ConnectionFiles>,
    ) -> Result<(), String> {
        if request.job_id.is_empty() || request.job_id.len() > 200 {
            return Err("工具作业标识无效".into());
        }
        if let Some(spec) = &request.forward {
            spec.validate()?;
            if !request.command.is_empty() {
                return Err("转发模式不能包含远程命令".into());
            }
        }
        if request.sftp && (request.forward.is_some() || !request.command.is_empty()) {
            return Err("SFTP 子系统不能包含命令或转发".into());
        }
        if request.forward.is_none() && !request.sftp
            && (request.command.is_empty()
                || request.command.len() > 64 * 1024
                || request.command.contains('\0'))
        {
            return Err("远程命令为空或超过支持范围".into());
        }
        if request
            .timeout_ms
            .is_some_and(|timeout| !(100..=24 * 60 * 60 * 1000).contains(&timeout))
            || !(4096..=1024 * 1024).contains(&request.output_budget)
        {
            return Err("工具超时或输出预算无效".into());
        }
        let mut registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        if registry.shutting_down {
            return Err("SuTerm 正在退出".into());
        }
        if registry.jobs.contains_key(&request.job_id) {
            return Err("工具作业标识已在使用".into());
        }
        if registry.jobs.len() + registry.external_count >= 16 {
            return Err("工具作业数量已达到上限".into());
        }
        let local_port = request.forward.as_ref().and_then(ForwardSpec::reserves_local_port);
        if local_port.is_some()
            && registry
                .jobs
                .values()
                .any(|job| job.local_port == local_port)
        {
            return Err("此本地端口已有启动中、监听中或停止中的转发".into());
        }
        let job = Arc::new(Job {
            sink,
            deadline: Mutex::new(if request.forward.is_some() || request.sftp {
                Some(Instant::now() + Duration::from_secs(60))
            } else {
                request
                    .timeout_ms
                    .map(|timeout| Instant::now() + Duration::from_millis(timeout))
            }),
            local_port,
            ready: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            reason: Mutex::new(None),
            credit: Mutex::new(Credit::default()),
            output_ready: Condvar::new(),
            emission: Mutex::new(()),
            prompts: Mutex::new(HashMap::new()),
            sftp: request.sftp.then(|| Arc::new(crate::sftp_files::Control::default())),
        });
        if let Some(control)=&job.sftp {
            let target=crate::sftp_journal::Target{host_id:request.sftp_target.as_ref().map(|t|t.host_id.clone()),config_revision:request.expected_config_revision.clone(),label:request.sftp_target.as_ref().map(|t|t.label.clone()).unwrap_or_else(||request.host.ssh_alias.clone().unwrap_or_else(||request.host.address.clone())),address:request.host.address.clone(),port:request.host.port,user:request.host.user.clone(),ssh_alias:request.host.ssh_alias.clone()};
            control.configure_journal(self.journal().and_then(|store|crate::sftp_journal::Context::new(store,request.job_id.clone(),target)));
        }
        registry.jobs.insert(request.job_id.clone(), job.clone());
        registry.in_flight += 1;
        let reservation = Reservation {
            owner: self.clone(),
            id: request.job_id.clone(),
            job: job.clone(),
        };
        drop(registry);
        thread::Builder::new()
            .name("suterm-tool-job".into())
            .spawn(move || {
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    run_job(&job, &request, files)
                }));
                let result = match outcome {
                    Ok(result) => result,
                    Err(_) => Err("工具后台任务意外结束".into()),
                };
                job.stopped.store(true, Ordering::Release);
                let (reason, message) = job
                    .reason
                    .lock()
                    .ok()
                    .and_then(|mut reason| reason.take())
                    .unwrap_or_else(|| match &result {
                        Ok(_) if request.sftp => (EndReason::Failed, "SFTP 连接已断开".to_owned()),
                        Ok(_) if request.forward.is_some() => {
                            (EndReason::Failed, "SSH 转发连接已断开".to_owned())
                        }
                        Ok(_) => (EndReason::Completed, "远程命令已结束".to_owned()),
                        Err(message) => (EndReason::Failed, message.clone()),
                    });
                // Native cleanup has completed. Release reservations before the visible terminal event.
                drop(reservation);
                job.emit(ToolEvent::Finished {
                    reason,
                    exit_code: result.ok().flatten(),
                    message,
                });
            })
            .map_err(|error| format!("无法启动工具作业：{error}"))?;
        Ok(())
    }

    pub fn cancel(&self, id: &str) {
        if let Ok(registry) = self.registry.lock() {
            if let Some(job) = registry.jobs.get(id) {
                job.cancel(EndReason::Cancelled, "工具作业已取消");
            }
        }
    }

    pub(crate) fn sftp_control(&self, id: &str) -> Result<Arc<crate::sftp_files::Control>, String> {
        let registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        let job = registry.jobs.get(id).filter(|job| !job.cancelled()).ok_or("SFTP 连接已结束")?;
        job.sftp.clone().ok_or_else(|| "此作业不是 SFTP 连接".into())
    }
    pub(crate) fn sftp_snapshot(&self, id: &str, cursor: usize) -> Result<crate::sftp_files::TaskPage, String> {
        let registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        let control = registry.jobs.get(id).and_then(|j| j.sftp.clone()).or_else(|| registry.sftp_completed.iter().rev().find(|(key,_)| key == id).map(|(_,c)| c.clone())).ok_or("此连接的任务快照已释放")?;
        Ok(control.page(cursor))
    }
    pub(crate) fn sftp_batch_control(&self, id: &str) -> Result<Arc<crate::sftp_files::Control>, String> {
        let registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        registry.jobs.get(id).and_then(|j| j.sftp.clone())
            .or_else(|| registry.sftp_completed.iter().rev().find(|(key,_)| key == id).map(|(_,c)| c.clone()))
            .ok_or_else(|| "SFTP_BATCH_RELEASED: 此连接的目录批次快照已释放".into())
    }
    #[cfg(test)]
    pub(crate) fn sftp_credit(&self,id:&str)->Option<(usize,bool)> { let registry=self.registry.lock().ok()?; let job=registry.jobs.get(id)?; let credit=job.credit.lock().ok()?; Some((credit.bytes,credit.waiting_bytes.is_some())) }

    pub fn respond(&self, id: &str, prompt_id: &str, response: String) -> Result<(), String> {
        if response.len() > 1023 || response.contains(['\0', '\r', '\n']) {
            return Err("认证响应最多 1023 个 UTF-8 字节，不能包含换行或空字符".into());
        }
        let registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        let job = registry.jobs.get(id).ok_or("工具作业已结束")?;
        if job.cancelled() {
            return Err("认证提示已失效".into());
        }
        let prompts = job.prompts.lock().map_err(|_| "认证状态不可用")?;
        let reply = prompts.get(prompt_id).ok_or("认证提示已失效")?;
        let mut value = reply.value.lock().map_err(|_| "认证状态不可用")?;
        if reply.submitted.swap(true, Ordering::AcqRel) {
            return Err("认证提示已提交".into());
        }
        *value = Some(response);
        reply.ready.notify_all();
        Ok(())
    }

    pub fn ack(&self, id: &str, sequence: u64) -> Result<(), String> {
        let registry = self.registry.lock().map_err(|_| "工具状态不可用")?;
        let Some(job) = registry.jobs.get(id) else {
            return Ok(());
        };
        let mut credit = job.credit.lock().map_err(|_| "工具输出状态不可用")?;
        if sequence > credit.sequence {
            return Err("工具输出确认序号无效".into());
        }
        while credit
            .pending
            .front()
            .is_some_and(|(sent, _)| *sent <= sequence)
        {
            let (_, bytes) = credit.pending.pop_front().unwrap();
            credit.bytes -= bytes;
        }
        job.output_ready.notify_all();
        Ok(())
    }

    pub fn reset_page(&self) {
        self.cancel_all(false);
    }
    pub fn shutdown(&self) {
        self.cancel_all(true);
    }
    fn cancel_all(&self, shutdown: bool) {
        if let Ok(mut registry) = self.registry.lock() {
            registry.shutting_down |= shutdown;
            for job in registry.jobs.values() {
                job.cancel(EndReason::Cancelled, "工具页面已关闭");
            }
        }
    }
    pub fn shutdown_and_wait(&self, timeout: Duration) -> bool {
        self.shutdown();
        let Ok(registry) = self.registry.lock() else {
            return false;
        };
        self.completion
            .wait_timeout_while(registry, timeout, |registry| registry.in_flight != 0)
            .is_ok_and(|(registry, _)| registry.in_flight == 0)
    }
}

#[derive(Serialize, Deserialize)]
struct AskpassRequest {
    token: String,
    prompt: String,
}
#[derive(Serialize, Deserialize)]
struct AskpassResponse {
    response: String,
}

fn read_message<T: for<'de> Deserialize<'de>>(
    stream: &mut TcpStream,
    limit: u64,
) -> Result<T, String> {
    let mut line = String::new();
    BufReader::new(stream)
        .take(limit)
        .read_line(&mut line)
        .map_err(|error| error.to_string())?;
    if !line.ends_with('\n') {
        return Err("认证消息无效".into());
    }
    serde_json::from_str(&line).map_err(|error| error.to_string())
}

fn write_message(stream: &mut TcpStream, value: &impl Serialize) -> Result<(), String> {
    serde_json::to_writer(&mut *stream, value).map_err(|error| error.to_string())?;
    stream.write_all(b"\n").map_err(|error| error.to_string())
}

/// Executed before Tauri initializes. A stale helper always exits here.
pub fn askpass_mode() -> Option<i32> {
    if std::env::var_os("SUTERM_ASKPASS_MODE").as_deref() != Some(std::ffi::OsStr::new("1")) {
        return None;
    }
    Some(if askpass().is_ok() { 0 } else { 1 })
}

fn askpass() -> Result<(), String> {
    let endpoint = std::env::var("SUTERM_ASKPASS_ENDPOINT").map_err(|_| "认证端点缺失")?;
    let address: std::net::SocketAddr = endpoint.parse().map_err(|_| "认证端点无效")?;
    if !address.ip().is_loopback() {
        return Err("认证端点无效".into());
    }
    let token = std::env::var("SUTERM_ASKPASS_TOKEN").map_err(|_| "认证凭据缺失")?;
    let prompt = std::env::args().nth(1).ok_or("认证提示缺失")?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
        .map_err(|error| error.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(24 * 60 * 60)))
        .map_err(|error| error.to_string())?;
    write_message(&mut stream, &AskpassRequest { token, prompt })?;
    let response: AskpassResponse = read_message(&mut stream, 8192)?;
    if response.response.len() > 1023 || response.response.contains(['\0', '\r', '\n']) {
        return Err("认证响应无效".into());
    }
    // The inherited stdout is OpenSSH's private response pipe. Never read stdin.
    std::io::stdout()
        .write_all(response.response.as_bytes())
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
fn serve_prompt(mut stream: TcpStream, job: Arc<Job>, token: &str) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = match read_message::<AskpassRequest>(&mut stream, 65536) {
        Ok(request) if request.token == token && !job.cancelled() => request,
        _ => return,
    };
    let Ok(id) = process::capability() else {
        return;
    };
    let reply = Arc::new(Reply::default());
    if let Ok(mut prompts) = job.prompts.lock() {
        prompts.insert(id.clone(), reply.clone());
    }
    job.emit(ToolEvent::Prompt {
        id: id.clone(),
        text: request.prompt,
    });
    let mut value = reply.value.lock().unwrap();
    while value.is_none() && !job.cancelled() {
        value = reply
            .ready
            .wait_timeout(value, Duration::from_millis(100))
            .unwrap()
            .0;
    }
    let response = if job.cancelled() { None } else { value.take() };
    drop(value);
    if let Ok(mut prompts) = job.prompts.lock() {
        prompts.remove(&id);
    }
    job.emit(ToolEvent::PromptClosed { id });
    if let Some(response) = response {
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        let _ = write_message(&mut stream, &AskpassResponse { response });
    }
}

#[cfg(windows)]
struct RunningTool {
    child: process::NativeProcess,
    readers: Vec<thread::JoinHandle<()>>,
    prompts: Vec<thread::JoinHandle<()>>,
    job: Arc<Job>,
}

#[cfg(windows)]
impl RunningTool {
    fn cleanup(&mut self) -> Result<(), String> {
        // An idle SFTP actor may be waiting for commands rather than reading
        // stdout. Signal stopping before joining it on natural SSH exit too.
        if self.job.sftp.is_some() && !self.job.cancelled() { self.job.cancel(EndReason::Failed, "SFTP 连接已断开；未自动重连或重传"); }
        let tree = self
            .child
            .wait_tree()
            .map_err(|error| format!("工具进程树清理失败：{error}"));
        if let Ok(mut credit) = self.job.credit.lock() {
            credit.draining = true;
            self.job.output_ready.notify_all();
        }
        let mut thread_failed = false;
        for reader in self.readers.drain(..) {
            thread_failed |= reader.join().is_err();
        }
        self.job.stopped.store(true, Ordering::Release);
        for prompt in self.prompts.drain(..) {
            thread_failed |= prompt.join().is_err();
        }
        tree?;
        if thread_failed {
            return Err("工具后台任务意外结束".into());
        }
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for RunningTool {
    fn drop(&mut self) {
        let _ = self.cleanup();
    }
}

#[cfg(windows)]
fn run_job(
    job: &Arc<Job>,
    request: &ToolRequest,
    files: Option<ConnectionFiles>,
) -> Result<Option<u32>, String> {
    use std::ffi::OsString;
    #[cfg(test)]
    let fail_after_spawn = files.as_ref().is_some_and(|files| files.fail_after_spawn);
    let identity = ssh::identity_path(&request.host, request.common_key_path.as_deref())?;
    let directory = tempfile::Builder::new()
        .prefix("suterm-tool-")
        .tempdir()
        .map_err(|error| error.to_string())?;
    let binary = ssh::engine::prepare(directory.path())?;
    let mut arguments: Vec<OsString> = [
        "-T",
        "-o",
        "RequestTTY=no",
        "-o",
        "BatchMode=no",
        "-o",
        "RemoteCommand=none",
        "-o",
        "SessionType=default",
        "-o",
        "ForkAfterAuthentication=no",
        "-o",
        "ClearAllForwardings=yes",
    ]
    .into_iter()
    .map(Into::into)
    .collect();
    if let Some(files) = files {
        arguments.extend(["-F".into(), files.config.into()]);
        if let Some(known_hosts) = files.known_hosts {
            arguments.extend([
                "-o".into(),
                format!("UserKnownHostsFile=\"{}\"", known_hosts.display()).into(),
                "-o".into(),
                "GlobalKnownHostsFile=NUL".into(),
            ]);
        }
    }
    if let Some(spec) = &request.forward {
        arguments.extend([
            "-N".into(),
            "-o".into(),
            "SessionType=none".into(),
            spec.kind.flag().into(),
            spec.argument().into(),
            "-o".into(),
            "ExitOnForwardFailure=yes".into(),
            "-o".into(),
            "PermitLocalCommand=no".into(),
            "-o".into(),
            "ControlMaster=no".into(),
            "-o".into(),
            "ControlPath=none".into(),
            "-o".into(),
            "ControlPersist=no".into(),
            "-o".into(),
            "ForwardAgent=no".into(),
            "-o".into(),
            "ForwardX11=no".into(),
        ]);
        // The exec-only SessionType=default above must not win OpenSSH's first-value rule.
        let index = arguments
            .iter()
            .position(|value| value == "SessionType=default")
            .unwrap();
        arguments[index] = "SessionType=none".into();
    }
    if request.sftp {
        let index = arguments.iter().position(|value| value == "SessionType=default").unwrap();
        arguments[index] = "SessionType=subsystem".into();
        arguments.extend(["-o".into(), "StdinNull=no".into()]);
    }
    arguments.extend(ssh::connection_arguments(
        &request.host,
        identity.as_deref(),
    )?);
    if request.sftp {
        arguments.push("sftp".into());
    } else if request.forward.is_none() {
        arguments.push(request.command.clone().into());
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|error| error.to_string())?;
    let endpoint = listener
        .local_addr()
        .map_err(|error| error.to_string())?
        .to_string();
    let token = process::capability().map_err(|error| error.to_string())?;
    let helper = std::env::current_exe().map_err(|error| error.to_string())?;
    #[cfg(test)]
    let helper = std::env::var_os("SUTERM_NATIVE_HELPER")
        .map(std::path::PathBuf::from)
        .unwrap_or(helper);
    // The Windows OpenSSH CRT reads SSH_ASKPASS as a narrow environment value.
    // Keep that value ASCII. Windows resolves the private helper directory via
    // the inherited Unicode PATH, including for external ProxyCommand clients.
    // A helper-only directory preserves the selection of other executables.
    let helper_name = "suterm-askpass.exe";
    let helper_directory = directory.path().join("askpass");
    std::fs::create_dir(&helper_directory).map_err(|error| error.to_string())?;
    std::fs::copy(&helper, helper_directory.join(helper_name))
        .map_err(|error| format!("无法准备工具认证助手：{error}"))?;
    let mut environment: Vec<_> = std::env::vars_os()
        .filter(|(name, _)| {
            let name = name.to_string_lossy();
            !name.eq_ignore_ascii_case("SSH_ASKPASS")
                && !name.eq_ignore_ascii_case("SSH_ASKPASS_REQUIRE")
                && !name.eq_ignore_ascii_case("SSH_ASKPASS_PROMPT")
                && !name.eq_ignore_ascii_case("SUTERM_BYTE_INPUT")
                && !name.eq_ignore_ascii_case("PATH")
                && !name.to_ascii_uppercase().starts_with("SUTERM_ASKPASS_")
                && !name.to_ascii_uppercase().starts_with("SUTERM_FORWARD_")
                && !name.to_ascii_uppercase().starts_with("SUTERM_REPORT_")
                && !name.eq_ignore_ascii_case("SUTERM_SFTP_MODE")
        })
        .collect();
    let inherited_path = std::env::var_os("PATH").unwrap_or_default();
    let search_path = std::env::join_paths(
        std::iter::once(helper_directory).chain(std::env::split_paths(&inherited_path)),
    )
    .map_err(|error| format!("无法准备工具进程搜索路径：{error}"))?;
    environment.extend([
        // ProxyCommand may launch an OpenSSH in another installation directory.
        // Its ASKPASS lookup must still find this job's private helper.
        ("PATH".into(), search_path),
        ("SSH_ASKPASS".into(), helper_name.into()),
        ("SSH_ASKPASS_REQUIRE".into(), "force".into()),
        ("SUTERM_ASKPASS_MODE".into(), "1".into()),
        ("SUTERM_ASKPASS_ENDPOINT".into(), endpoint.into()),
        ("SUTERM_ASKPASS_TOKEN".into(), token.clone().into()),
    ]);
    let forward_nonce = process::capability().map_err(|error| error.to_string())?;
    if request.forward.is_some() {
        environment.push(("SUTERM_FORWARD_NONCE".into(), forward_nonce.clone().into()));
    }
    if request.sftp { environment.push(("SUTERM_SFTP_MODE".into(), "1".into())); }
    environment.sort_by_key(|(name, _)| name.to_string_lossy().to_uppercase());
    if job.cancelled() {
        return Ok(None);
    }
    if job.expired() {
        job.cancel(EndReason::TimedOut, "工具作业已超时");
        return Ok(None);
    }
    if identity.is_none() { ssh::check_config_revision(request.expected_config_revision.as_deref())?; }
    let (child, input, stdout, stderr) = if request.sftp {
        let (child, input, stdout, stderr) = process::NativeProcess::spawn_duplex(&binary, &arguments, &environment)
            .map_err(|error| format!("无法启动 SFTP OpenSSH：{error}"))?;
        (child, Some(input), stdout, stderr)
    } else {
        let (child, stdout, stderr) = process::NativeProcess::spawn(&binary, &arguments, &environment)
            .map_err(|error| format!("无法启动工具 OpenSSH：{error}"))?;
        (child, None, stdout, stderr)
    };
    let mut running = RunningTool {
        child,
        readers: Vec::new(),
        prompts: Vec::new(),
        job: job.clone(),
    };
    job.emit(ToolEvent::Started {
        pid: running.child.pid,
    });
    #[cfg(test)]
    if fail_after_spawn {
        return Err("合成故障发生于受管进程启动后".into());
    }
    let mut pipes = vec![("stderr", stderr)];
    if let Some(input) = input {
        let worker_job = job.clone();
        running.readers.push(thread::Builder::new().name("suterm-sftp".into()).spawn(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| crate::sftp_files::run(&worker_job, stdout, input)));
            let message = match result { Ok(Ok(())) => "SFTP 连接已结束".into(), Ok(Err(message)) => message, Err(_) => "SFTP 后台任务意外结束".into() };
            if !worker_job.cancelled() { worker_job.cancel(EndReason::Failed, &message); }
        }).map_err(|error| error.to_string())?);
    } else { pipes.push(("stdout", stdout)); }
    for (name, mut reader) in pipes {
        let output_job = job.clone();
        let mut ready_parser = request
            .forward
            .as_ref()
            .filter(|_| name == "stdout")
            .map(|spec| ReadyParser::new(spec, &forward_nonce));
        running.readers.push(
            thread::Builder::new()
                .name(format!("suterm-tool-{name}"))
                .spawn(move || {
                    let mut buffer = [0; 16384];
                    loop {
                        match reader.read(&mut buffer) {
                            Ok(0) => {
                                if let Some(parser) = &ready_parser {
                                    if let Err(message) = parser.finish() {
                                        output_job.cancel(EndReason::Failed, &message);
                                    }
                                }
                                break;
                            }
                            Ok(length) => {
                                if let Some(parser) = &mut ready_parser {
                                    match parser.feed(&buffer[..length]) {
                                        Ok(Some(ready)) => output_job.forward_ready(ready),
                                        Ok(None) => {}
                                        Err(message) => {
                                            output_job.cancel(EndReason::Failed, &message)
                                        }
                                    }
                                } else {
                                    output_job.output(name, &buffer[..length]);
                                }
                            }
                            Err(error) => {
                                output_job.cancel(
                                    EndReason::Failed,
                                    &format!("工具输出读取失败：{error}"),
                                );
                                break;
                            }
                        }
                    }
                })
                .map_err(|error| format!("无法启动工具输出任务：{error}"))?,
        );
    }
    let result = loop {
        running.prompts.retain(|thread| !thread.is_finished());
        // Bound accepted helper work. OpenSSH normally waits for one prompt.
        if running.prompts.len() < 16 {
            match listener.accept() {
                Ok((stream, _)) => {
                    let prompt_job = job.clone();
                    let prompt_token = token.clone();
                    running.prompts.push(
                        thread::Builder::new()
                            .name("suterm-tool-prompt".into())
                            .spawn(move || serve_prompt(stream, prompt_job, &prompt_token))
                            .map_err(|error| format!("无法启动工具认证任务：{error}"))?,
                    );
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(error) => {
                    job.cancel(EndReason::Failed, &format!("认证服务不可用：{error}"));
                }
            }
        }
        if job.expired() {
            job.cancel(EndReason::TimedOut, "工具作业已超时");
        }
        if job.cancelled() {
            running.child.terminate();
        }
        match running.child.try_wait() {
            Ok(Some(code)) => break Ok(Some(code)),
            Err(error) => {
                running.child.terminate();
                break Err(error.to_string());
            }
            Ok(None) => thread::sleep(Duration::from_millis(10)),
        }
    };
    running.cleanup()?;
    drop(listener);
    drop(running);
    drop(directory);
    result
}

#[cfg(not(windows))]
fn run_job(
    _: &Arc<Job>,
    _: &ToolRequest,
    _: Option<ConnectionFiles>,
) -> Result<Option<u32>, String> {
    Err("工具连接当前需要 Windows 桌面应用".into())
}

#[tauri::command]
pub fn tool_start(
    state: State<'_, ToolJobs>,
    request: ToolRequest,
    on_event: Channel<ToolEvent>,
) -> Result<(), String> {
    state.start(request, Arc::new(move |event| on_event.send(event).is_ok()))
}
#[tauri::command]
pub fn tool_cancel(state: State<'_, ToolJobs>, job_id: String) {
    state.cancel(&job_id);
}
#[tauri::command]
pub fn tool_respond(
    state: State<'_, ToolJobs>,
    job_id: String,
    prompt_id: String,
    response: String,
) -> Result<(), String> {
    state.respond(&job_id, &prompt_id, response)
}
#[tauri::command]
pub fn tool_ack(state: State<'_, ToolJobs>, job_id: String, sequence: u64) -> Result<(), String> {
    state.ack(&job_id, sequence)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn metadata_job(sink: EventSink) -> Arc<Job> {
        Arc::new(Job { sink, deadline:Mutex::new(None),local_port:None,ready:AtomicBool::new(false),stopped:AtomicBool::new(false),reason:Mutex::new(None),credit:Mutex::new(Credit::default()),output_ready:Condvar::new(),emission:Mutex::new(()),prompts:Mutex::new(HashMap::new()),sftp:Some(Arc::new(crate::sftp_files::Control::default())) })
    }
    #[test]
    fn sftp_metadata_credit_stays_bounded_and_draining_unblocks_worker() {
        let (sender,receiver)=mpsc::channel(); let job=metadata_job(Arc::new(move |event|sender.send(event).is_ok()));
        let worker_job=job.clone(); let worker=thread::spawn(move || {
            for _ in 0..200 { worker_job.sftp_event(crate::sftp_files::Event::Error { message:"x".repeat(4096) }); }
        });
        let began=Instant::now();
        loop {
            let mut credit=job.credit.lock().unwrap();
            assert!(credit.bytes<=OUTPUT_WINDOW);
            if credit.waiting_bytes.is_some() { credit.draining=true; job.output_ready.notify_all(); break; }
            drop(credit); assert!(began.elapsed()<Duration::from_secs(3)); thread::sleep(Duration::from_millis(5));
        }
        worker.join().unwrap();
        let emitted=receiver.try_iter().count(); assert!(emitted>0 && emitted<200);
        assert!(job.credit.lock().unwrap().bytes<=OUTPUT_WINDOW);
    }
    #[test]
    fn sftp_metadata_ack_resumes_and_finished_snapshots_outlive_slot() {
        let (sender,receiver)=mpsc::channel(); let job=metadata_job(Arc::new(move |event|sender.send(event).is_ok()));
        let jobs=ToolJobs::default(); { let mut registry=jobs.registry.lock().unwrap(); registry.jobs.insert("sftp".into(),job.clone()); registry.in_flight=1; }
        let worker_job=job.clone(); let worker=thread::spawn(move || { for _ in 0..100 { worker_job.sftp_event(crate::sftp_files::Event::Error { message:"x".repeat(4096) }); } });
        for _ in 0..100 { let ToolEvent::Sftp { sequence,.. }=receiver.recv_timeout(Duration::from_secs(3)).unwrap() else { panic!("wrong event") }; jobs.ack("sftp",sequence).unwrap(); }
        worker.join().unwrap(); assert_eq!(job.credit.lock().unwrap().bytes,0);
        drop(Reservation { owner:jobs.clone(),id:"sftp".into(),job });
        assert!(jobs.registry.lock().unwrap().jobs.is_empty()); assert!(jobs.sftp_snapshot("sftp",0).is_ok());
    }
    #[test]
    fn sftp_uses_the_same_sixteen_registered_slots() {
        let jobs=ToolJobs::default(); let job=metadata_job(Arc::new(|_|true));
        { let mut registry=jobs.registry.lock().unwrap(); for index in 0..16 { registry.jobs.insert(format!("held-{index}"),job.clone()); } }
        let host=serde_json::from_value(serde_json::json!({"address":"127.0.0.1","port":22,"user":"fixture","auth":"default"})).unwrap();
        let request=ToolRequest{job_id:"seventeenth".into(),host,common_key_path:None,forward:None,command:String::new(),timeout_ms:None,output_budget:4096,sftp:true,sftp_target:None,expected_config_revision:None};
        assert_eq!(jobs.start(request,Arc::new(|_|true)).unwrap_err(),"工具作业数量已达到上限");
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct NativeCase {
        #[serde(flatten)]
        request: ToolRequest,
        #[serde(default)]
        answers: Vec<String>,
        #[serde(default)]
        cancel_on_prompt: bool,
        #[serde(default)]
        reset_on_prompt: bool,
        #[serde(default)]
        shutdown_on_prompt: bool,
        #[serde(default)]
        cancel_immediately: bool,
        #[serde(default)]
        cancel_after_stdout_bytes: Option<usize>,
        #[serde(default)]
        cancel_after_ready_ms: Option<u64>,
        #[serde(default)]
        restart_on_finish: bool,
        #[serde(default)]
        expected_start_error: bool,
        #[serde(default)]
        cancel_when_backpressured: bool,
        #[serde(default)]
        ack_delay_ms: u64,
        #[serde(default)]
        known_hosts: Option<std::path::PathBuf>,
        #[serde(default)]
        fail_after_spawn: bool,
    }
    #[derive(Deserialize)]
    struct NativePlan {
        config: std::path::PathBuf,
        output: std::path::PathBuf,
        cases: Vec<NativeCase>,
    }

    #[cfg(windows)]
    fn native_process_running(pid: u32) -> bool {
        use std::ffi::c_void;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn WaitForSingleObject(handle: *mut c_void, timeout: u32) -> u32;
            fn CloseHandle(handle: *mut c_void) -> i32;
        }
        unsafe {
            let handle = OpenProcess(0x00100000, 0, pid);
            assert!(!handle.is_null(), "cannot inspect owned native SSH process");
            let running = WaitForSingleObject(handle, 0) == 258;
            CloseHandle(handle);
            running
        }
    }

    // Invoked by tests/native/tools-exec.py with a loopback-only fixture plan.
    // Production ToolJobs owns process creation, ASKPASS, cancellation and cleanup.
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn native_fixture() {
        let path = std::env::var_os("SUTERM_NATIVE_PLAN").expect("SUTERM_NATIVE_PLAN");
        let plan: NativePlan = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let (sender, receiver) = mpsc::channel();
        let jobs = ToolJobs::default();
        let mut cases = HashMap::new();
        let mut native_pids = HashMap::new();
        let mut ready_times: HashMap<String, Instant> = HashMap::new();
        let mut restarted = std::collections::HashSet::new();
        let mut blocked_since = HashMap::new();
        let mut stdout_bytes = HashMap::new();
        let mut events = std::io::BufWriter::new(std::fs::File::create(plan.output).unwrap());
        let started = Instant::now();
        for case in plan.cases {
            let id = case.request.job_id.clone();
            let sink_id = id.clone();
            let sink_sender = sender.clone();
            let immediate = case.cancel_immediately;
            let request = ToolRequest {
                job_id: id.clone(),
                host: case.request.host.clone(),
                common_key_path: case.request.common_key_path.clone(),
                expected_config_revision: case.request.expected_config_revision.clone(),
                forward: case.request.forward.clone(),
                command: case.request.command.clone(),
                timeout_ms: case.request.timeout_ms,
                output_budget: case.request.output_budget,
                sftp: false, sftp_target: None,
            };
            let start_result = jobs.start_internal(
                request,
                Arc::new(move |event| sink_sender.send((sink_id.clone(), event)).is_ok()),
                Some(ConnectionFiles {
                    config: plan.config.clone(),
                    known_hosts: case.known_hosts.clone(),
                    fail_after_spawn: case.fail_after_spawn,
                }),
            );
            if case.expected_start_error {
                let message = start_result.expect_err("expected native start rejection");
                sender
                    .send((
                        id.clone(),
                        ToolEvent::Finished {
                            reason: EndReason::Failed,
                            exit_code: None,
                            message,
                        },
                    ))
                    .unwrap();
            } else {
                start_result.unwrap();
            }
            if immediate {
                jobs.cancel(&id);
            }
            cases.insert(id, (case, 0usize, false));
        }
        let mut finished = 0;
        while finished < cases.len() && started.elapsed() < Duration::from_secs(90) {
            for (id, (case, _, cancelled)) in &mut cases {
                if !*cancelled
                    && ready_times.get(id).is_some_and(|at| {
                        case.cancel_after_ready_ms
                            .is_some_and(|ms| at.elapsed() >= Duration::from_millis(ms))
                    })
                {
                    jobs.cancel(id);
                    *cancelled = true;
                }
                let mut backpressured = false;
                if case.cancel_when_backpressured && !*cancelled {
                    let job = jobs.registry.lock().unwrap().jobs.get(id).cloned();
                    if let Some(job) = job {
                        let credit = job.credit.lock().unwrap();
                        if let Some(next_bytes) = credit.waiting_bytes {
                            // This case never ACKs output. Observe an actual blocked
                            // next packet continuously for 250 ms before cancellation.
                            let blocked =
                                blocked_since.entry(id.clone()).or_insert_with(Instant::now);
                            if blocked.elapsed() >= Duration::from_millis(250) {
                                assert!(credit.bytes > 0);
                                assert!(!credit.draining);
                                assert!(credit.bytes + next_bytes > OUTPUT_WINDOW);
                                let pid =
                                    *native_pids.get(id).expect("missing native started event");
                                assert!(native_process_running(pid));
                                serde_json::to_writer(
                                    &mut events,
                                    &serde_json::json!({
                                        "jobId": id,
                                        "event": {
                                            "type": "testBackpressure",
                                            "pendingBytes": credit.bytes,
                                            "nextBytes": next_bytes,
                                            "windowBytes": OUTPUT_WINDOW,
                                            "draining": credit.draining,
                                            "ackCount": 0,
                                            "blockedMs": blocked.elapsed().as_millis(),
                                            "pid": pid,
                                            "processRunning": true
                                        }
                                    }),
                                )
                                .unwrap();
                                writeln!(events).unwrap();
                                events.flush().unwrap();
                                backpressured = true;
                            }
                        } else {
                            blocked_since.remove(id);
                        }
                    }
                }
                if !*cancelled && backpressured {
                    jobs.cancel(id);
                    *cancelled = true;
                }
            }
            let Ok((id, event)) = receiver.recv_timeout(Duration::from_millis(10)) else {
                continue;
            };
            serde_json::to_writer(
                &mut events,
                &serde_json::json!({"jobId": id, "event": event}),
            )
            .unwrap();
            writeln!(events).unwrap();
            events.flush().unwrap();
            let (case, answer_index, cancelled) = cases.get_mut(&id).unwrap();
            match event {
                ToolEvent::Ready { .. } => {
                    ready_times.insert(id.clone(), Instant::now());
                }
                ToolEvent::Started { pid } => {
                    native_pids.insert(id.clone(), pid);
                }
                ToolEvent::Prompt { id: prompt, .. } => {
                    if case.reset_on_prompt {
                        jobs.reset_page();
                        assert!(jobs.respond(&id, &prompt, "expired".into()).is_err());
                    } else if case.shutdown_on_prompt {
                        jobs.shutdown();
                        assert!(jobs.respond(&id, &prompt, "expired".into()).is_err());
                    } else if case.cancel_on_prompt {
                        jobs.cancel(&id);
                        assert!(jobs.respond(&id, &prompt, "expired".into()).is_err());
                    } else if let Some(answer) = case.answers.get(*answer_index) {
                        jobs.respond(&id, &prompt, answer.clone()).unwrap();
                        *answer_index += 1;
                        assert!(jobs.respond(&id, &prompt, "late duplicate".into()).is_err());
                    }
                }
                ToolEvent::Output {
                    sequence,
                    stream,
                    data,
                } => {
                    if case.cancel_when_backpressured {
                        continue;
                    }
                    if case.ack_delay_ms > 0 {
                        thread::sleep(Duration::from_millis(case.ack_delay_ms));
                    }
                    jobs.ack(&id, sequence).unwrap();
                    if stream == "stdout" {
                        let received = stdout_bytes.entry(id.clone()).or_insert(0usize);
                        *received += data.len();
                        if !*cancelled
                            && case
                                .cancel_after_stdout_bytes
                                .is_some_and(|budget| *received >= budget)
                        {
                            jobs.cancel(&id);
                            *cancelled = true;
                        }
                    }
                }
                ToolEvent::Finished { .. } => {
                    if case.restart_on_finish && restarted.insert(id.clone()) {
                        let sink_sender = sender.clone();
                        let sink_id = id.clone();
                        ready_times.remove(&id);
                        *cancelled = false;
                        *answer_index = 0;
                        jobs.start_internal(
                            case.request.clone(),
                            Arc::new(move |event| {
                                sink_sender.send((sink_id.clone(), event)).is_ok()
                            }),
                            Some(ConnectionFiles {
                                config: plan.config.clone(),
                                known_hosts: case.known_hosts.clone(),
                                fail_after_spawn: false,
                            }),
                        )
                        .unwrap();
                    } else {
                        finished += 1;
                    }
                }
                _ => {}
            }
        }
        assert!(
            jobs.shutdown_and_wait(Duration::from_secs(10)),
            "native tool cleanup did not complete"
        );
        assert_eq!(
            finished,
            cases.len(),
            "not every native job produced a final result"
        );
        assert!(jobs.registry.lock().unwrap().jobs.is_empty());
        for (case, _, cancelled) in cases.values() {
            if case.cancel_when_backpressured {
                assert!(
                    *cancelled,
                    "did not cancel while the output reader was blocked"
                );
            }
        }
    }
}
