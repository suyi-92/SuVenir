pub mod context;
pub mod credentials;
pub mod history;
pub mod providers;
pub mod sse;
pub mod tools;

use crate::context::{
    compile_provider_request_with_context, compute_portable_history_hash, StoredContinuation,
    ADAPTER_VERSION,
};
use crate::credentials::{validate_endpoint, SecretStore};
use crate::history::HistoryStore;
use crate::providers::{
    probe_provider, stream_provider_response, CompletedToolCall, StreamTermination,
};
use crate::tools::{ExecutionPermit, NoopToolProvider, ToolCallRequest, ToolProvider};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sudex_protocol::{
    ActionState, ApprovalChoice, ConversationItem, CreateThreadInput, HistoryOverview,
    HistorySearchResult, ModelSelection, NoticeTone, OperationState, ProviderProfile,
    ProviderTestResult, RespondApprovalInput, RuntimeEvent, RuntimeEventPayload, SaveProviderInput,
    SelectModelInput, SelectModelResult, SetWorkspaceInput, StartTurnInput, StartTurnOutcome,
    ThreadSnapshot, ThreadSummary, TurnRecord, TurnStatus, WorkspaceInfo,
};
use tokio::sync::{broadcast, oneshot, watch, Notify};

const EVENT_RING_CAPACITY: usize = 2048;
pub const MAX_TOOL_ROUNDS: usize = 16;
const MAX_ACTION_OUTPUT_TEXT_BYTES: usize = 32 * 1024;

struct PendingApprovalGate {
    approval_item_id: String,
    approval_id: String,
    plan_digest: String,
    approval_category: String,
    workspace_root: Option<String>,
    tx: oneshot::Sender<ApprovalChoice>,
}

struct ActiveTurnState {
    turn_id: String,
    assistant_item_id: Option<String>,
    cancel_tx: watch::Sender<bool>,
    live_text: Arc<Mutex<String>>,
    pending_approval: Option<PendingApprovalGate>,
}

/// Unified coordination lock holding both persistent SQLite store and in-memory
/// running turn handles so all turn start, idempotency deduplication, model
/// switching, approval gates, and turn teardown transitions execute atomically
/// with zero lock inversion or TOCTOU gaps.
struct RuntimeCoordState {
    store: HistoryStore,
    running_turns: HashMap<String, ActiveTurnState>,
    /// `(thread_id, workspace_root, approval_category)` session-level grants
    thread_approvals: HashSet<(String, Option<String>, String)>,
}

impl RuntimeCoordState {
    fn running_thread_ids(&self) -> HashSet<String> {
        self.running_turns.keys().cloned().collect()
    }

    fn load_snapshot_with_live_overlay(
        &self,
        thread_id: &str,
        latest_seq: u64,
    ) -> Result<Option<ThreadSnapshot>, String> {
        let Some(mut snapshot) = self.store.load_snapshot(thread_id, latest_seq)? else {
            return Ok(None);
        };
        if let Some(active) = self.running_turns.get(thread_id) {
            if let Some(active_item_id) = active.assistant_item_id.as_deref() {
                if let Ok(live_buf) = active.live_text.lock() {
                    for item in &mut snapshot.items {
                        if let ConversationItem::AssistantMessage {
                            id,
                            text,
                            streaming,
                            ..
                        } = item
                        {
                            if *id == active_item_id {
                                *text = live_buf.clone();
                                *streaming = true;
                            }
                        }
                    }
                }
            }
        }
        Ok(Some(snapshot))
    }
}

pub struct SuDexRuntime {
    state: Mutex<RuntimeCoordState>,
    secrets: Arc<dyn SecretStore>,
    tools: Arc<dyn ToolProvider>,
    http: reqwest::Client,
    http_loopback: reqwest::Client,
    seq_counter: AtomicU64,
    id_counter: AtomicU64,
    event_ring: Mutex<VecDeque<RuntimeEvent>>,
    event_tx: broadcast::Sender<RuntimeEvent>,
    turn_done_notify: Notify,
}

impl SuDexRuntime {
    pub fn open(
        db_path: &Path,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
    ) -> Result<Arc<Self>, String> {
        let store = HistoryStore::open(db_path, secrets.as_ref(), now_millis())?;
        Self::from_store(store, secrets, tools)
    }

    pub fn open_in_memory(
        secrets: Arc<dyn SecretStore>,
        tools: Option<Arc<dyn ToolProvider>>,
    ) -> Result<Arc<Self>, String> {
        let tool_impl = tools.unwrap_or_else(|| Arc::new(NoopToolProvider));
        let store = HistoryStore::open_in_memory(secrets.as_ref(), now_millis())?;
        Self::from_store(store, secrets, tool_impl)
    }

