#[path = "ai_assistant_profile.rs"]
mod profile;
#[path = "ai_assistant_wire.rs"]
mod wire;

use futures_util::future::{select, Either};
use profile::{ModelsInput, ProfileInput, ProfileMetadata, Snapshot, Store};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    pin::pin,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::oneshot;
use uuid::Uuid;
use wire::{client, text_control, Transport, CHAT_LIMITS, TEST_LIMITS};

const MAX_MESSAGES: usize = 9;
const MAX_MESSAGE_BYTES: usize = 48 * 1024;
const MAX_HISTORY_BYTES: usize = 64 * 1024;
const MAX_ACTIVE_REQUESTS: usize = 4;
const MAX_RECENT_REQUESTS: usize = 1024;
const RECENT_REQUEST_AGE: Duration = Duration::from_secs(180);
const CANCELLED: &str = "助手请求已停止。";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatRequest {
    request_id: Uuid,
    revision: Uuid,
    messages: Vec<Message>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Message {
    role: Role,
    content: String,
}

#[derive(Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ChatEvent {
    Delta { text: String },
    Done { done: bool },
}

#[derive(Serialize)]
struct CompletionBody<'a> {
    model: &'a str,
    messages: &'a [Message],
    stream: bool,
    max_tokens: u32,
}

fn request_body(model: &str, messages: &[Message], stream: bool) -> Result<Vec<u8>, String> {
    if messages.is_empty()
        || messages.len() > MAX_MESSAGES
        || messages.len() % 2 == 0
        || messages.iter().enumerate().any(|(index, message)| {
            (index % 2 == 0) != (message.role == Role::User)
                || message.content.trim().is_empty()
                || message.content.len() > MAX_MESSAGE_BYTES
                || message.content.chars().any(text_control)
        })
        || messages
            .iter()
            .map(|message| message.content.len())
            .sum::<usize>()
            > MAX_HISTORY_BYTES
    {
        return Err("助手问题或对话历史超过预算，或包含无效内容。".into());
    }
    serde_json::to_vec(&CompletionBody {
        model,
        messages,
        stream,
        max_tokens: if stream { 1024 } else { 1 },
    })
    .map_err(|_| "无法编码助手请求。".into())
}

#[derive(Default)]
pub struct Requests(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    active: HashMap<Uuid, Arc<RequestControl>>,
    recent: VecDeque<(Uuid, Instant)>,
}

#[derive(Default)]
struct RequestControl(Mutex<Option<oneshot::Sender<()>>>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

impl Registry {
    fn purge_recent(&mut self) {
        let now = Instant::now();
        while self
            .recent
            .front()
            .is_some_and(|(_, started)| now.duration_since(*started) >= RECENT_REQUEST_AGE)
        {
            self.recent.pop_front();
        }
    }

    fn was_closed(&self, id: Uuid) -> bool {
        self.recent.iter().any(|(closed, _)| *closed == id)
    }

    fn remember_closed(&mut self, id: Uuid) {
        self.purge_recent();
        if !self.was_closed(id) {
            if self.recent.len() == MAX_RECENT_REQUESTS {
                self.recent.pop_front();
            }
            self.recent.push_back((id, Instant::now()));
        }
    }
}

impl Requests {
    fn register(&self, id: Uuid) -> Result<(Request<'_>, oneshot::Receiver<()>), String> {
        let mut registry = lock(&self.0);
        registry.purge_recent();
        if registry.was_closed(id) {
            return Err(CANCELLED.into());
        }
        if registry.active.contains_key(&id) {
            return Err("助手请求标识已在使用。".into());
        }
        if registry.active.len() >= MAX_ACTIVE_REQUESTS {
            return Err("同时运行的助手请求过多。".into());
        }
        let (sender, receiver) = oneshot::channel();
        let control = Arc::new(RequestControl(Mutex::new(Some(sender))));
        registry.active.insert(id, control.clone());
        Ok((
            Request {
                registry: self,
                id,
                control,
            },
            receiver,
        ))
    }

    fn cancel(&self, id: Uuid) {
        let mut registry = lock(&self.0);
        if let Some(control) = registry.active.get(&id) {
            control.cancel();
        } else {
            // IPC cancellation can arrive before the async stream command has
            // been polled. Remember that UUID before either can start I/O.
            registry.remember_closed(id);
        }
    }

    pub fn cancel_all(&self) {
        for control in lock(&self.0).active.values() {
            control.cancel();
        }
    }
}

impl RequestControl {
    fn cancel(&self) {
        if let Some(sender) = lock(&self.0).take() {
            let _ = sender.send(());
        }
    }
}

struct Request<'a> {
    registry: &'a Requests,
    id: Uuid,
    control: Arc<RequestControl>,
}