    fn from_store(
        store: HistoryStore,
        secrets: Arc<dyn SecretStore>,
        tools: Arc<dyn ToolProvider>,
    ) -> Result<Arc<Self>, String> {
        if let Ok(Some(saved_ws)) = store.get_metadata("workspace_root") {
            let trimmed = saved_ws.trim();
            if !trimmed.is_empty() {
                let _ = tools.set_workspace(Some(trimmed.to_string()));
            }
        }
        let http = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))?;
        let http_loopback = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| format!("初始化本地回环 HTTP 客户端失败：{e}"))?;
        let (event_tx, _) = broadcast::channel(512);
        Ok(Arc::new(Self {
            state: Mutex::new(RuntimeCoordState {
                store,
                running_turns: HashMap::new(),
                thread_approvals: HashSet::new(),
            }),
            secrets,
            tools,
            http,
            http_loopback,
            seq_counter: AtomicU64::new(0),
            id_counter: AtomicU64::new(1),
            event_ring: Mutex::new(VecDeque::with_capacity(EVENT_RING_CAPACITY)),
            event_tx,
            turn_done_notify: Notify::new(),
        }))
    }

    fn http_for(&self, provider: &ProviderProfile) -> &reqwest::Client {
        let is_loopback = validate_endpoint(&provider.endpoint)
            .map(|v| v.is_local_loopback)
            .unwrap_or(false);
        if is_loopback {
            &self.http_loopback
        } else {
            &self.http
        }
    }

    pub fn get_workspace(&self) -> WorkspaceInfo {
        self.tools.workspace_info()
    }

    pub fn set_workspace(&self, input: SetWorkspaceInput) -> Result<WorkspaceInfo, String> {
        let cleaned = input
            .root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let info = {
            let guard = self
                .state
                .lock()
                .map_err(|_| "运行态存储锁异常".to_string())?;
            if !guard.running_turns.is_empty() {
                return Err(
                    "当前有正在运行或等待审批的对话轮次，请先等待完成或点击停止后再切换工作区"
                        .into(),
                );
            }
            let updated = self.tools.set_workspace(cleaned)?;
            let _ = guard.store.set_metadata(
                "workspace_root",
                updated.root_path.as_deref(),
                now_millis(),
            );
            updated
        };

        self.emit_event(
            "",
            RuntimeEventPayload::WorkspaceUpdated {
                workspace: info.clone(),
            },
        );
        Ok(info)
    }

    fn next_id(&self, prefix: &str) -> String {
        let n = self.id_counter.fetch_add(1, Ordering::Relaxed);
        format!("{prefix}-{}-{n}", now_millis())
    }

    fn current_seq(&self) -> u64 {
        self.seq_counter.load(Ordering::SeqCst)
    }

    fn emit_event(&self, thread_id: impl Into<String>, payload: RuntimeEventPayload) -> RuntimeEvent {
        let seq = self.seq_counter.fetch_add(1, Ordering::SeqCst) + 1;
        let event = RuntimeEvent {
            seq,
            thread_id: thread_id.into(),
            timestamp: now_millis(),
            payload,
        };
        if let Ok(mut ring) = self.event_ring.lock() {
            if ring.len() >= EVENT_RING_CAPACITY {
                ring.pop_front();
            }
            ring.push_back(event.clone());
        }
        let _ = self.event_tx.send(event.clone());
        event
    }

    pub fn subscribe(&self) -> broadcast::Receiver<RuntimeEvent> {
        self.event_tx.subscribe()
    }

    pub fn events_after(&self, thread_id: Option<&str>, after_seq: u64) -> Vec<RuntimeEvent> {
        let Ok(ring) = self.event_ring.lock() else {
            return Vec::new();
        };
        ring.iter()
            .filter(|ev| ev.seq > after_seq && thread_id.map(|t| ev.thread_id == t).unwrap_or(true))
            .cloned()
            .collect()
    }

    pub fn list_providers(&self) -> Result<Vec<ProviderProfile>, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.store.list_providers(self.secrets.as_ref())
    }

    pub fn save_provider(&self, input: SaveProviderInput) -> Result<ProviderProfile, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("服务商名称不能为空".into());
        }
        let validated = validate_endpoint(&input.endpoint)?;
        if input.models.is_empty() {
            return Err("请至少保留一个可用模型".into());
        }
        let cleaned_models: Vec<_> = input
            .models
            .into_iter()
            .filter_map(|m| {
                let id = m.id.trim().to_string();
                let label = m.label.trim().to_string();
                if id.is_empty() {
                    None
                } else {
                    Some(sudex_protocol::ModelOption {
                        label: if label.is_empty() { id.clone() } else { label },
                        id,
                    })
                }
            })
            .collect();
        if cleaned_models.is_empty() {
            return Err("模型标识不能为空".into());
        }

        let default_model = if cleaned_models.iter().any(|m| m.id == input.default_model) {
            input.default_model.trim().to_string()
        } else {
            cleaned_models[0].id.clone()
        };

        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(existing_id) => existing_id.to_string(),
            None => self.next_id("provider"),
        };

        let existing = guard.store.get_provider(&id, self.secrets.as_ref())?;
        let sort_order = if existing.is_some() {
            guard
                .store
                .list_providers(self.secrets.as_ref())?
                .iter()
                .position(|p| p.id == id)
                .unwrap_or(0) as i64
        } else {
            guard.store.next_provider_sort_order()?
        };

        if input.clear_api_key {
            self.secrets.delete_api_key(&id)?;
        } else if let Some(new_key) = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.secrets.set_api_key(&id, new_key)?;
        }

        let has_api_key = self.secrets.has_api_key(&id)?;
        let external_consent_granted = if validated.is_local_loopback {
            true
        } else if let Some(prev) = &existing {
            if prev.endpoint == validated.normalized {
                prev.external_consent_granted
            } else {
                false
            }
        } else {
            false
        };

        let profile = ProviderProfile {
            id: id.clone(),
            name: name.to_string(),
            protocol: input.protocol,
            endpoint: validated.normalized,
            has_api_key,
            is_local_loopback: validated.is_local_loopback,
            models: cleaned_models,
            default_model,
            external_consent_granted,
            verified_at: existing.and_then(|p| p.verified_at),
            capabilities: input
                .capabilities
                .or_else(|| {
                    guard
                        .store
                        .get_provider(&id, self.secrets.as_ref())
                        .ok()
                        .flatten()
                        .map(|p| p.capabilities)
                })
                .unwrap_or_default(),
        };

        guard
            .store
            .upsert_provider_row(&profile, sort_order, now_millis())?;
        Ok(profile)
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<(), String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let all = guard.store.list_providers(self.secrets.as_ref())?;
        if all.len() <= 1 {
            return Err("至少需要保留一个服务商配置".into());
        }
        if !all.iter().any(|p| p.id == provider_id) {
            return Err("未找到指定服务商".into());
        }
        self.secrets.delete_api_key(provider_id)?;
        guard.store.delete_provider(provider_id)?;
        Ok(())
    }

    pub async fn test_provider(&self, provider_id: &str) -> Result<ProviderTestResult, String> {
        let (provider, api_key) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let provider = guard
                .store
                .get_provider(provider_id, self.secrets.as_ref())?
                .ok_or_else(|| format!("未找到服务商：{provider_id}"))?;
            let key = self.secrets.get_api_key(provider_id)?;
            (provider, key)
        };

        match probe_provider(
            self.http_for(&provider),
            &provider,
            api_key.as_deref().map(String::as_str),
        )
        .await
        {
            Ok((latency_ms, message)) => {
                let verified_at = now_millis();
                if let Ok(guard) = self.state.lock() {
                    let _ = guard.store.set_provider_verified(provider_id, verified_at);
                }
                Ok(ProviderTestResult {
                    ok: true,
                    provider_id: provider_id.to_string(),
                    latency_ms,
                    message,
                    verified_at: Some(verified_at),
                })
            }
            Err(err_msg) => Ok(ProviderTestResult {
                ok: false,
                provider_id: provider_id.to_string(),
                latency_ms: 0,
                message: err_msg,
                verified_at: None,
            }),
        }
    }

    pub fn grant_external_destination(&self, provider_id: &str) -> Result<ProviderProfile, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let exists = guard.store.get_provider(provider_id, self.secrets.as_ref())?;
        if exists.is_none() {
            return Err(format!("未找到服务商：{provider_id}"));
        }
        guard
            .store
            .set_external_consent(provider_id, true, now_millis())?;
        guard
            .store
            .get_provider(provider_id, self.secrets.as_ref())?
            .ok_or_else(|| "读取授权后的服务商失败".into())
    }

    pub fn list_threads(&self) -> Result<Vec<ThreadSummary>, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let running = guard.running_thread_ids();
        guard.store.list_thread_summaries(&running)
    }

    pub fn history_overview(&self) -> Result<HistoryOverview, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let running = guard.running_thread_ids();
        guard.store.build_history_overview(&running, now_millis())
    }

    pub fn search_history(&self, query: &str) -> Result<HistorySearchResult, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.store.search_history(query, 40)
    }

    pub fn create_thread(&self, input: CreateThreadInput) -> Result<ThreadSnapshot, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let providers = guard.store.list_providers(self.secrets.as_ref())?;
        let chosen_provider = if let Some(pid) = input.provider_id.as_deref() {
            providers
                .iter()
                .find(|p| p.id == pid)
                .or_else(|| providers.first())
                .ok_or_else(|| "尚未配置任何模型服务商".to_string())?
        } else {
            providers
                .iter()
                .find(|p| p.has_api_key)
                .or_else(|| providers.first())
                .ok_or_else(|| "尚未配置任何模型服务商".to_string())?
        };

        let chosen_model = match input.model_id.as_deref() {
            Some(mid) if chosen_provider.models.iter().any(|m| m.id == mid) => mid.to_string(),
            _ => chosen_provider.default_model.clone(),
        };

        let thread_id = self.next_id("thread");
        let segment_id = self.next_id("seg");
        let title = input
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("新对话");
        let now_ms = now_millis();

        guard.store.create_thread(
            &thread_id,
            title,
            input.scope_label.as_deref(),
            &chosen_provider.id,
            &chosen_model,
            &segment_id,
            now_ms,
        )?;
        let summary = guard
            .store
            .get_thread_summary(&thread_id, None)?
            .ok_or_else(|| "创建会话后读取摘要失败".to_string())?;
        let seq = self.current_seq();
        let mut snapshot = guard
            .store
            .load_snapshot(&thread_id, seq)?
            .ok_or_else(|| "创建会话后加载快照失败".to_string())?;
        drop(guard);

        let ev = self.emit_event(
            &thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    pub fn open_thread(&self, thread_id: &str) -> Result<ThreadSnapshot, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard
            .load_snapshot_with_live_overlay(thread_id, self.current_seq())?
            .ok_or_else(|| format!("未找到对话：{thread_id}"))
    }

    pub fn delete_thread(&self, thread_id: &str) -> Result<(), String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        if let Some(active) = guard.running_turns.get(thread_id) {
            let _ = active.cancel_tx.send(true);
        }
        guard
            .thread_approvals
            .retain(|(tid, _, _)| tid != thread_id);
        guard.store.delete_thread(thread_id)
    }

    pub fn select_model(&self, input: SelectModelInput) -> Result<SelectModelResult, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let running_turn_id = guard
            .running_turns
            .get(&input.thread_id)
            .map(|s| s.turn_id.clone());

        let row = guard
            .store
            .get_thread_row(&input.thread_id)?
            .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
        let providers = guard.store.list_providers(self.secrets.as_ref())?;
        let target_provider = providers
            .iter()
            .find(|p| p.id == input.provider_id)
            .ok_or_else(|| format!("未找到目标服务商：{}", input.provider_id))?;
        if !target_provider.models.iter().any(|m| m.id == input.model_id) {
            return Err(format!(
                "服务商「{}」不包含模型 {}",
                target_provider.name, input.model_id
            ));
        }

        let now_ms = now_millis();

        if running_turn_id.is_some() {
            let pending = ModelSelection {
                provider_id: input.provider_id.clone(),
                model_id: input.model_id.clone(),
            };
            guard.store.update_thread_model_state(
                &input.thread_id,
                &row.active_provider_id,
                &row.active_model_id,
                &row.active_segment_id,
                Some(&pending),
                row.has_local_history,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, running_turn_id)?
                .ok_or_else(|| "读取更新摘要失败".to_string())?;
            let mut snapshot = guard
                .load_snapshot_with_live_overlay(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "读取会话快照失败".to_string())?;
            drop(guard);

            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
            snapshot.latest_seq = ev.seq;
            return Ok(SelectModelResult {
                applied_immediately: false,
                note: "当前正在生成回复，所选模型将在下一轮自动生效".into(),
                snapshot,
            });
        }

        if row.active_provider_id == input.provider_id && row.active_model_id == input.model_id {
            if row.pending_model_switch.is_some() {
                guard.store.update_thread_model_state(
                    &input.thread_id,
                    &row.active_provider_id,
                    &row.active_model_id,
                    &row.active_segment_id,
                    None,
                    row.has_local_history,
                    now_ms,
                )?;
            }
            let snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "读取会话快照失败".to_string())?;
            return Ok(SelectModelResult {
                applied_immediately: true,
                note: "保持当前模型".into(),
                snapshot,
            });
        }

        let from_label = format_model_label(&providers, &row.active_provider_id, &row.active_model_id);
        let to_label = format_model_label(&providers, &input.provider_id, &input.model_id);
        let new_segment = self.next_id("seg");

        guard.store.update_thread_model_state(
            &input.thread_id,
            &input.provider_id,
            &input.model_id,
            &new_segment,
            None,
            row.has_local_history,
            now_ms,
        )?;

        let existing_snap = guard
            .store
            .load_snapshot(&input.thread_id, self.current_seq())?
            .ok_or_else(|| "读取会话快照失败".to_string())?;
        let mut switch_item_opt = None;
        if !existing_snap.items.is_empty() {
            let switch_item = ConversationItem::ModelSwitch {
                id: self.next_id("item"),
                turn_id: None,
                from_label,
                to_label: to_label.clone(),
                note: "后续轮次将按可移植消息上下文编译请求".into(),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &switch_item)?;
            switch_item_opt = Some(switch_item);
        }

        let summary = guard
            .store
            .get_thread_summary(&input.thread_id, None)?
            .ok_or_else(|| "读取会话摘要失败".to_string())?;
        let mut snapshot = guard
            .store
            .load_snapshot(&input.thread_id, self.current_seq())?
            .ok_or_else(|| "读取会话快照失败".to_string())?;
        drop(guard);

        if let Some(item) = switch_item_opt {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(SelectModelResult {
            applied_immediately: true,
            note: format!("已切换至 {to_label}"),
            snapshot,
        })
    }

    pub fn start_turn(
        self: &Arc<Self>,
        input: StartTurnInput,
    ) -> Result<StartTurnOutcome, String> {
        let prompt_text = input.text.trim();
        if prompt_text.is_empty() {
            return Err("发送内容不能为空".into());
        }
        let cmd_id = input.client_command_id.trim();
        if cmd_id.is_empty() {
            return Err("缺少幂等命令标识 clientCommandId".into());
        }

        let (cancel_tx, cancel_rx) = watch::channel(false);
        let live_text = Arc::new(Mutex::new(String::new()));

        // Atomic single-lock critical section covering:
        // 1) idempotency lookup -> 2) active-turn exclusion -> 3) destination consent ->
        // 4) SQLite persistence -> 5) running_turns registration.
        let (
            provider,
            active_model_id,
            active_segment_id,
            turn_record,
            user_item,
            assistant_item,
            assistant_item_id,
            switch_event_item,
            summary,
            mut snapshot,
        ) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;

            // 1. Idempotency check
            if let Some(existing_turn) =
                guard.store.find_turn_by_command_id(&input.thread_id, cmd_id)?
            {
                let snapshot = guard
                    .load_snapshot_with_live_overlay(&input.thread_id, self.current_seq())?
                    .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
                return Ok(StartTurnOutcome::Deduplicated {
                    turn: existing_turn,
                    snapshot,
                });
            }

            // 2. Exclusive active-turn check
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("当前对话正在生成中，请先等待完成或点击停止".into());
            }

            // 3. Validate thread, consume any pending model switch, and check destination consent
            let mut row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let providers = guard.store.list_providers(self.secrets.as_ref())?;

            let mut switch_event_item = None;
            if let Some(pending) = row.pending_model_switch.clone() {
                if providers.iter().any(|p| {
                    p.id == pending.provider_id && p.models.iter().any(|m| m.id == pending.model_id)
                }) {
                    let from_label =
                        format_model_label(&providers, &row.active_provider_id, &row.active_model_id);
                    let to_label =
                        format_model_label(&providers, &pending.provider_id, &pending.model_id);
                    let new_seg = self.next_id("seg");
                    row.active_provider_id = pending.provider_id;
                    row.active_model_id = pending.model_id;
                    row.active_segment_id = new_seg;
                    row.pending_model_switch = None;
                    guard.store.update_thread_model_state(
                        &row.id,
                        &row.active_provider_id,
                        &row.active_model_id,
                        &row.active_segment_id,
                        None,
                        row.has_local_history,
                        now_millis(),
                    )?;
                    let sw = ConversationItem::ModelSwitch {
                        id: self.next_id("item"),
                        turn_id: None,
                        from_label,
                        to_label,
                        note: "预约模型切换已在本轮生效".into(),
                        created_at: now_millis(),
                    };
                    guard.store.upsert_item(&row.id, &sw)?;
                    switch_event_item = Some(sw);
                }
            }

            let provider = providers
                .iter()
                .find(|p| p.id == row.active_provider_id)
                .cloned()
                .ok_or_else(|| format!("当前服务商不存在：{}", row.active_provider_id))?;

            if row.has_local_history
                && !provider.is_local_loopback
                && !provider.external_consent_granted
            {
                let pid = provider.id.clone();
                let pname = provider.name.clone();
                let pendpoint = provider.endpoint.clone();
                drop(guard);
                if let Some(sw) = switch_event_item {
                    self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
                }
                self.emit_event(
                    &input.thread_id,
                    RuntimeEventPayload::DestinationConsentRequired {
                        provider_id: pid.clone(),
                        provider_name: pname.clone(),
                        endpoint: pendpoint.clone(),
                    },
                );
                return Ok(StartTurnOutcome::DestinationConsentRequired {
                    thread_id: input.thread_id,
                    provider_id: pid,
                    provider_name: pname,
                    endpoint: pendpoint,
                });
            }

            // 4. Persist TurnRecord and initial User/Assistant items
            let now_ms = now_millis();
            let existing_snap = guard
                .store
                .load_snapshot(&row.id, self.current_seq())?
                .ok_or_else(|| "加载会话状态失败".to_string())?;
            let had_user_msg = existing_snap
                .items
                .iter()
                .any(|it| matches!(it, ConversationItem::UserMessage { .. }));

            if !had_user_msg && (row.title == "新对话" || row.title.trim().is_empty()) {
                let derived = derive_thread_title(prompt_text);
                guard.store.update_thread_title(&row.id, &derived, now_ms)?;
            }

            if provider.is_local_loopback && !row.has_local_history {
                row.has_local_history = true;
                guard.store.update_thread_model_state(
                    &row.id,
                    &row.active_provider_id,
                    &row.active_model_id,
                    &row.active_segment_id,
                    row.pending_model_switch.as_ref(),
                    true,
                    now_ms,
                )?;
            }

            let turn_id = self.next_id("turn");
            let turn_record = TurnRecord {
                id: turn_id.clone(),
                thread_id: row.id.clone(),
                client_command_id: cmd_id.to_string(),
                provider_id: provider.id.clone(),
                model_id: row.active_model_id.clone(),
                status: TurnStatus::Running,
                error: None,
                started_at: now_ms,
                finished_at: None,
            };
            guard.store.insert_turn(&turn_record, &row.active_segment_id)?;

            let clean_context_label = input
                .context_label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if let Some(ref ctx_lbl) = clean_context_label {
                if let Some(resolved_ctx) = self.tools.resolve_turn_context(ctx_lbl) {
                    if !resolved_ctx.trim().is_empty() {
                        guard
                            .store
                            .upsert_turn_context(&row.id, &turn_id, &resolved_ctx)?;
                    }
                }
            }

            let user_item = ConversationItem::UserMessage {
                id: self.next_id("item"),
                turn_id: turn_id.clone(),
                text: prompt_text.to_string(),
                context_label: clean_context_label,
                created_at: now_ms,
            };
            guard.store.upsert_item(&row.id, &user_item)?;

            let assistant_item_id = self.next_id("item");
            let assistant_item = ConversationItem::AssistantMessage {
                id: assistant_item_id.clone(),
                turn_id: turn_id.clone(),
                text: String::new(),
                provider_id: provider.id.clone(),
                model_id: row.active_model_id.clone(),
                streaming: true,
                interrupted: false,
                created_at: now_ms + 1,
            };
            guard.store.upsert_item(&row.id, &assistant_item)?;

            let summary = guard
                .store
                .get_thread_summary(&row.id, Some(turn_id.clone()))?
                .ok_or_else(|| "读取更新后会话摘要失败".to_string())?;
            let snapshot = guard
                .store
                .load_snapshot(&row.id, self.current_seq())?
                .ok_or_else(|| "读取更新后会话快照失败".to_string())?;

            // 5. Register running turn inside the SAME critical section
            guard.running_turns.insert(
                input.thread_id.clone(),
                ActiveTurnState {
                    turn_id,
                    assistant_item_id: Some(assistant_item_id.clone()),
                    cancel_tx,
                    live_text: Arc::clone(&live_text),
                    pending_approval: None,
                },
            );

            (
                provider,
                row.active_model_id,
                row.active_segment_id,
                turn_record,
                user_item,
                assistant_item,
                assistant_item_id,
                switch_event_item,
                summary,
                snapshot,
            )
        };

        if let Some(sw) = switch_event_item {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::TurnUpdated {
                turn: turn_record.clone(),
            },
        );
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: user_item },
        );
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted {
                item: assistant_item,
            },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        let rt = Arc::clone(self);
        let thread_id = input.thread_id.clone();
        let turn_id = turn_record.id.clone();
        tokio::spawn(async move {
            rt.execute_turn_task(
                thread_id,
                turn_id,
                assistant_item_id,
                provider,
                active_model_id,
                active_segment_id,
                cancel_rx,
                live_text,
            )
            .await;
        });

        Ok(StartTurnOutcome::Started {
            turn: turn_record,
            snapshot,
        })
    }

    pub fn interrupt_turn(&self, thread_id: &str) -> Result<ThreadSnapshot, String> {
        let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        if let Some(active) = guard.running_turns.get(thread_id) {
            let _ = active.cancel_tx.send(true);
        }
        guard
            .load_snapshot_with_live_overlay(thread_id, self.current_seq())?
            .ok_or_else(|| format!("未找到对话：{thread_id}"))
    }

    pub fn interrupt_all_running_turns(&self) {
        if let Ok(mut guard) = self.state.lock() {
            for active in guard.running_turns.values() {
                let _ = active.cancel_tx.send(true);
            }
            guard.thread_approvals.clear();
        }
    }

    pub fn update_action_operation_status(
        &self,
        operation_id: &str,
        state: OperationState,
        detail: Option<String>,
        output_text: Option<String>,
    ) -> Result<bool, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        let Some((thread_id, turn_id, item_id)) = guard.store.get_operation_binding(operation_id)?
        else {
            return Ok(false);
        };
        let Some(mut item) = guard.store.get_item(&item_id)? else {
            return Ok(false);
        };
        let mapped_state = match state {
            OperationState::Queued => ActionState::Queued,
            OperationState::Running => ActionState::Running,
            OperationState::Succeeded => ActionState::Succeeded,
            OperationState::Failed => ActionState::Failed,
            OperationState::Cancelled => ActionState::Cancelled,
            OperationState::Unknown => ActionState::Unknown,
        };
        if let ConversationItem::Action {
            state: ref mut item_state,
            detail: ref mut item_detail,
            output_text: ref mut item_output,
            ..
        } = item
        {
            // Never allow a stale non-terminal tick to resurrect an already-cancelled/terminal action.
            if matches!(
                *item_state,
                ActionState::Cancelled | ActionState::Succeeded | ActionState::Failed
            ) && matches!(mapped_state, ActionState::Queued | ActionState::Running)
            {
                return Ok(true);
            }
            *item_state = mapped_state;
            if let Some(ref d) = detail {
                *item_detail = Some(d.clone());
            }
            if let Some(ref out) = output_text {
                *item_output = Some(truncate_tool_output_utf8(out, MAX_ACTION_OUTPUT_TEXT_BYTES));
            }
        } else {
            return Ok(false);
        }
        let now_ms = now_millis();
        guard.store.upsert_item(&thread_id, &item)?;
        guard.store.upsert_operation(
            operation_id,
            &thread_id,
            &turn_id,
            &item_id,
            state,
            detail.as_deref(),
            now_ms,
        )?;
        // Allocate monotonic `seq` and append to leaf `event_ring` before releasing `self.state`
        // so SQLite state and `RuntimeEvent` ordering are strictly serialized.
        self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item });
        Ok(true)
    }

    pub fn respond_approval(&self, input: RespondApprovalInput) -> Result<ThreadSnapshot, String> {
        let (gate, updated_approval_opt, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let Some(active) = guard.running_turns.get_mut(&input.thread_id) else {
                return Err("当前对话没有正在等待审批的操作".into());
            };
            let Some(pending) = active.pending_approval.as_ref() else {
                return Err("该审批请求不存在或已处理".into());
            };
            if pending.approval_id != input.approval_id {
                return Err("审批标识不匹配或已过期".into());
            }
            let current_ws_root = self.tools.workspace_info().root_path;
            if current_ws_root != pending.workspace_root {
                return Err(
                    "当前工作区目录已变更，原待决审批请求已失效，请拒绝后在当前工作区重新发起"
                        .into(),
                );
            }
            if let Some(expected) = input
                .expected_plan_digest
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if expected != pending.plan_digest {
                    return Err(
                        "审批计划摘要不匹配，目标文件或命令状态已变化，请拒绝后重试".into(),
                    );
                }
            }

            let gate = active.pending_approval.take().unwrap();
            if input.decision == ApprovalChoice::ApproveForThread {
                guard.thread_approvals.insert((
                    input.thread_id.clone(),
                    gate.workspace_root.clone(),
                    gate.approval_category.clone(),
                ));
            }

            let mut updated_approval_opt = None;
            if let Some(snap_before) = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
            {
                for mut item in snap_before.items {
                    if let ConversationItem::Approval {
                        ref id,
                        ref mut decision,
                        ..
                    } = item
                    {
                        if *id == gate.approval_item_id {
                            *decision = Some(input.decision);
                            guard.store.upsert_item(&input.thread_id, &item)?;
                            updated_approval_opt = Some(item);
                            break;
                        }
                    }
                }
            }

            let snapshot = guard
                .load_snapshot_with_live_overlay(&input.thread_id, self.current_seq())?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            (gate, updated_approval_opt, snapshot)
        };

        if let Some(updated_approval) = updated_approval_opt {
            let ev = self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ItemUpserted {
                    item: updated_approval,
                },
            );
            snapshot.latest_seq = ev.seq;
        }
        let _ = gate.tx.send(input.decision);
        Ok(snapshot)
    }

    pub async fn wait_for_turn(&self, turn_id: &str) -> Result<TurnRecord, String> {
        loop {
            let notified = self.turn_done_notify.notified();
            {
                let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
                let threads = guard.store.list_thread_summaries(&HashSet::new())?;
                for t in threads {
                    if let Some(snap) = guard.store.load_snapshot(&t.id, self.current_seq())? {
                        if let Some(found) = snap.turns.into_iter().find(|tr| tr.id == turn_id) {
                            if found.status != TurnStatus::Running {
                                return Ok(found);
                            }
                        }
                    }
                }
            }
            notified.await;
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn execute_turn_task(
        self: Arc<Self>,
        thread_id: String,
        turn_id: String,
        initial_assistant_item_id: String,
        provider: ProviderProfile,
        model_id: String,
        segment_id: String,
        mut cancel_rx: watch::Receiver<bool>,
        live_text: Arc<Mutex<String>>,
    ) {
        let mut had_any_local_tool_calls = false;

        'turn_loop: for round in 0..MAX_TOOL_ROUNDS {
            let step_assistant_id = if round == 0 {
                initial_assistant_item_id.clone()
            } else {
                let next_aid = self.next_id("item");
                let created_at = now_millis();
                let step_placeholder = ConversationItem::AssistantMessage {
                    id: next_aid.clone(),
                    turn_id: turn_id.clone(),
                    text: String::new(),
                    provider_id: provider.id.clone(),
                    model_id: model_id.clone(),
                    streaming: true,
                    interrupted: false,
                    created_at,
                };
                if let Ok(mut buf) = live_text.lock() {
                    buf.clear();
                }
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.store.upsert_item(&thread_id, &step_placeholder);
                    if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                        active.assistant_item_id = Some(next_aid.clone());
                    }
                }
                self.emit_event(
                    &thread_id,
                    RuntimeEventPayload::ItemUpserted {
                        item: step_placeholder,
                    },
                );
                next_aid
            };

            let prep = {
                let guard = match self.state.lock() {
                    Ok(g) => g,
                    Err(_) => break 'turn_loop,
                };
                let snap = match guard.store.load_snapshot(&thread_id, self.current_seq()) {
                    Ok(Some(s)) => s,
                    _ => break 'turn_loop,
                };
                let continuations = guard.store.list_continuations(&thread_id).unwrap_or_default();
                let seg_turns = guard
                    .store
                    .turn_ids_for_segment(&thread_id, &segment_id)
                    .unwrap_or_default();
                let turn_contexts = guard.store.list_turn_contexts(&thread_id).unwrap_or_default();
                let api_key = self.secrets.get_api_key(&provider.id).ok().flatten();
                (snap.items, continuations, seg_turns, turn_contexts, api_key)
            };

            let (all_items, continuations, seg_turns, turn_contexts, api_key) = prep;
            let mut prior_items = Vec::new();
            let mut current_turn_items = Vec::new();
            let mut assistant_created_at = now_millis();

            for item in all_items {
                if item.id() == step_assistant_id {
                    assistant_created_at = item.created_at();
                    continue;
                }
                if item.turn_id() == Some(turn_id.as_str()) {
                    current_turn_items.push(item);
                } else {
                    prior_items.push(item);
                }
            }

            let tool_specs = self.tools.tools();
            let sys_instructions = self.tools.system_instructions();
            let compiled = compile_provider_request_with_context(
                &provider,
                &model_id,
                &segment_id,
                &prior_items,
                &current_turn_items,
                &continuations,
                &tool_specs,
                Some(&seg_turns),
                sys_instructions.as_deref(),
                Some(&turn_contexts),
            );

            let delta_item_id = step_assistant_id.clone();
            let stream_outcome = stream_provider_response(
                self.http_for(&provider),
                &provider,
                api_key.as_deref().map(String::as_str),
                &compiled.body,
                &mut cancel_rx,
                |delta| {
                    let updated = if let Ok(mut buf) = live_text.lock() {
                        buf.push_str(delta);
                        buf.clone()
                    } else {
                        String::new()
                    };
                    self.emit_event(
                        &thread_id,
                        RuntimeEventPayload::AssistantDelta {
                            turn_id: turn_id.clone(),
                            item_id: delta_item_id.clone(),
                            delta: delta.to_string(),
                            text: updated,
                        },
                    );
                },
            )
            .await;

            match stream_outcome {
                Ok(res) => match res.termination {
                    StreamTermination::Completed => {
                        let final_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id.clone(),
                            turn_id: turn_id.clone(),
                            text: res.full_text.clone(),
                            provider_id: provider.id.clone(),
                            model_id: model_id.clone(),
                            streaming: false,
                            interrupted: false,
                            created_at: assistant_created_at,
                        };
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &final_assistant);
                            if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                                active.assistant_item_id = None;
                            }
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: final_assistant,
                            },
                        );

                        if !res.tool_calls.is_empty() {
                            had_any_local_tool_calls = true;
                        }

                        let mut continuation_data = res.continuation;
                        if had_any_local_tool_calls {
                            continuation_data.response_id = None;
                        }
                        if !continuation_data.is_empty() {
                            if let Ok(guard) = self.state.lock() {
                                if let Ok(Some(snap)) =
                                    guard.store.load_snapshot(&thread_id, self.current_seq())
                                {
                                    let prefix_hash = compute_portable_history_hash(&snap.items);
                                    let cont = StoredContinuation {
                                        id: self.next_id("cont"),
                                        thread_id: thread_id.clone(),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        segment_id: segment_id.clone(),
                                        provider_id: provider.id.clone(),
                                        endpoint: provider.endpoint.clone(),
                                        protocol: provider.protocol,
                                        model_id: model_id.clone(),
                                        adapter_version: ADAPTER_VERSION.to_string(),
                                        history_prefix_hash: prefix_hash,
                                        data: continuation_data,
                                        created_at: now_millis(),
                                    };
                                    let _ = guard.store.insert_continuation(&cont);
                                }
                            }
                        }

                        // Natural turn completion when no tool calls were requested
                        if res.tool_calls.is_empty() {
                            let updated_turn_opt = self
                                .state
                                .lock()
                                .ok()
                                .and_then(|g| {
                                    g.store
                                        .update_turn(
                                            &turn_id,
                                            TurnStatus::Completed,
                                            None,
                                            Some(now_millis()),
                                        )
                                        .ok()
                                });
                            if let Some(updated_turn) = updated_turn_opt {
                                self.emit_event(
                                    &thread_id,
                                    RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                                );
                            }
                            break 'turn_loop;
                        }

                        // Execute completed, well-formed tool calls sequentially through three-phase ToolProvider
                        let total_tool_calls = res.tool_calls;
                        for (tc_idx, tc) in total_tool_calls.iter().cloned().enumerate() {
                            let remaining_after_this = &total_tool_calls[tc_idx + 1..];
                            let args_json_str = serde_json::to_string(&tc.arguments)
                                .unwrap_or_else(|_| "{}".to_string());
                            let req = ToolCallRequest {
                                thread_id: thread_id.clone(),
                                turn_id: turn_id.clone(),
                                tool_call_id: tc.call_id.clone(),
                                name: tc.name.clone(),
                                arguments: tc.arguments.clone(),
                            };

                            match self.tools.prepare(&req).await {
                                Ok(prepared) => {
                                    let action_item_id = self.next_id("item");
                                    let op_id = self.next_id("op");
                                    let action_created_at = now_millis();
                                    let category = prepared
                                        .approval_category
                                        .clone()
                                        .unwrap_or_else(|| tc.name.clone());
                                    let ws_root = self.tools.workspace_info().root_path;

                                    let already_approved_for_thread = self
                                        .state
                                        .lock()
                                        .ok()
                                        .map(|g| {
                                            g.thread_approvals.contains(&(
                                                thread_id.clone(),
                                                ws_root.clone(),
                                                category.clone(),
                                            ))
                                        })
                                        .unwrap_or(false);

                                    if prepared.requires_approval && !already_approved_for_thread {
                                        let approval_item_id = self.next_id("item");
                                        let approval_id = self.next_id("approval");
                                        let plan_digest = prepared
                                            .plan_digest
                                            .clone()
                                            .unwrap_or_else(|| "digest-pending".into());
                                        let approval_title_val = prepared
                                            .approval_title
                                            .clone()
                                            .unwrap_or_else(|| format!("确认执行 {}", tc.name));
                                        let approval_created_at = action_created_at + 1;
                                        let (approval_tx, approval_rx) = oneshot::channel();

                                        let awaiting_action = ConversationItem::Action {
                                            id: action_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            assistant_item_id: Some(step_assistant_id.clone()),
                                            tool_call_id: tc.call_id.clone(),
                                            tool_name: Some(tc.name.clone()),
                                            arguments_json: Some(args_json_str.clone()),
                                            verb: prepared.verb.clone(),
                                            target_label: prepared.target_label.clone(),
                                            detail: prepared.detail.clone(),
                                            output_text: None,
                                            diff_preview: prepared.diff_preview.clone(),
                                            exit_code: None,
                                            state: ActionState::AwaitingApproval,
                                            operation_id: Some(op_id.clone()),
                                            artifact_ref: None,
                                            created_at: action_created_at,
                                        };
                                        let approval_item = ConversationItem::Approval {
                                            id: approval_item_id.clone(),
                                            turn_id: turn_id.clone(),
                                            approval_id: approval_id.clone(),
                                            title: approval_title_val.clone(),
                                            scope_label: prepared.target_label.clone(),
                                            steps: prepared.approval_steps.clone(),
                                            plan_digest: plan_digest.clone(),
                                            diff_preview: prepared.diff_preview.clone(),
                                            decision: None,
                                            cancelled: false,
                                            created_at: approval_created_at,
                                        };

                                        {
                                            let mut guard = match self.state.lock() {
                                                Ok(g) => g,
                                                Err(_) => break 'turn_loop,
                                            };
                                            let _ = guard.store.upsert_item(&thread_id, &awaiting_action);
                                            let _ = guard.store.upsert_item(&thread_id, &approval_item);
                                            if let Some(active) = guard.running_turns.get_mut(&thread_id) {
                                                active.pending_approval = Some(PendingApprovalGate {
                                                    approval_item_id: approval_item_id.clone(),
                                                    approval_id: approval_id.clone(),
                                                    plan_digest: plan_digest.clone(),
                                                    approval_category: category,
                                                    workspace_root: ws_root,
                                                    tx: approval_tx,
                                                });
                                            }
                                        }
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: awaiting_action,
                                            },
                                        );
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted {
                                                item: approval_item,
                                            },
                                        );

                                        let approval_decision = tokio::select! {
                                            _ = wait_turn_cancelled(&mut cancel_rx) => None,
                                            res_choice = approval_rx => res_choice.ok(),
                                        };

                                        match approval_decision {
                                            None => {
                                                let cancelled_approval = ConversationItem::Approval {
                                                    id: approval_item_id,
                                                    turn_id: turn_id.clone(),
                                                    approval_id,
                                                    title: approval_title_val,
                                                    scope_label: prepared.target_label.clone(),
                                                    steps: prepared.approval_steps,
                                                    plan_digest,
                                                    diff_preview: prepared.diff_preview.clone(),
                                                    decision: None,
                                                    cancelled: true,
                                                    created_at: approval_created_at,
                                                };
                                                let cancelled_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(step_assistant_id.clone()),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: prepared.target_label,
                                                    detail: Some("用户已停止轮次，待审批操作已取消".into()),
                                                    output_text: Some("操作已取消".into()),
                                                    diff_preview: prepared.diff_preview,
                                                    exit_code: None,
                                                    state: ActionState::Cancelled,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    if let Some(active) =
                                                        guard.running_turns.get_mut(&thread_id)
                                                    {
                                                        active.pending_approval = None;
                                                    }
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_approval);
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &cancelled_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_approval,
                                                    },
                                                );
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: cancelled_action,
                                                    },
                                                );

                                                self.cancel_remaining_tool_calls(
                                                    &thread_id,
                                                    &turn_id,
                                                    &step_assistant_id,
                                                    remaining_after_this,
                                                );

                                                let updated_turn_opt = self
                                                    .state
                                                    .lock()
                                                    .ok()
                                                    .and_then(|g| {
                                                        g.store
                                                            .update_turn(
                                                                &turn_id,
                                                                TurnStatus::Cancelled,
                                                                Some("用户已停止生成"),
                                                                Some(now_millis()),
                                                            )
                                                            .ok()
                                                    });
                                                if let Some(updated_turn) = updated_turn_opt {
                                                    self.emit_event(
                                                        &thread_id,
                                                        RuntimeEventPayload::TurnUpdated {
                                                            turn: updated_turn,
                                                        },
                                                    );
                                                }
                                                break 'turn_loop;
                                            }
                                            Some(ApprovalChoice::Reject) => {
                                                let rejected_action = ConversationItem::Action {
                                                    id: action_item_id,
                                                    turn_id: turn_id.clone(),
                                                    assistant_item_id: Some(step_assistant_id.clone()),
                                                    tool_call_id: tc.call_id,
                                                    tool_name: Some(tc.name),
                                                    arguments_json: Some(args_json_str),
                                                    verb: prepared.verb,
                                                    target_label: prepared.target_label,
                                                    detail: Some("用户已拒绝执行该操作".into()),
                                                    output_text: Some(
                                                        "用户拒绝执行该操作。请勿重复提交该修改，直接向用户说明情况或提供替代方案。"
                                                            .into(),
                                                    ),
                                                    diff_preview: prepared.diff_preview,
                                                    exit_code: None,
                                                    state: ActionState::Cancelled,
                                                    operation_id: Some(op_id),
                                                    artifact_ref: None,
                                                    created_at: action_created_at,
                                                };
                                                if let Ok(mut guard) = self.state.lock() {
                                                    let _ = guard
                                                        .store
                                                        .upsert_item(&thread_id, &rejected_action);
                                                }
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::ItemUpserted {
                                                        item: rejected_action,
                                                    },
                                                );
                                                continue;
                                            }
                                            Some(
                                                ApprovalChoice::ApproveOnce
                                                | ApprovalChoice::ApproveForThread,
                                            ) => {}
                                        }
                                    }

                                    let running_action = ConversationItem::Action {
                                        id: action_item_id.clone(),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id.clone(),
                                        tool_name: Some(tc.name.clone()),
                                        arguments_json: Some(args_json_str.clone()),
                                        verb: prepared.verb.clone(),
                                        target_label: prepared.target_label.clone(),
                                        detail: prepared.detail.clone(),
                                        output_text: None,
                                        diff_preview: prepared.diff_preview.clone(),
                                        exit_code: None,
                                        state: ActionState::Running,
                                        operation_id: Some(op_id.clone()),
                                        artifact_ref: None,
                                        created_at: action_created_at,
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        let _ = guard.store.upsert_item(&thread_id, &running_action);
                                        let _ = guard.store.upsert_operation(
                                            &op_id,
                                            &thread_id,
                                            &turn_id,
                                            &action_item_id,
                                            OperationState::Running,
                                            None,
                                            now_millis(),
                                        );
                                    }
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::ItemUpserted {
                                            item: running_action,
                                        },
                                    );

                                    let permit = ExecutionPermit::mint(&turn_id, &tc.call_id);
                                    let exec_res =
                                        self.tools.execute(&req, permit, &mut cancel_rx).await;

                                    let turn_was_cancelled = *cancel_rx.borrow();
                                    let (
                                        effective_op_id,
                                        final_state,
                                        op_state,
                                        bounded_output,
                                        detail_out,
                                        diff_out,
                                        exit_out,
                                        artifact_out,
                                    ) = match exec_res {
                                        Ok(out) => {
                                            let had_host_op = out
                                                .operation_id
                                                .as_deref()
                                                .is_some_and(|s| !s.trim().is_empty());
                                            let chosen_op_id = out
                                                .operation_id
                                                .as_deref()
                                                .map(str::trim)
                                                .filter(|s| !s.is_empty())
                                                .map(str::to_string)
                                                .unwrap_or_else(|| op_id.clone());
                                            if turn_was_cancelled
                                                && had_host_op
                                                && out.state != OperationState::Cancelled
                                            {
                                                let _ = self.tools.cancel(&chosen_op_id).await;
                                            }
                                            let a_state = if turn_was_cancelled
                                                || out.state == OperationState::Cancelled
                                            {
                                                ActionState::Cancelled
                                            } else {
                                                match out.state {
                                                    OperationState::Queued => ActionState::Queued,
                                                    OperationState::Running => ActionState::Running,
                                                    OperationState::Succeeded => {
                                                        ActionState::Succeeded
                                                    }
                                                    OperationState::Failed => ActionState::Failed,
                                                    OperationState::Cancelled => {
                                                        ActionState::Cancelled
                                                    }
                                                    OperationState::Unknown => ActionState::Unknown,
                                                }
                                            };
                                            let effective_op_state = if turn_was_cancelled {
                                                OperationState::Cancelled
                                            } else {
                                                out.state
                                            };
                                            let clipped_out = truncate_tool_output_utf8(
                                                &out.output_text,
                                                MAX_ACTION_OUTPUT_TEXT_BYTES,
                                            );
                                            let d_out = out.detail.or_else(|| {
                                                let preview: String =
                                                    clipped_out.chars().take(160).collect();
                                                (!preview.trim().is_empty()).then_some(preview)
                                            });
                                            (
                                                chosen_op_id,
                                                a_state,
                                                effective_op_state,
                                                Some(clipped_out),
                                                d_out,
                                                out.diff_preview.or(prepared.diff_preview),
                                                out.exit_code,
                                                out.artifact_ref,
                                            )
                                        }
                                        Err(err) => {
                                            if turn_was_cancelled {
                                                (
                                                    op_id.clone(),
                                                    ActionState::Cancelled,
                                                    OperationState::Cancelled,
                                                    Some("用户已停止，执行已中断".into()),
                                                    Some("用户已停止，执行已中断".into()),
                                                    prepared.diff_preview,
                                                    None,
                                                    None,
                                                )
                                            } else {
                                                let formatted_err = format!("工具执行失败：{err}");
                                                (
                                                    op_id.clone(),
                                                    ActionState::Failed,
                                                    OperationState::Failed,
                                                    Some(truncate_tool_output_utf8(
                                                        &formatted_err,
                                                        MAX_ACTION_OUTPUT_TEXT_BYTES,
                                                    )),
                                                    Some(err),
                                                    prepared.diff_preview,
                                                    None,
                                                    None,
                                                )
                                            }
                                        }
                                    };

                                    let done_action = ConversationItem::Action {
                                        id: action_item_id.clone(),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id,
                                        tool_name: Some(tc.name),
                                        arguments_json: Some(args_json_str),
                                        verb: prepared.verb,
                                        target_label: prepared.target_label,
                                        detail: detail_out.clone(),
                                        output_text: bounded_output,
                                        diff_preview: diff_out,
                                        exit_code: exit_out,
                                        state: final_state,
                                        operation_id: Some(effective_op_id.clone()),
                                        artifact_ref: artifact_out,
                                        created_at: action_created_at,
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        if effective_op_id != op_id {
                                            let _ = guard.store.delete_operation(&op_id);
                                        }
                                        let _ = guard.store.upsert_item(&thread_id, &done_action);
                                        let _ = guard.store.upsert_operation(
                                            &effective_op_id,
                                            &thread_id,
                                            &turn_id,
                                            &action_item_id,
                                            op_state,
                                            detail_out.as_deref(),
                                            now_millis(),
                                        );
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted { item: done_action },
                                        );
                                    } else {
                                        self.emit_event(
                                            &thread_id,
                                            RuntimeEventPayload::ItemUpserted { item: done_action },
                                        );
                                    }

                                    if turn_was_cancelled || final_state == ActionState::Cancelled {
                                        if turn_was_cancelled {
                                            self.cancel_remaining_tool_calls(
                                                &thread_id,
                                                &turn_id,
                                                &step_assistant_id,
                                                remaining_after_this,
                                            );
                                            let updated_turn_opt = self
                                                .state
                                                .lock()
                                                .ok()
                                                .and_then(|g| {
                                                    g.store
                                                        .update_turn(
                                                            &turn_id,
                                                            TurnStatus::Cancelled,
                                                            Some("用户已停止生成"),
                                                            Some(now_millis()),
                                                        )
                                                        .ok()
                                                });
                                            if let Some(updated_turn) = updated_turn_opt {
                                                self.emit_event(
                                                    &thread_id,
                                                    RuntimeEventPayload::TurnUpdated {
                                                        turn: updated_turn,
                                                    },
                                                );
                                            }
                                            break 'turn_loop;
                                        }
                                    }
                                }
                                Err(prep_err) => {
                                    let formatted_prep_err = format!("工具准备失败：{prep_err}");
                                    let failed_action = ConversationItem::Action {
                                        id: self.next_id("item"),
                                        turn_id: turn_id.clone(),
                                        assistant_item_id: Some(step_assistant_id.clone()),
                                        tool_call_id: tc.call_id,
                                        tool_name: Some(tc.name.clone()),
                                        arguments_json: Some(args_json_str),
                                        verb: "调用工具".into(),
                                        target_label: tc.name,
                                        detail: Some(prep_err),
                                        output_text: Some(truncate_tool_output_utf8(
                                            &formatted_prep_err,
                                            MAX_ACTION_OUTPUT_TEXT_BYTES,
                                        )),
                                        diff_preview: None,
                                        exit_code: None,
                                        state: ActionState::Failed,
                                        operation_id: None,
                                        artifact_ref: None,
                                        created_at: now_millis(),
                                    };
                                    if let Ok(mut guard) = self.state.lock() {
                                        let _ = guard.store.upsert_item(&thread_id, &failed_action);
                                    }
                                    self.emit_event(
                                        &thread_id,
                                        RuntimeEventPayload::ItemUpserted {
                                            item: failed_action,
                                        },
                                    );
                                }
                            }
                        }

                        if round + 1 == MAX_TOOL_ROUNDS {
                            let budget_notice = ConversationItem::SystemNotice {
                                id: self.next_id("item"),
                                turn_id: Some(turn_id.clone()),
                                tone: NoticeTone::Warning,
                                text: format!(
                                    "已达到单轮工具调用安全上限（{MAX_TOOL_ROUNDS} 步），已停止自动循环，请核对当前结果后继续追问。"
                                ),
                                created_at: now_millis(),
                            };
                            let mut updated_turn_opt = None;
                            if let Ok(mut guard) = self.state.lock() {
                                let _ = guard.store.upsert_item(&thread_id, &budget_notice);
                                updated_turn_opt = guard
                                    .store
                                    .update_turn(
                                        &turn_id,
                                        TurnStatus::Completed,
                                        None,
                                        Some(now_millis()),
                                    )
                                    .ok();
                            }
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::ItemUpserted {
                                    item: budget_notice,
                                },
                            );
                            if let Some(updated_turn) = updated_turn_opt {
                                self.emit_event(
                                    &thread_id,
                                    RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                                );
                            }
                            break 'turn_loop;
                        }
                    }
                    StreamTermination::Cancelled => {
                        let cancelled_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id,
                            turn_id: turn_id.clone(),
                            text: res.full_text,
                            provider_id: provider.id,
                            model_id,
                            streaming: false,
                            interrupted: true,
                            created_at: assistant_created_at,
                        };
                        let mut updated_turn_opt = None;
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &cancelled_assistant);
                            updated_turn_opt = guard
                                .store
                                .update_turn(
                                    &turn_id,
                                    TurnStatus::Cancelled,
                                    Some("用户已停止生成"),
                                    Some(now_millis()),
                                )
                                .ok();
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: cancelled_assistant,
                            },
                        );
                        if let Some(updated_turn) = updated_turn_opt {
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                            );
                        }
                        break 'turn_loop;
                    }
                    StreamTermination::Interrupted(reason) => {
                        let interrupted_assistant = ConversationItem::AssistantMessage {
                            id: step_assistant_id,
                            turn_id: turn_id.clone(),
                            text: res.full_text,
                            provider_id: provider.id,
                            model_id,
                            streaming: false,
                            interrupted: true,
                            created_at: assistant_created_at,
                        };
                        let notice = ConversationItem::SystemNotice {
                            id: self.next_id("item"),
                            turn_id: Some(turn_id.clone()),
                            tone: NoticeTone::Warning,
                            text: reason.clone(),
                            created_at: now_millis(),
                        };
                        let mut updated_turn_opt = None;
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.store.upsert_item(&thread_id, &interrupted_assistant);
                            let _ = guard.store.upsert_item(&thread_id, &notice);
                            updated_turn_opt = guard
                                .store
                                .update_turn(
                                    &turn_id,
                                    TurnStatus::Interrupted,
                                    Some(&reason),
                                    Some(now_millis()),
                                )
                                .ok();
                        }
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::ItemUpserted {
                                item: interrupted_assistant,
                            },
                        );
                        self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                        if let Some(updated_turn) = updated_turn_opt {
                            self.emit_event(
                                &thread_id,
                                RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                            );
                        }
                        break 'turn_loop;
                    }
                },
                Err(err_msg) => {
                    let partial = live_text
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_default();
                    let failed_assistant = ConversationItem::AssistantMessage {
                        id: step_assistant_id,
                        turn_id: turn_id.clone(),
                        text: partial,
                        provider_id: provider.id,
                        model_id,
                        streaming: false,
                        interrupted: true,
                        created_at: assistant_created_at,
                    };
                    let notice = ConversationItem::SystemNotice {
                        id: self.next_id("item"),
                        turn_id: Some(turn_id.clone()),
                        tone: NoticeTone::Danger,
                        text: err_msg.clone(),
                        created_at: now_millis(),
                    };
                    let mut updated_turn_opt = None;
                    if let Ok(mut guard) = self.state.lock() {
                        let _ = guard.store.upsert_item(&thread_id, &failed_assistant);
                        let _ = guard.store.upsert_item(&thread_id, &notice);
                        updated_turn_opt = guard
                            .store
                            .update_turn(
                                &turn_id,
                                TurnStatus::Failed,
                                Some(&err_msg),
                                Some(now_millis()),
                            )
                            .ok();
                    }
                    self.emit_event(
                        &thread_id,
                        RuntimeEventPayload::ItemUpserted {
                            item: failed_assistant,
                        },
                    );
                    self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: notice });
                    if let Some(updated_turn) = updated_turn_opt {
                        self.emit_event(
                            &thread_id,
                            RuntimeEventPayload::TurnUpdated { turn: updated_turn },
                        );
                    }
                    break 'turn_loop;
                }
            }
        }

        // Atomic teardown inside single lock: remove running turn AND consume any pending_model_switch
        let (post_switch_item, final_summary) = {
            let mut post_switch_item = None;
            let mut final_summary = None;
            if let Ok(mut guard) = self.state.lock() {
                guard.running_turns.remove(&thread_id);
                if let Ok(Some(row)) = guard.store.get_thread_row(&thread_id) {
                    if let Some(pending) = row.pending_model_switch {
                        if let Ok(providers) = guard.store.list_providers(self.secrets.as_ref()) {
                            let from_label = format_model_label(
                                &providers,
                                &row.active_provider_id,
                                &row.active_model_id,
                            );
                            let to_label = format_model_label(
                                &providers,
                                &pending.provider_id,
                                &pending.model_id,
                            );
                            let next_seg = self.next_id("seg");
                            let _ = guard.store.update_thread_model_state(
                                &thread_id,
                                &pending.provider_id,
                                &pending.model_id,
                                &next_seg,
                                None,
                                row.has_local_history,
                                now_millis(),
                            );
                            let sw = ConversationItem::ModelSwitch {
                                id: self.next_id("item"),
                                turn_id: None,
                                from_label,
                                to_label,
                                note: "上一轮已完成，预约切换的模型现已生效".into(),
                                created_at: now_millis(),
                            };
                            let _ = guard.store.upsert_item(&thread_id, &sw);
                            post_switch_item = Some(sw);
                        }
                    }
                }
                final_summary = guard.store.get_thread_summary(&thread_id, None).ok().flatten();
            }
            (post_switch_item, final_summary)
        };

        if let Some(sw) = post_switch_item {
            self.emit_event(&thread_id, RuntimeEventPayload::ItemUpserted { item: sw });
        }
        if let Some(summary) = final_summary {
            self.emit_event(
                &thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
        }

        self.turn_done_notify.notify_waiters();
    }

    fn cancel_remaining_tool_calls(
        &self,
        thread_id: &str,
        turn_id: &str,
        step_assistant_id: &str,
        remaining: &[CompletedToolCall],
    ) {
        if remaining.is_empty() {
            return;
        }
        let mut emitted = Vec::with_capacity(remaining.len());
        for rem in remaining {
            let rem_args_json =
                serde_json::to_string(&rem.arguments).unwrap_or_else(|_| "{}".to_string());
            let cancelled_sibling = ConversationItem::Action {
                id: self.next_id("item"),
                turn_id: turn_id.to_string(),
                assistant_item_id: Some(step_assistant_id.to_string()),
                tool_call_id: rem.call_id.clone(),
                tool_name: Some(rem.name.clone()),
                arguments_json: Some(rem_args_json),
                verb: "调用工具".into(),
                target_label: rem.name.clone(),
                detail: Some("前序操作已取消，未执行后续工具调用".into()),
                output_text: Some("操作已随轮次取消".into()),
                diff_preview: None,
                exit_code: None,
                state: ActionState::Cancelled,
                operation_id: None,
                artifact_ref: None,
                created_at: now_millis(),
            };
            if let Ok(mut guard) = self.state.lock() {
                let _ = guard.store.upsert_item(thread_id, &cancelled_sibling);
            }
            emitted.push(cancelled_sibling);
        }
        for item in emitted {
            self.emit_event(thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
    }
}

fn format_model_label(providers: &[ProviderProfile], provider_id: &str, model_id: &str) -> String {
    if let Some(p) = providers.iter().find(|p| p.id == provider_id) {
        let model_label = p
            .models
            .iter()
            .find(|m| m.id == model_id)
            .map(|m| m.label.as_str())
            .unwrap_or(model_id);
        format!("{} · {}", p.name, model_label)
    } else {
        model_id.to_string()
    }
}

fn derive_thread_title(prompt: &str) -> String {
    let first_line = prompt
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("新对话");
    let chars: Vec<char> = first_line.chars().collect();
    if chars.len() <= 26 {
        first_line.to_string()
    } else {
        let head: String = chars.into_iter().take(26).collect();
        format!("{head}…")
    }
}

pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

async fn wait_turn_cancelled(rx: &mut watch::Receiver<bool>) {
    while !*rx.borrow() {
        if rx.changed().await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}

fn truncate_tool_output_utf8(raw: &str, max_bytes: usize) -> String {
    if raw.len() <= max_bytes {
        return raw.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n...[工具输出已截断]", &raw[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context::ContinuationData;
    use crate::credentials::MemorySecretStore;
    use crate::tools::{BoxToolFuture, PreparedAction, ToolExecutionOutput, ToolSpec};
    use serde_json::{json, Value};
    use std::sync::atomic::AtomicUsize;
    use std::time::Duration;
    use sudex_protocol::{ModelOption, SearchStrategy, WireProtocol};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[derive(Debug, Clone)]
    struct RecordedHttpRequest {
        path: String,
        headers: HashMap<String, String>,
        body: Value,
    }

    async fn read_http_request(stream: &mut TcpStream) -> RecordedHttpRequest {
        let mut buf = Vec::new();
        let mut temp = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut temp).await.unwrap();
            assert!(n > 0, "unexpected EOF while reading HTTP headers");
            buf.extend_from_slice(&temp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };

        let header_str = std::str::from_utf8(&buf[..header_end]).unwrap();
        let mut lines = header_str.split("\r\n");
        let req_line = lines.next().unwrap_or("");
        let path = req_line
            .split_whitespace()
            .nth(1)
            .unwrap_or("/")
            .to_string();

        let mut headers = HashMap::new();
        let mut content_length = 0usize;
        for line in lines {
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().to_string();
                if key == "content-length" {
                    content_length = val.parse().unwrap_or(0);
                }
                headers.insert(key, val);
            }
        }

        while buf.len() < header_end + content_length {
            let n = stream.read(&mut temp).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&temp[..n]);
        }

        let body_bytes = &buf[header_end..header_end + content_length];
        let body: Value = serde_json::from_slice(body_bytes).unwrap_or(Value::Null);
        RecordedHttpRequest {
            path,
            headers,
            body,
        }
    }

    async fn write_sse_headers(stream: &mut TcpStream) {
        stream
            .write_all(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        stream.flush().await.unwrap();
    }

    struct CountingToolProvider {
        prepare_calls: AtomicUsize,
        execute_calls: AtomicUsize,
    }

    impl CountingToolProvider {
        fn new() -> Self {
            Self {
                prepare_calls: AtomicUsize::new(0),
                execute_calls: AtomicUsize::new(0),
            }
        }
    }

    impl ToolProvider for CountingToolProvider {
        fn tools(&self) -> Vec<ToolSpec> {
            vec![ToolSpec {
                name: "inspect_nginx".into(),
                description: "Inspect nginx config".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": { "path": { "type": "string" } },
                    "required": ["path"]
                }),
            }]
        }

        fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
            self.prepare_calls.fetch_add(1, Ordering::SeqCst);
            let target = call
                .arguments
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            Box::pin(async move {
                Ok(PreparedAction {
                    verb: "读取配置".into(),
                    target_label: target,
                    detail: None,
                    requires_approval: false,
                    approval_category: None,
                    approval_title: None,
                    approval_steps: Vec::new(),
                    plan_digest: None,
                    diff_preview: None,
                })
            })
        }

        fn execute<'a>(
            &'a self,
            _call: &'a ToolCallRequest,
            _permit: ExecutionPermit,
            _cancel_rx: &'a mut watch::Receiver<bool>,
        ) -> BoxToolFuture<'a, ToolExecutionOutput> {
            self.execute_calls.fetch_add(1, Ordering::SeqCst);
            Box::pin(async {
                Ok(ToolExecutionOutput {
                    operation_id: None,
                    state: OperationState::Succeeded,
                    output_text: "server { listen 443 ssl; }".into(),
                    detail: Some("已完成配置读取".into()),
                    diff_preview: None,
                    exit_code: None,
                    artifact_ref: None,
                })
            })
        }

        fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
            Box::pin(async { Ok(OperationState::Succeeded) })
        }

        fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
            Box::pin(async { Ok(()) })
        }
    }

    #[tokio::test]
    async fn test_1_split_tcp_chunks_chinese_utf8_streaming_zero_garbled_chars() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _req = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;

            let event_1 = "data: {\"choices\":[{\"delta\":{\"content\":\"证书网关端口核验正常\"}}]}\n\n";
            let raw = event_1.as_bytes();
            // Find the 3-byte UTF-8 sequence of '证' (0xE8, 0xAF, 0x81) and split 1 + 2 bytes across TCP flushes!
            let zheng_pos = raw.windows(3).position(|w| w == "证".as_bytes()).unwrap();
            let split_at_1 = zheng_pos + 1;
            // Also split '端' (3 bytes) 2 + 1 bytes across another boundary!
            let duan_pos = raw.windows(3).position(|w| w == "端".as_bytes()).unwrap();
            let split_at_2 = duan_pos + 2;

            sock.write_all(&raw[..split_at_1]).await.unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(12)).await;

            sock.write_all(&raw[split_at_1..split_at_2]).await.unwrap();
            sock.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(12)).await;

            sock.write_all(&raw[split_at_2..]).await.unwrap();
            sock.write_all(b"data: [DONE]\n\n").await.unwrap();
            sock.flush().await.unwrap();
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("local-split".into()),
                name: "Local Split SSE".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "qwen-local".into(),
                    label: "Qwen Local".into(),
                }],
                default_model: "qwen-local".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: Some("D:\\SuMeshing".into()),
                provider_id: Some(p.id),
                model_id: Some("qwen-local".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-utf8-1".into(),
                text: "请检查证书状态".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected turn to start");
        };

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Completed);
        server.await.unwrap();

        let snap = rt.open_thread(&thread.id).unwrap();
        let assistant_texts: Vec<&str> = snap
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(assistant_texts, vec!["证书网关端口核验正常"]);
        assert!(!assistant_texts[0].contains('\u{FFFD}'));
    }

    #[tokio::test]
    async fn test_2_claude_gpt_deepseek_claude_cross_protocol_multi_turn_switching() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1: Claude (with signed thinking block)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_1\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\",\"signature\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"Claude私密签名思考内容\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"signature_delta\",\"signature\":\"sig_claude_secret_001\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"第一轮来自Claude的架构建议。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 2: OpenAI Responses (switched from Claude -> GPT)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"第二轮来自GPT的补充方案。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_openai_002\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 3: DeepSeek Chat Completions (switched from GPT -> DeepSeek)
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"DeepSeek内部推理不外泄\"}}]}\n\n",
                    "data: {\"choices\":[{\"delta\":{\"content\":\"第三轮来自DeepSeek的压测参数。\"},\"finish_reason\":\"stop\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }

            // Turn 4: Switched BACK to Claude after GPT & DeepSeek spoke!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_claude_4\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"第四轮回到Claude完成最终收敛。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

        let claude = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-claude".into()),
                name: "Claude Mock".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: Some("sk-ant-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude Sonnet 4.5".into(),
                }],
                default_model: "claude-sonnet-4-5".into(),
                capabilities: None,
            })
            .unwrap();

        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-openai".into()),
                name: "OpenAI Mock".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: Some("sk-oai-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let deepseek = rt
            .save_provider(SaveProviderInput {
                id: Some("mock-deepseek".into()),
                name: "DeepSeek Mock".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: Some("sk-ds-mock".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "deepseek-chat".into(),
                    label: "DeepSeek V3".into(),
                }],
                default_model: "deepseek-chat".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: Some("多协议连续切换联调".into()),
                scope_label: None,
                provider_id: Some(claude.id.clone()),
                model_id: Some("claude-sonnet-4-5".into()),
            })
            .unwrap();

        // Turn 1: Claude
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c1".into(),
                text: "第一问：请给出网关架构草案".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);

        // Switch to GPT
        let sw1 = rt
            .select_model(SelectModelInput {
                thread_id: thread.id.clone(),
                provider_id: gpt.id.clone(),
                model_id: "gpt-5.4".into(),
            })
            .unwrap();
        assert!(sw1.applied_immediately);

        // Turn 2: GPT
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c2".into(),
                text: "第二问：请补充高可用故障切换".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);

        // Switch to DeepSeek
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: deepseek.id.clone(),
            model_id: "deepseek-chat".into(),
        })
        .unwrap();

        // Turn 3: DeepSeek
        let StartTurnOutcome::Started { turn: t3, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c3".into(),
                text: "第三问：给出连接池压测阈值".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t3.id).await.unwrap().status, TurnStatus::Completed);

        // Switch BACK to Claude
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: claude.id.clone(),
            model_id: "claude-sonnet-4-5".into(),
        })
        .unwrap();

        // Turn 4: Claude again
        let StartTurnOutcome::Started { turn: t4, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "c4".into(),
                text: "第四问：汇总三轮结论".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t4.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        let requests = captured.lock().unwrap();
        assert_eq!(requests.len(), 4);

        // Verify Turn 1..4 request paths and headers
        assert_eq!(requests[0].path, "/v1/messages");
        assert_eq!(requests[1].path, "/v1/responses");
        assert_eq!(requests[2].path, "/v1/chat/completions");
        assert_eq!(requests[3].path, "/v1/messages");
        assert_eq!(requests[0].headers.get("x-api-key").map(String::as_str), Some("sk-ant-mock"));
        assert_eq!(
            requests[0].headers.get("anthropic-version").map(String::as_str),
            Some("2023-06-01")
        );

        // Verify Turn 2 (GPT): contains portable history, NO Anthropic thinking/signature, NO previous_response_id
        let gpt_body_str = serde_json::to_string(&requests[1].body).unwrap();
        assert!(gpt_body_str.contains("第一轮来自Claude的架构建议。"));
        assert!(!gpt_body_str.contains("Claude私密签名思考内容"));
        assert!(!gpt_body_str.contains("sig_claude_secret_001"));
        assert!(requests[1].body.get("previous_response_id").is_none());

        // Verify Turn 3 (DeepSeek): contains portable history from Claude & GPT, NO previous_response_id, NO thinking
        let ds_body_str = serde_json::to_string(&requests[2].body).unwrap();
        assert!(ds_body_str.contains("第一轮来自Claude的架构建议。"));
        assert!(ds_body_str.contains("第二轮来自GPT的补充方案。"));
        assert!(!ds_body_str.contains("previous_response_id"));
        assert!(!ds_body_str.contains("resp_openai_002"));
        assert!(!ds_body_str.contains("Claude私密签名思考内容"));

        // Verify Turn 4 (Back to Claude): new segment after foreign turns -> NO stale Turn 1 thinking block, valid alternating roles!
        let claude4_str = serde_json::to_string(&requests[3].body).unwrap();
        assert!(claude4_str.contains("第三轮来自DeepSeek的压测参数。"));
        assert!(!claude4_str.contains("Claude私密签名思考内容"));
        assert!(!claude4_str.contains("sig_claude_secret_001"));
        assert!(!claude4_str.contains("DeepSeek内部推理不外泄"));
        let msgs = requests[3].body["messages"].as_array().unwrap();
        assert_eq!(msgs.len(), 7); // U1, A1, U2, A2, U3, A3, U4
        for (idx, m) in msgs.iter().enumerate() {
            let expected_role = if idx % 2 == 0 { "user" } else { "assistant" };
            assert_eq!(m["role"].as_str(), Some(expected_role));
        }

        // Verify portable items in final ThreadSnapshot are 100% preserved
        let final_snap = rt.open_thread(&thread.id).unwrap();
        let assistant_replies: Vec<&str> = final_snap
            .items
            .iter()
            .filter_map(|it| match it {
                ConversationItem::AssistantMessage { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            assistant_replies,
            vec![
                "第一轮来自Claude的架构建议。",
                "第二轮来自GPT的补充方案。",
                "第三轮来自DeepSeek的压测参数。",
                "第四轮回到Claude完成最终收敛。",
            ]
        );
    }

    #[tokio::test]
    async fn test_3_truncated_tool_json_never_executes_and_user_interrupt_cleanly_stops() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Request 1: Tool call arguments cut off mid-JSON without [DONE] or finish_reason
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let partial_tool = "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_half\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf\"}}]}}]}\n\n";
                sock.write_all(partial_tool.as_bytes()).await.unwrap();
                sock.flush().await.unwrap();
                // Drop TCP socket abruptly!
            }

            // Request 2: Slow stream cancelled mid-way by user interrupt_turn + pending model switch
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                sock.write_all(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\xAD\xA3\xE5\x9C\xA8\xE8\xBE\x93\xE5\x87\xBA\xE5\x89\x8D\xE5\x8D\x8A\xE6\xAE\xB5\"}}]}\n\n",
                )
                .await
                .unwrap();
                sock.flush().await.unwrap();
                tokio::time::sleep(Duration::from_secs(5)).await;
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("local-tool-mock".into()),
                name: "Local Tool Mock".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![
                    ModelOption {
                        id: "m1".into(),
                        label: "Model 1".into(),
                    },
                    ModelOption {
                        id: "m2".into(),
                        label: "Model 2".into(),
                    },
                ],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id.clone()),
                model_id: Some("m1".into()),
            })
            .unwrap();

        // Subtest A: Disconnected mid-JSON tool call
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-trunc-tool".into(),
                text: "读取配置".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        let done_1 = rt.wait_for_turn(&t1.id).await.unwrap();
        assert_eq!(done_1.status, TurnStatus::Interrupted);
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        // Subtest B: Mid-stream model switch (next-turn pending) + interrupt_turn
        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "cmd-cancel".into(),
                text: "开始长输出".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };

        // Wait until first delta arrives
        loop {
            if let Ok(ev) = rx.recv().await {
                if matches!(ev.payload, RuntimeEventPayload::AssistantDelta { .. }) {
                    break;
                }
            }
        }

        // Switch model while turn is still streaming -> pending_model_switch
        let sw = rt
            .select_model(SelectModelInput {
                thread_id: thread.id.clone(),
                provider_id: p.id.clone(),
                model_id: "m2".into(),
            })
            .unwrap();
        assert!(!sw.applied_immediately);
        assert_eq!(
            sw.snapshot.pending_model_switch.as_ref().map(|s| s.model_id.as_str()),
            Some("m2")
        );

        // Interrupt turn
        rt.interrupt_turn(&thread.id).unwrap();
        let done_2 = rt.wait_for_turn(&t2.id).await.unwrap();
        assert_eq!(done_2.status, TurnStatus::Cancelled);

        let snap = rt.open_thread(&thread.id).unwrap();
        assert_eq!(snap.active_model_id, "m2");
        assert!(snap.pending_model_switch.is_none());
        let last_assistant = snap
            .items
            .iter()
            .rev()
            .find_map(|it| match it {
                ConversationItem::AssistantMessage {
                    text,
                    streaming,
                    interrupted,
                    ..
                } => Some((text.as_str(), *streaming, *interrupted)),
                _ => None,
            })
            .unwrap();
        assert_eq!(last_assistant, ("正在输出前半段", false, true));

        server.abort();
    }

    #[tokio::test]
    async fn test_4_crash_recovery_reconciles_running_turns_and_operations_without_replay() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("sudex-crash.sqlite3");
        let secrets = Arc::new(MemorySecretStore::new());

        {
            let mut store = HistoryStore::open(&db_path, secrets.as_ref(), 1_000).unwrap();
            store
                .create_thread("th-1", "崩溃恢复测试", None, "ollama", "qwen2.5-coder:14b", "seg-1", 1_000)
                .unwrap();
            store
                .insert_turn(
                    &TurnRecord {
                        id: "turn-crash-1".into(),
                        thread_id: "th-1".into(),
                        client_command_id: "cmd-1".into(),
                        provider_id: "ollama".into(),
                        model_id: "qwen2.5-coder:14b".into(),
                        status: TurnStatus::Running,
                        error: None,
                        started_at: 1_010,
                        finished_at: None,
                    },
                    "seg-1",
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::AssistantMessage {
                        id: "item-stream-1".into(),
                        turn_id: "turn-crash-1".into(),
                        text: "生成到一半的回复".into(),
                        provider_id: "ollama".into(),
                        model_id: "qwen2.5-coder:14b".into(),
                        streaming: true,
                        interrupted: false,
                        created_at: 1_015,
                    },
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::Action {
                        id: "item-act-1".into(),
                        turn_id: "turn-crash-1".into(),
                        assistant_item_id: Some("item-stream-1".into()),
                        tool_call_id: "tc-1".into(),
                        tool_name: None,
                        arguments_json: None,
                        verb: "重启服务".into(),
                        target_label: "nginx.service".into(),
                        detail: Some("正在执行 systemctl reload".into()),
                        output_text: None,
                        diff_preview: None,
                        exit_code: None,
                        state: ActionState::Running,
                        operation_id: Some("op-1".into()),
                        artifact_ref: None,
                        created_at: 1_020,
                    },
                )
                .unwrap();
            store
                .upsert_item(
                    "th-1",
                    &ConversationItem::Approval {
                        id: "item-app-1".into(),
                        turn_id: "turn-crash-1".into(),
                        approval_id: "approval-crash-1".into(),
                        title: "确认修改配置".into(),
                        scope_label: "nginx.conf".into(),
                        steps: vec!["写入配置".into()],
                        plan_digest: "digest-1".into(),
                        diff_preview: None,
                        decision: None,
                        cancelled: false,
                        created_at: 1_025,
                    },
                )
                .unwrap();
            store
                .upsert_operation(
                    "op-1",
                    "th-1",
                    "turn-crash-1",
                    "item-act-1",
                    OperationState::Running,
                    None,
                    1_020,
                )
                .unwrap();
        }

        // Reopen via SuDexRuntime — no HTTP server running anywhere, must recover purely locally
        let rt = SuDexRuntime::open(&db_path, secrets, Arc::new(NoopToolProvider)).unwrap();
        let snap = rt.open_thread("th-1").unwrap();
        assert_eq!(snap.turns.len(), 1);
        assert_eq!(snap.turns[0].status, TurnStatus::Interrupted);

        let recovered_msg = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::AssistantMessage {
                    id,
                    streaming,
                    interrupted,
                    text,
                    ..
                } if id == "item-stream-1" => Some((*streaming, *interrupted, text.as_str())),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_msg, (false, true, "生成到一半的回复"));

        let recovered_approval_cancelled = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Approval {
                    id,
                    decision,
                    cancelled,
                    ..
                } if id == "item-app-1" => Some((decision.is_none(), *cancelled)),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_approval_cancelled, (true, true));

        let recovered_action = snap
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Action {
                    id, state, detail, ..
                } if id == "item-act-1" => Some((*state, detail.as_deref().unwrap_or(""))),
                _ => None,
            })
            .unwrap();
        assert_eq!(recovered_action.0, ActionState::Unknown);
        assert!(recovered_action.1.contains("上次运行中断，结果待核实"));
    }

    #[test]
    fn test_5_sqlite_chinese_short_and_long_queries_and_private_continuation_isolation() {
        let secrets = MemorySecretStore::new();
        let mut store = HistoryStore::open_in_memory(&secrets, 10_000).unwrap();

        store
            .create_thread("th-a", "网关证书与端口排查", Some("SuTerm"), "openai", "gpt-5.4", "seg-a", 10_000)
            .unwrap();
        store
            .upsert_item(
                "th-a",
                &ConversationItem::UserMessage {
                    id: "msg-u1".into(),
                    turn_id: "t-1".into(),
                    text: "帮我检查反向代理配置以及 443 端口的 TLS 证书有效期".into(),
                    context_label: None,
                    created_at: 10_010,
                },
            )
            .unwrap();
        store
            .upsert_item(
                "th-a",
                &ConversationItem::AssistantMessage {
                    id: "msg-a1".into(),
                    turn_id: "t-1".into(),
                    text: "已定位死锁原因：互斥锁顺序反转，同时采样率 100%命中 阈值且包含 user_token_key 字段。".into(),
                    provider_id: "openai".into(),
                    model_id: "gpt-5.4".into(),
                    streaming: false,
                    interrupted: false,
                    created_at: 10_020,
                },
            )
            .unwrap();

        // Store private continuation blocks that MUST NEVER appear in search results
        store
            .insert_continuation(&StoredContinuation {
                id: "cont-secret-1".into(),
                thread_id: "th-a".into(),
                turn_id: "t-1".into(),
                assistant_item_id: Some("msg-a1".into()),
                segment_id: "seg-a".into(),
                provider_id: "anthropic".into(),
                endpoint: "https://api.anthropic.com/v1/messages".into(),
                protocol: WireProtocol::AnthropicMessages,
                model_id: "claude-sonnet-4-5".into(),
                adapter_version: ADAPTER_VERSION.into(),
                history_prefix_hash: "abc".into(),
                data: ContinuationData {
                    response_id: Some("resp_secret_id".into()),
                    reasoning_items: Vec::new(),
                    anthropic_thinking: vec![crate::context::AnthropicThinkingBlock {
                        thinking: "绝密内部签名推理琥珀词".into(),
                        signature: "sig_secret".into(),
                    }],
                    reasoning_content: Some("绝密思维链珊瑚词".into()),
                },
                created_at: 10_025,
            })
            .unwrap();

        // 1-char Chinese query ("锁") -> SubstringFallback
        let r_1 = store.search_history("锁", 20).unwrap();
        assert_eq!(r_1.match_strategy, SearchStrategy::SubstringFallback);
        assert_eq!(r_1.hits.len(), 1);
        assert_eq!(r_1.hits[0].item_id.as_deref(), Some("msg-a1"));
        assert!(r_1.hits[0].snippet.contains("锁"));

        // 2-char Chinese queries ("证书", "端口") -> SubstringFallback
        let r_2a = store.search_history("证书", 20).unwrap();
        assert_eq!(r_2a.match_strategy, SearchStrategy::SubstringFallback);
        assert_eq!(r_2a.hits[0].item_id.as_deref(), Some("msg-u1"));
        assert!(r_2a.hits[0].snippet.contains("证书"));

        let r_2b = store.search_history("端口", 20).unwrap();
        assert_eq!(r_2b.hits[0].item_id.as_deref(), Some("msg-u1"));

        // 3+ char Chinese query ("反向代理配置") -> Fts5Trigram
        let r_3 = store.search_history("反向代理配置", 20).unwrap();
        assert_eq!(r_3.match_strategy, SearchStrategy::Fts5Trigram);
        assert_eq!(r_3.hits.len(), 1);
        assert_eq!(r_3.hits[0].item_id.as_deref(), Some("msg-u1"));
        assert!(r_3.hits[0].snippet.contains("反向代理配置"));

        // Special characters `%` and `_` must match literally, not as SQL LIKE wildcards
        let r_pct = store.search_history("100%命中", 20).unwrap();
        assert_eq!(r_pct.hits.len(), 1);
        assert_eq!(r_pct.hits[0].item_id.as_deref(), Some("msg-a1"));

        let r_pct_miss = store.search_history("99%命中", 20).unwrap();
        assert!(r_pct_miss.hits.is_empty());

        let r_under = store.search_history("user_token_key", 20).unwrap();
        assert_eq!(r_under.hits.len(), 1);
        assert_eq!(r_under.hits[0].item_id.as_deref(), Some("msg-a1"));

        let r_under_miss = store.search_history("userXtokenYkey", 20).unwrap();
        assert!(r_under_miss.hits.is_empty());

        // Private continuation blocks must NEVER be searchable
        assert!(store.search_history("琥珀词", 20).unwrap().hits.is_empty());
        assert!(store.search_history("珊瑚词", 20).unwrap().hits.is_empty());
    }

    #[tokio::test]
    async fn test_6_local_loopback_to_public_provider_requires_one_time_consent() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_http_request(&mut sock).await;
            write_sse_headers(&mut sock).await;
            sock.write_all(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"\xE6\x9C\xAC\xE5\x9C\xB0\xE6\xA8\xA1\xE5\x9E\x8B\xE5\x9B\x9E\xE5\xA4\x8D\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            )
            .await
            .unwrap();
        });

        let secrets = Arc::new(MemorySecretStore::new());
        secrets.set_api_key("openai", "sk-public-test").unwrap();
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();

        let local_ollama = rt
            .save_provider(SaveProviderInput {
                id: Some("ollama".into()),
                name: "Ollama 本地".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "qwen2.5-coder:14b".into(),
                    label: "Qwen Local".into(),
                }],
                default_model: "qwen2.5-coder:14b".into(),
                capabilities: None,
            })
            .unwrap();

        let thread = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(local_ollama.id),
                model_id: Some("qwen2.5-coder:14b".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "local-1".into(),
                text: "本地包含内网拓扑说明".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        // Switch to public cloud provider (`openai` -> https://api.openai.com/v1/responses, external_consent_granted == false)
        rt.select_model(SelectModelInput {
            thread_id: thread.id.clone(),
            provider_id: "openai".into(),
            model_id: "gpt-5.4".into(),
        })
        .unwrap();

        // First attempt MUST block before sending any network traffic!
        let blocked = rt
            .start_turn(StartTurnInput {
                thread_id: thread.id.clone(),
                client_command_id: "pub-1".into(),
                text: "继续总结拓扑".into(),
                context_label: None,
            })
            .unwrap();

        match blocked {
            StartTurnOutcome::DestinationConsentRequired {
                provider_id,
                endpoint,
                ..
            } => {
                assert_eq!(provider_id, "openai");
                assert_eq!(endpoint, "https://api.openai.com/v1/responses");
            }
            other => panic!("expected DestinationConsentRequired, got {other:?}"),
        }

        // Grant consent -> provider flag becomes true
        let granted = rt.grant_external_destination("openai").unwrap();
        assert!(granted.external_consent_granted);
    }

    #[tokio::test]
    async fn test_7_unbroken_same_segment_reuses_openai_response_id_and_claude_thinking() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1: OpenAI Responses produces resp_chain_1
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"首轮GPT回复\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_1\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: Same model unbroken -> MUST reuse previous_response_id == resp_chain_1
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"二轮GPT续接回复\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_chain_2\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("chain-gpt".into()),
                name: "Chain GPT".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: Some("sk-chain".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(gpt.id),
                model_id: Some("gpt-5.4".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "chain-1".into(),
                text: "第一问".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        rt.wait_for_turn(&t1.id).await.unwrap();

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "chain-2".into(),
                text: "第二问".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        rt.wait_for_turn(&t2.id).await.unwrap();
        server.await.unwrap();

        let reqs = captured.lock().unwrap();
        assert!(reqs[0].body.get("previous_response_id").is_none());
        assert_eq!(
            reqs[1].body.get("previous_response_id").and_then(Value::as_str),
            Some("resp_chain_1")
        );
        assert_eq!(reqs[1].body["input"].as_array().unwrap().len(), 1);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn test_8_concurrent_start_turn_same_and_distinct_command_ids_are_atomic() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Serve two turns total (one for same-cmd test, one for distinct-cmd test)
            for _ in 0..2 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                tokio::time::sleep(Duration::from_millis(80)).await;
                sock.write_all(
                    b"data: {\"choices\":[{\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
                )
                .await
                .unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(secrets, None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("conc-local".into()),
                name: "Concurrent Local".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("m1".into()),
            })
            .unwrap();

        // 1. Two concurrent calls with the EXACT SAME client_command_id -> 1 Started + 1 Deduplicated, 0 SQLite UNIQUE error
        let barrier1 = Arc::new(std::sync::Barrier::new(2));
        let rt_a = Arc::clone(&rt);
        let rt_b = Arc::clone(&rt);
        let th_a = th.id.clone();
        let th_b = th.id.clone();
        let b1_a = Arc::clone(&barrier1);
        let b1_b = Arc::clone(&barrier1);

        let (res_a, res_b) = tokio::join!(
            tokio::task::spawn_blocking(move || {
                b1_a.wait();
                rt_a.start_turn(StartTurnInput {
                    thread_id: th_a,
                    client_command_id: "same-cmd-1".into(),
                    text: "并发同幂等号".into(),
                    context_label: None,
                })
            }),
            tokio::task::spawn_blocking(move || {
                b1_b.wait();
                rt_b.start_turn(StartTurnInput {
                    thread_id: th_b,
                    client_command_id: "same-cmd-1".into(),
                    text: "并发同幂等号".into(),
                    context_label: None,
                })
            }),
        );

        let out_a = res_a.unwrap().unwrap();
        let out_b = res_b.unwrap().unwrap();
        let mut started_ids = Vec::new();
        let mut dedup_count = 0;
        for out in [out_a, out_b] {
            match out {
                StartTurnOutcome::Started { turn, .. } => started_ids.push(turn.id),
                StartTurnOutcome::Deduplicated { .. } => dedup_count += 1,
                other => panic!("unexpected outcome: {other:?}"),
            }
        }
        assert_eq!(started_ids.len(), 1);
        assert_eq!(dedup_count, 1);
        assert_eq!(
            rt.wait_for_turn(&started_ids[0]).await.unwrap().status,
            TurnStatus::Completed
        );

        // 2. Two concurrent calls with DIFFERENT client_command_ids -> 1 Started + 1 busy Err, 0 double-turn
        let barrier2 = Arc::new(std::sync::Barrier::new(2));
        let rt_c = Arc::clone(&rt);
        let rt_d = Arc::clone(&rt);
        let th_c = th.id.clone();
        let th_d = th.id.clone();
        let b2_c = Arc::clone(&barrier2);
        let b2_d = Arc::clone(&barrier2);

        let (res_c, res_d) = tokio::join!(
            tokio::task::spawn_blocking(move || {
                b2_c.wait();
                rt_c.start_turn(StartTurnInput {
                    thread_id: th_c,
                    client_command_id: "diff-cmd-1".into(),
                    text: "请求 A".into(),
                    context_label: None,
                })
            }),
            tokio::task::spawn_blocking(move || {
                b2_d.wait();
                rt_d.start_turn(StartTurnInput {
                    thread_id: th_d,
                    client_command_id: "diff-cmd-2".into(),
                    text: "请求 B".into(),
                    context_label: None,
                })
            }),
        );

        let out_c = res_c.unwrap();
        let out_d = res_d.unwrap();
        assert_eq!(usize::from(out_c.is_ok()) + usize::from(out_d.is_ok()), 1);
        assert_eq!(usize::from(out_c.is_err()) + usize::from(out_d.is_err()), 1);

        let winning_turn = match (out_c, out_d) {
            (Ok(StartTurnOutcome::Started { turn, .. }), Err(msg))
            | (Err(msg), Ok(StartTurnOutcome::Started { turn, .. })) => {
                assert!(msg.contains("当前对话正在生成中"));
                turn
            }
            other => panic!("expected 1 Started and 1 busy Err, got {other:?}"),
        };

        assert_eq!(
            rt.wait_for_turn(&winning_turn.id).await.unwrap().status,
            TurnStatus::Completed
        );
        let snap = rt.open_thread(&th.id).unwrap();
        assert_eq!(snap.turns.len(), 2);
        server.await.unwrap();
    }

    #[tokio::test]
    async fn test_9_openai_responses_tool_turn_clears_unclosed_response_id_and_preserves_action_in_next_turn() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(Mutex::new(Vec::<RecordedHttpRequest>::new()));
        let captured_clone = Arc::clone(&captured);

        let server = tokio::spawn(async move {
            // Turn 1 Step 1: OpenAI Responses emits a function_call -> executed locally into ConversationItem::Action
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_item.added\ndata: {\"type\":\"response.output_item.added\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"\"}}\n\n",
                    "event: response.function_call_arguments.delta\ndata: {\"type\":\"response.function_call_arguments.delta\",\"item_id\":\"fc_1\",\"delta\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}\n\n",
                    "event: response.output_item.done\ndata: {\"type\":\"response.output_item.done\",\"item\":{\"id\":\"fc_1\",\"call_id\":\"call_1\",\"type\":\"function_call\",\"name\":\"inspect_nginx\",\"arguments\":\"{\\\"path\\\":\\\"/etc/nginx/conf.d/app.conf\\\"}\"}}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_unclosed_fn_1\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 1 Step 2: Multi-step loop feeds function_call + function_call_output back to close the tool turn
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"配置已读取：监听 443 SSL。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_step_2\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: Next user turn MUST NOT pass bare previous_response_id and MUST preserve aligned tool history
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                captured_clone.lock().unwrap().push(req);
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"in_progress\"}}\n\n",
                    "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"已结合配置给出优化方案。\"}\n\n",
                    "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_clean_2\",\"status\":\"completed\"}}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let gpt = rt
            .save_provider(SaveProviderInput {
                id: Some("oai-tool".into()),
                name: "OpenAI Tool".into(),
                protocol: WireProtocol::OpenAiResponses,
                endpoint: format!("http://{addr}/v1/responses"),
                api_key: Some("sk-oai".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "gpt-5.4".into(),
                    label: "GPT-5.4".into(),
                }],
                default_model: "gpt-5.4".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(gpt.id),
                model_id: Some("gpt-5.4".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "oai-t1".into(),
                text: "检查 app.conf".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t1.id).await.unwrap().status, TurnStatus::Completed);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 1);

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "oai-t2".into(),
                text: "现在根据结果分析".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(rt.wait_for_turn(&t2.id).await.unwrap().status, TurnStatus::Completed);
        server.await.unwrap();

        let reqs = captured.lock().unwrap();
        assert_eq!(reqs.len(), 3);
        assert!(reqs[1].body.get("previous_response_id").is_none());
        let step2_input_str = serde_json::to_string(&reqs[1].body["input"]).unwrap();
        assert!(step2_input_str.contains("function_call_output"));
        assert!(step2_input_str.contains("listen 443 ssl"));

        assert!(reqs[2].body.get("previous_response_id").is_none());
        let turn2_body_str = serde_json::to_string(&reqs[2].body["input"]).unwrap();
        assert!(turn2_body_str.contains("/etc/nginx/conf.d/app.conf"));
        assert!(turn2_body_str.contains("listen 443 ssl"));
    }

    #[tokio::test]
    async fn test_10_truncated_finish_reason_length_and_anthropic_max_tokens_never_execute_tools() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. Chat Completions with finish_reason: "length" and empty/partial tool_calls
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_len\",\"function\":{\"name\":\"inspect_nginx\",\"arguments\":\"\"}}]},\"finish_reason\":\"length\"}]}\n\n",
                    "data: [DONE]\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // 2. Anthropic Messages with stop_reason: "max_tokens" and tool_use block
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_trunc_1\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_trunc\",\"name\":\"inspect_nginx\",\"input\":{}}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"max_tokens\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let tool_counter = Arc::new(CountingToolProvider::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::clone(&tool_counter) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let chat_prov = rt
            .save_provider(SaveProviderInput {
                id: Some("trunc-chat".into()),
                name: "Trunc Chat".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();

        let ant_prov = rt
            .save_provider(SaveProviderInput {
                id: Some("trunc-ant".into()),
                name: "Trunc Anthropic".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: Some("sk-ant".into()),
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude-sonnet-4-5".into(),
                    label: "Claude".into(),
                }],
                default_model: "claude-sonnet-4-5".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(chat_prov.id),
                model_id: Some("m1".into()),
            })
            .unwrap();

        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "len-1".into(),
                text: "触发 length 截断".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            rt.wait_for_turn(&t1.id).await.unwrap().status,
            TurnStatus::Interrupted
        );
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        rt.select_model(SelectModelInput {
            thread_id: th.id.clone(),
            provider_id: ant_prov.id,
            model_id: "claude-sonnet-4-5".into(),
        })
        .unwrap();

        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "max-tok-1".into(),
                text: "触发 max_tokens 截断".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        assert_eq!(
            rt.wait_for_turn(&t2.id).await.unwrap().status,
            TurnStatus::Interrupted
        );
        assert_eq!(tool_counter.prepare_calls.load(Ordering::SeqCst), 0);
        assert_eq!(tool_counter.execute_calls.load(Ordering::SeqCst), 0);

        server.await.unwrap();
    }

    #[tokio::test]
    async fn test_11_interrupt_during_approval_cancels_approval_and_sibling_tools_and_blocks_workspace_switch() {
        struct ApprovalMockToolProvider;

        impl ToolProvider for ApprovalMockToolProvider {
            fn tools(&self) -> Vec<ToolSpec> {
                vec![ToolSpec {
                    name: "file_edit".into(),
                    description: "Edit file".into(),
                    input_schema: json!({"type": "object"}),
                }]
            }

            fn set_workspace(&self, root_path: Option<String>) -> Result<WorkspaceInfo, String> {
                Ok(WorkspaceInfo {
                    root_path,
                    display_name: Some("MockWS".into()),
                    is_git_repo: true,
                    has_sukit_skill: false,
                    has_sukit_checker: false,
                })
            }

            fn prepare<'a>(&'a self, call: &'a ToolCallRequest) -> BoxToolFuture<'a, PreparedAction> {
                let target = call
                    .arguments
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                Box::pin(async move {
                    Ok(PreparedAction {
                        verb: "修改文件".into(),
                        target_label: target.clone(),
                        detail: Some("+1 / -0 行".into()),
                        requires_approval: true,
                        approval_category: Some("file_edit".into()),
                        approval_title: Some(format!("确认修改 {target}")),
                        approval_steps: vec![format!("写入 {target}")],
                        plan_digest: Some("digest-fixed".into()),
                        diff_preview: Some("@@ -1 +1,2 @@".into()),
                    })
                })
            }

            fn execute<'a>(
                &'a self,
                _call: &'a ToolCallRequest,
                _permit: ExecutionPermit,
                _cancel_rx: &'a mut watch::Receiver<bool>,
            ) -> BoxToolFuture<'a, ToolExecutionOutput> {
                Box::pin(async {
                    panic!("execute must never run when turn is interrupted at approval");
                })
            }

            fn query<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, OperationState> {
                Box::pin(async { Ok(OperationState::Unknown) })
            }

            fn cancel<'a>(&'a self, _operation_id: &'a str) -> BoxToolFuture<'a, ()> {
                Box::pin(async { Ok(()) })
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Turn 1: emits TWO parallel file_edit calls -> first pauses at Approval -> interrupted!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let _ = read_http_request(&mut sock).await;
                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_app_cancel\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_1\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"a.tsx\\\"}\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"tool_use\",\"id\":\"tu_2\",\"name\":\"file_edit\",\"input\":{}}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"path\\\":\\\"b.tsx\\\"}\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":1}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
            // Turn 2: after interrupt_turn, user can immediately send a fresh prompt cleanly!
            {
                let (mut sock, _) = listener.accept().await.unwrap();
                let req = read_http_request(&mut sock).await;
                let msgs = req.body["messages"].as_array().unwrap();
                // Both cancelled tool_use calls from Turn 1 are closed with is_error=true tool_results!
                assert_eq!(msgs[1]["role"], "assistant");
                assert_eq!(msgs[1]["content"].as_array().unwrap().len(), 2);
                assert_eq!(msgs[2]["role"], "user");
                assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
                assert_eq!(msgs[2]["content"][0]["is_error"], true);
                assert_eq!(msgs[2]["content"][1]["type"], "tool_result");
                assert_eq!(msgs[2]["content"][1]["is_error"], true);

                write_sse_headers(&mut sock).await;
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"m_next_ok\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"已恢复正常对话。\"}}\n\n",
                    "event: content_block_stop\ndata: {\"type\":\"content_block_stop\",\"index\":0}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                    "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
                );
                sock.write_all(sse.as_bytes()).await.unwrap();
            }
        });

        let secrets = Arc::new(MemorySecretStore::new());
        let rt = SuDexRuntime::open_in_memory(
            secrets,
            Some(Arc::new(ApprovalMockToolProvider) as Arc<dyn ToolProvider>),
        )
        .unwrap();

        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("ant-cancel-test".into()),
                name: "Claude Cancel Test".into(),
                protocol: WireProtocol::AnthropicMessages,
                endpoint: format!("http://{addr}/v1/messages"),
                api_key: None,
                clear_api_key: false,
                models: vec![ModelOption {
                    id: "claude".into(),
                    label: "Claude".into(),
                }],
                default_model: "claude".into(),
                capabilities: None,
            })
            .unwrap();

        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("claude".into()),
            })
            .unwrap();

        let mut rx = rt.subscribe();
        let StartTurnOutcome::Started { turn: t1, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-app-cancel-1".into(),
                text: "同时编辑两个文件".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };

        // Wait until first Approval item arrives
        loop {
            let ev = rx.recv().await.unwrap();
            if matches!(
                ev.payload,
                RuntimeEventPayload::ItemUpserted {
                    item: ConversationItem::Approval {
                        decision: None,
                        cancelled: false,
                        ..
                    }
                }
            ) {
                break;
            }
        }

        // Switching workspace while turn is awaiting approval MUST be blocked (P1-2)!
        let ws_switch_err = rt
            .set_workspace(SetWorkspaceInput {
                root_path: Some("D:\\OtherWorkspace".into()),
            })
            .unwrap_err();
        assert!(ws_switch_err.contains("等待审批") || ws_switch_err.contains("正在运行"));

        // Click Stop (`interrupt_turn`) while awaiting approval (P0-1)!
        rt.interrupt_turn(&th.id).unwrap();
        let finished_t1 = rt.wait_for_turn(&t1.id).await.unwrap();
        assert_eq!(finished_t1.status, TurnStatus::Cancelled);

        let snap_after_cancel = rt.open_thread(&th.id).unwrap();
        // Approval must be marked cancelled=true!
        let app_cancelled = snap_after_cancel
            .items
            .iter()
            .find_map(|it| match it {
                ConversationItem::Approval {
                    decision,
                    cancelled,
                    ..
                } => Some((decision.is_none(), *cancelled)),
                _ => None,
            })
            .unwrap();
        assert_eq!(app_cancelled, (true, true));

        // Both tu_1 and tu_2 Actions must be Cancelled!
        let cancelled_actions: Vec<_> = snap_after_cancel
            .items
            .iter()
            .filter(|it| {
                matches!(
                    it,
                    ConversationItem::Action {
                        state: ActionState::Cancelled,
                        ..
                    }
                )
            })
            .collect();
        assert_eq!(cancelled_actions.len(), 2);

        // Workspace switch now succeeds once turn is stopped!
        rt.set_workspace(SetWorkspaceInput {
            root_path: Some("D:\\CleanWorkspace".into()),
        })
        .unwrap();

        // Next user turn immediately starts and completes cleanly with 0 protocol errors!
        let StartTurnOutcome::Started { turn: t2, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id.clone(),
                client_command_id: "cmd-app-cancel-2".into(),
                text: "继续对话".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!()
        };
        let finished_t2 = rt.wait_for_turn(&t2.id).await.unwrap();
        if let Err(join_err) = server.await {
            panic!("mock server panicked: {join_err:?} | t2 error: {:?}", finished_t2.error);
        }
        assert_eq!(
            finished_t2.status,
            TurnStatus::Completed,
            "t2 error: {:?}",
            finished_t2.error
        );
    }

    #[tokio::test]
    async fn test_12_http_redirect_307_is_never_followed() {
        use std::sync::atomic::AtomicBool;
        let target_hit = Arc::new(AtomicBool::new(false));
        let target_hit_clone = Arc::clone(&target_hit);

        let target_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = target_listener.local_addr().unwrap();
        tokio::spawn(async move {
            if target_listener.accept().await.is_ok() {
                target_hit_clone.store(true, Ordering::SeqCst);
            }
        });

        let redirect_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let redirect_addr = redirect_listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = redirect_listener.accept().await.unwrap();
            let _ = read_http_request(&mut s).await;
            let resp = format!(
                "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{target_addr}/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        });

        let rt = SuDexRuntime::open_in_memory(Arc::new(MemorySecretStore::new()), None).unwrap();
        let p = rt
            .save_provider(SaveProviderInput {
                id: Some("loop-redirect".into()),
                name: "Loop Redirect".into(),
                protocol: WireProtocol::OpenAiChatCompletions,
                endpoint: format!("http://{redirect_addr}/v1/chat/completions"),
                api_key: None,
                clear_api_key: false,
                models: vec![sudex_protocol::ModelOption {
                    id: "m1".into(),
                    label: "M1".into(),
                }],
                default_model: "m1".into(),
                capabilities: None,
            })
            .unwrap();
        let th = rt
            .create_thread(CreateThreadInput {
                title: None,
                scope_label: None,
                provider_id: Some(p.id),
                model_id: Some("m1".into()),
            })
            .unwrap();
        let StartTurnOutcome::Started { turn, .. } = rt
            .start_turn(StartTurnInput {
                thread_id: th.id,
                client_command_id: "cmd-redir-307".into(),
                text: "测试重定向拦截".into(),
                context_label: None,
            })
            .unwrap()
        else {
            panic!("expected started");
        };

        let done = rt.wait_for_turn(&turn.id).await.unwrap();
        assert_eq!(done.status, TurnStatus::Failed);
        assert!(done.error.unwrap_or_default().contains("307"));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            !target_hit.load(Ordering::SeqCst),
            "HTTP client must never follow 307 redirects"
        );
    }
}