impl Request<'_> {
    fn emit(&self, channel: &Channel<ChatEvent>, event: ChatEvent) -> Result<(), String> {
        let sender = lock(&self.control.0);
        if sender.is_none() {
            return Err(CANCELLED.into());
        }
        channel
            .send(event)
            .map_err(|_| "助手回复窗口已关闭。".into())
    }
}

impl Drop for Request<'_> {
    fn drop(&mut self) {
        let mut registry = lock(&self.registry.0);
        registry.active.remove(&self.id);
        registry.remember_closed(self.id);
    }
}

async fn cancellable<T>(
    cancelled: oneshot::Receiver<()>,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match select(cancelled, pin!(work)).await {
        Either::Left(_) => Err(CANCELLED.into()),
        Either::Right((result, _)) => result,
    }
}

#[tauri::command]
pub async fn assistant_profile_get(app: AppHandle) -> Result<Option<ProfileMetadata>, String> {
    let _lock = Store::lock()?;
    Store::for_app(&app)?.get()
}

#[tauri::command]
pub async fn assistant_profile_save(
    app: AppHandle,
    requests: State<'_, Requests>,
    profile: ProfileInput,
) -> Result<ProfileMetadata, String> {
    let _lock = Store::lock()?;
    let (metadata, changed) = Store::for_app(&app)?.save(profile)?;
    if changed {
        requests.cancel_all();
    }
    Ok(metadata)
}

#[tauri::command]
pub async fn assistant_profile_models(
    app: AppHandle,
    input: ModelsInput,
) -> Result<Vec<String>, String> {
    let (endpoint, api_key) = {
        let _lock = Store::lock()?;
        Store::for_app(&app)?.models_request(input)?
    };
    Transport::list_models(
        &client(true)?,
        endpoint,
        api_key.as_ref().map(|key| key.as_str()),
        TEST_LIMITS,
    )
    .await
}

#[tauri::command]
pub async fn assistant_profile_test(app: AppHandle, revision: Uuid) -> Result<(), String> {
    let Snapshot {
        endpoint,
        model,
        api_key,
    } = {
        let _lock = Store::lock()?;
        Store::for_app(&app)?.snapshot(revision)?
    };
    let messages = [Message {
        role: Role::User,
        content: "ping".into(),
    }];
    let body = request_body(&model, &messages, false)?;
    Transport::open(
        &client(true)?,
        endpoint,
        api_key.as_ref().map(|key| key.as_str()),
        body,
        false,
        TEST_LIMITS,
    )
    .await?
    .check()
    .await
}

#[tauri::command]
pub async fn assistant_chat_stream(
    app: AppHandle,
    requests: State<'_, Requests>,
    request: ChatRequest,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    let (snapshot, active, cancelled) = {
        let _lock = Store::lock()?;
        let (active, cancelled) = requests.register(request.request_id)?;
        let snapshot = Store::for_app(&app)?.snapshot(request.revision)?;
        (snapshot, active, cancelled)
    };
    let body = request_body(&snapshot.model, &request.messages, true)?;
    let Snapshot {
        endpoint, api_key, ..
    } = snapshot;
    cancellable(cancelled, async {
        let transport = Transport::open(
            &client(true)?,
            endpoint,
            api_key.as_ref().map(|key| key.as_str()),
            body,
            true,
            CHAT_LIMITS,
        )
        .await?;
        drop(api_key);
        transport
            .chat(|text| active.emit(&on_event, ChatEvent::Delta { text }))
            .await?;
        active.emit(&on_event, ChatEvent::Done { done: true })
    })
    .await
}

#[tauri::command]
pub fn assistant_chat_cancel(requests: State<'_, Requests>, request_id: Uuid) {
    requests.cancel(request_id);
}

#[cfg(test)]
#[path = "ai_assistant_tests.rs"]
mod tests;
