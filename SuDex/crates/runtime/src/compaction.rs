use super::{hydrate_snapshot_attachments, now_millis, sukit_report_passed, SuDexRuntime};
use crate::context::{
    compile_provider_request_full, compute_portable_history_hash, filter_pure_failed_turn_items,
};
use crate::providers::{stream_provider_response_with_reasoning_and_fallback, StreamTermination};
use crate::tools::ToolSpec;
use crate::history;
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use sudex_protocol::{
    ActionState, CompactThreadInput, CompactThreadResult, ConversationItem, NoticeTone,
    ProviderProfile, ReasoningEffort, RuntimeEventPayload, ThreadSnapshot,
};
use tokio::sync::watch;

const COMPACTION_MODEL_TIMEOUT_SECS: u64 = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AutoCompactTrigger {
    Pressure,
    OverflowError,
}

pub(crate) fn is_context_overflow_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    if lower.contains("context_length_exceeded")
        || lower.contains("context_window_exceeded")
        || lower.contains("maximum context length")
        || lower.contains("prompt is too long")
        || lower.contains("reduce the length of the messages")
        || lower.contains("exceeds the model's maximum context")
        || lower.contains("exceeds maximum input")
        || lower.contains("max_prompt_tokens")
        || msg.contains("上下文长度超限")
        || msg.contains("超出最大上下文")
        || msg.contains("输入长度超过")
        || msg.contains("tokens 超过上限")
    {
        return true;
    }
    let mentions_context_or_tokens = lower.contains("context window")
        || lower.contains("context limit")
        || lower.contains("token limit")
        || lower.contains("tokens");
    let mentions_overflow = lower.contains("exceed")
        || lower.contains("overflow")
        || lower.contains("too long")
        || lower.contains("too large")
        || lower.contains("string_above_max_length");
    mentions_context_or_tokens && mentions_overflow
}

fn select_balanced_auto_compact_slice(
    eligible: &[(i64, ConversationItem)],
    active_turn_id: &str,
    aggressive_for_overflow: bool,
) -> Vec<(i64, ConversationItem)> {
    if eligible.is_empty() {
        return Vec::new();
    }

    // Partition `eligible` into tool-pairing-balanced units:
    // - `[UserMessage]`
    // - `[AssistantMessage, Action*, ...]` (an assistant message and all its paired tool actions)
    // - `[Action]` (standalone legacy action if any)
    let mut units: Vec<Vec<(i64, ConversationItem)>> = Vec::new();
    let mut idx = 0usize;
    while idx < eligible.len() {
        match &eligible[idx].1 {
            ConversationItem::UserMessage { .. } => {
                units.push(vec![eligible[idx].clone()]);
                idx += 1;
            }
            ConversationItem::AssistantMessage { id: asst_id, .. } => {
                let mut group = vec![eligible[idx].clone()];
                let parent_id = asst_id.clone();
                idx += 1;
                while idx < eligible.len() {
                    match &eligible[idx].1 {
                        ConversationItem::Action {
                            assistant_item_id, ..
                        } if assistant_item_id.as_deref() == Some(parent_id.as_str())
                            || assistant_item_id.is_none() =>
                        {
                            group.push(eligible[idx].clone());
                            idx += 1;
                        }
                        _ => break,
                    }
                }
                units.push(group);
            }
            _ => {
                units.push(vec![eligible[idx].clone()]);
                idx += 1;
            }
        }
    }

    if units.is_empty() {
        return Vec::new();
    }

    let unit_chars = |u: &[(i64, ConversationItem)]| -> usize {
        u.iter()
            .map(|(_, it)| match it {
                ConversationItem::UserMessage { text, .. } => text.chars().count(),
                ConversationItem::AssistantMessage { text, .. } => text.chars().count(),
                ConversationItem::Action {
                    detail,
                    output_text,
                    ..
                } => {
                    detail.as_deref().map_or(0, |s| s.chars().count())
                        + output_text.as_deref().map_or(0, |s| s.chars().count())
                }
                _ => 0,
            })
            .sum()
    };

    let first_active_unit = units.iter().position(|u| {
        u.first()
            .and_then(|(_, it)| it.turn_id())
            .is_some_and(|tid| tid == active_turn_id)
    });

    // Prefer compacting completed prior turns first whenever prior turns hold meaningful weight,
    // keeping the active turn's UserMessage and in-progress steps verbatim.
    if let Some(active_u_idx) = first_active_unit {
        if active_u_idx > 0 {
            let prior_chars: usize = units[..active_u_idx].iter().map(|u| unit_chars(u)).sum();
            let active_units_len = units.len() - active_u_idx;
            if active_units_len <= 2 || prior_chars >= 240 {
                return units[..active_u_idx].iter().flatten().cloned().collect();
            }
        }
    }

    // Otherwise (single giant multi-step turn or tiny prior turns), compact earlier balanced units
    // while retaining the latest unit (either the active UserMessage at round 0 or latest tool step).
    if units.len() >= 3 {
        return units[..units.len() - 1].iter().flatten().cloned().collect();
    }

    // Extreme fallback ONLY on confirmed provider overflow when `[UserMessage, HugeStep1]` alone
    // exceeded the model's context window: compact both into the summary so the turn can recover.
    if aggressive_for_overflow && units.len() == 2 {
        let total_chars: usize = units.iter().map(|u| unit_chars(u)).sum();
        if total_chars >= 160 {
            return units.into_iter().flatten().collect();
        }
    }

    Vec::new()
}

impl SuDexRuntime {
    fn prompt_item(&self, turn_id: &str, text: String) -> ConversationItem {
        ConversationItem::UserMessage {
            id: self.next_id("item"),
            turn_id: turn_id.into(),
            text,
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: now_millis(),
        }
    }

    async fn request_compaction_summary(
        &self,
        row: &history::ThreadRow,
        provider: &ProviderProfile,
        api_key: Option<&str>,
        mut items: Vec<ConversationItem>,
        contexts: &HashMap<String, String>,
        instructions: Option<&str>,
        tools: &[ToolSpec],
        effort: ReasoningEffort,
        focus: Option<&str>,
        cancel: &mut watch::Receiver<bool>,
    ) -> Option<String> {
        if !provider.is_local_loopback
            && (api_key.is_none() || (row.has_local_history && !provider.external_consent_granted))
        {
            return None;
        }
        let (mut continuations, segment_turns) = {
            let guard = self.state.lock().ok()?;
            (
                guard.store.list_continuations(&row.id).ok()?,
                guard
                    .store
                    .turn_ids_for_segment(&row.id, &row.active_segment_id)
                    .ok()?,
            )
        };
        let item_indices: HashMap<_, _> = items
            .iter()
            .enumerate()
            .map(|(i, it)| (it.id(), i))
            .collect();
        continuations.retain(|c| {
            c.segment_id == row.active_segment_id
                && c.assistant_item_id
                    .as_deref()
                    .is_some_and(|id| item_indices.contains_key(id))
        });

        // A continuation is sealed when the assistant finishes, before its tool results arrive.
        let prefix_end = continuations
            .last()
            .and_then(|c| c.assistant_item_id.as_deref())
            .and_then(|id| item_indices.get(id))
            .map_or(items.len(), |idx| idx + 1);
        if continuations.last().is_some_and(|c| {
            c.history_prefix_hash != compute_portable_history_hash(&items[..prefix_end])
        }) {
            continuations.clear();
        }

        let mut prompt = String::from("请将以上历史对话压缩为简洁、客观的中文工作交接摘要，仅基于事实，不调用工具，直接输出 800 字以内的正文。\n\
            1. 目标\n\
            2. 已完成事项与关键文件路径\n\
            3. 重要决策与结论\n\
            4. 剩余待办事项\n\
            5. 已排除方向与关键报错（仅在历史中出现过命令/测试报错或失败尝试时简要列出报错关键信息与动作/Spill ID；若无失败尝试直接省略本项）");
        if let Some(focus) = focus {
            prompt.push_str(&format!("\n重点关注：{focus}"));
        }
        items.push(self.prompt_item(&self.next_id("compact-turn"), prompt));
        let (prefix, tail) = items.split_at(prefix_end);
        let mut compiled = compile_provider_request_full(
            provider,
            &row.active_model_id,
            &row.active_segment_id,
            prefix,
            tail,
            &continuations,
            tools,
            Some(&segment_turns),
            instructions,
            Some(contexts),
            effort,
            row.compaction_summary.as_deref(),
            Some(&|id| self.load_request_image(id)),
        );
        crate::context::apply_fast_mode_to_request(
            provider,
            &row.active_model_id,
            &mut compiled.body,
            row.fast_mode,
        );
        let res = tokio::time::timeout(
            Duration::from_secs(COMPACTION_MODEL_TIMEOUT_SECS),
            stream_provider_response_with_reasoning_and_fallback(
                self.http_for(provider),
                self.http_fallback_for(provider),
                provider,
                api_key,
                &compiled.body,
                cancel,
                |_| {},
                |_| {},
            ),
        )
        .await
        .ok()
        .and_then(Result::ok);
        if let Ok(mut guard) = self.state.lock() {
            guard.memory.entry(row.id.clone()).or_default().record_request(
                &compiled.body,
                &row.active_segment_id,
                res.as_ref().and_then(|r| r.usage.as_ref()),
            );
        }
        let res = res?;
        (res.termination == StreamTermination::Completed
            && res.tool_calls.is_empty()
            && !res.full_text.trim().is_empty())
        .then(|| res.full_text.trim().chars().take(2400).collect())
    }

    pub async fn compact_thread(
        &self,
        input: CompactThreadInput,
    ) -> Result<CompactThreadResult, String> {
        let focus_note = input
            .focus_note
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        enum CompactPrep {
            Noop(ThreadSnapshot),
            Ready {
                row: history::ThreadRow,
                provider_opt: Option<ProviderProfile>,
                api_key: Option<zeroize::Zeroizing<String>>,
                to_compact_items: Vec<ConversationItem>,
                cutoff_seq: i64,
                compacted_count: u32,
                turn_contexts: HashMap<String, String>,
            },
        }

        // Acquire per-thread exclusive busy guard (RAII Drop releases on any early return or panic)
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或点击停止后再压缩上下文",
        )?;
        let workspace = self.state.lock().map_err(|_| "运行态存储锁异常")?
            .store.get_thread_row(&input.thread_id)?.and_then(|r| r.workspace_root)
            .or_else(|| self.tools.workspace_info().root_path);
        let (sys_instructions, tool_specs, ..) =
            self.compose_system_instructions_and_tools_for(workspace.as_deref());

        let prep = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("当前对话正在运行或等待审批，请先等待完成或点击停止后再压缩上下文".into());
            }
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let providers = guard.store.list_providers(self.secrets.as_ref())?;
            // Never fall back to an unrelated provider with the old active_model_id;
            // if the bound provider was deleted/missing, fall back cleanly to local summary.
            let provider_opt = providers
                .iter()
                .find(|p| p.id == row.active_provider_id)
                .cloned();
            let api_key = provider_opt
                .as_ref()
                .and_then(|p| self.secrets.get_api_key(&p.id).ok().flatten());
            let snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let items_with_seq = guard.store.list_items_with_seq(&input.thread_id)?;
            let turn_contexts = guard.store.list_turn_contexts(&input.thread_id)?;

            let prev_cutoff = row.compaction_cutoff_seq.unwrap_or(0);
            let active_seq_items: Vec<(i64, ConversationItem)> = items_with_seq
                .into_iter()
                .filter(|(seq, item)| {
                    *seq > prev_cutoff
                        && matches!(
                            item,
                            ConversationItem::UserMessage { .. }
                                | ConversationItem::AssistantMessage { .. }
                                | ConversationItem::Action { .. }
                        )
                })
                .collect();

            // Exclude pure failed turns from compaction accounting
            let filtered_ids: HashSet<String> = filter_pure_failed_turn_items(
                &active_seq_items
                    .iter()
                    .map(|(_, it)| it.clone())
                    .collect::<Vec<_>>(),
                &snap.turns,
            )
            .into_iter()
            .map(|it| it.id().to_string())
            .collect();

            let eligible: Vec<(i64, ConversationItem)> = active_seq_items
                .into_iter()
                .filter(|(_, it)| filtered_ids.contains(it.id()))
                .collect();

            // Retain the latest user turn tail when multiple turns exist;
            // if only 1 turn exists with enough material, allow compacting all of it unless already minimal.
            let last_user_turn_id = eligible.iter().rev().find_map(|(_, it)| match it {
                ConversationItem::UserMessage { turn_id, .. } => Some(turn_id.clone()),
                _ => None,
            });
            let distinct_user_turns: HashSet<&str> = eligible
                .iter()
                .filter_map(|(_, it)| match it {
                    ConversationItem::UserMessage { turn_id, .. } => Some(turn_id.as_str()),
                    _ => None,
                })
                .collect();

            let compact_slice: Vec<(i64, ConversationItem)> = if distinct_user_turns.len() >= 2 {
                if let Some(ref tail_tid) = last_user_turn_id {
                    let first_tail_idx = eligible
                        .iter()
                        .position(|(_, it)| it.turn_id() == Some(tail_tid.as_str()))
                        .unwrap_or(eligible.len());
                    eligible[..first_tail_idx].to_vec()
                } else {
                    Vec::new()
                }
            } else {
                // Single turn: compact only if there are >= 3 items or >= 320 chars of text
                let total_chars: usize = eligible
                    .iter()
                    .map(|(_, it)| match it {
                        ConversationItem::UserMessage { text, .. } => text.chars().count(),
                        ConversationItem::AssistantMessage { text, .. } => text.chars().count(),
                        ConversationItem::Action {
                            detail,
                            output_text,
                            ..
                        } => {
                            detail.as_deref().map_or(0, |s| s.chars().count())
                                + output_text.as_deref().map_or(0, |s| s.chars().count())
                        }
                        _ => 0,
                    })
                    .sum();
                if eligible.len() >= 3 || (eligible.len() >= 2 && total_chars >= 320) {
                    eligible
                } else {
                    Vec::new()
                }
            };

            if compact_slice.is_empty() {
                let mut current_snap = snap;
                guard.populate_snapshot_metadata(
                    &mut current_snap,
                    self.tools.as_ref(),
                    self.secrets.as_ref(),
                    sys_instructions.as_deref(),
                );
                CompactPrep::Noop(current_snap)
            } else {
                let cutoff_seq = compact_slice.last().map(|(seq, _)| *seq).unwrap_or(prev_cutoff);
                let compacted_count = compact_slice.len() as u32;
                let to_compact_items: Vec<ConversationItem> =
                    compact_slice.into_iter().map(|(_, it)| it).collect();
                CompactPrep::Ready {
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                }
            }
        };

        let (row, provider_opt, api_key, to_compact_items, cutoff_seq, compacted_count, turn_contexts) =
            match prep {
                CompactPrep::Noop(mut current_snap) => {
                    hydrate_snapshot_attachments(&mut current_snap, self.attachments.as_ref());
                    return Ok(CompactThreadResult {
                        snapshot: current_snap,
                        compacted_count: 0,
                        used_model_summary: false,
                        note: "当前上下文已足够精简，无需压缩".into(),
                    });
                }
                CompactPrep::Ready {
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                } => (
                    row,
                    provider_opt,
                    api_key,
                    to_compact_items,
                    cutoff_seq,
                    compacted_count,
                    turn_contexts,
                ),
            };

        let fallback_summary = build_deterministic_compaction_summary(
            row.compaction_summary.as_deref(),
            &to_compact_items,
            focus_note.as_deref(),
        );

        let blocked_by_external_consent = provider_opt.as_ref().is_some_and(|p| {
            !p.is_local_loopback && row.has_local_history && !p.external_consent_granted
        });
        let model_summary = if let Some(provider) = &provider_opt {
            let caps = sudex_protocol::resolve_model_capabilities(
                provider.protocol,
                &row.active_model_id,
                Some(&provider.capabilities),
            );
            let (_cancel_tx, mut cancel) = watch::channel(false);
            self.request_compaction_summary(
                &row,
                provider,
                api_key.as_deref().map(String::as_str),
                to_compact_items,
                &turn_contexts,
                sys_instructions.as_deref(),
                if caps.supports_tools {
                    &tool_specs
                } else {
                    &[]
                },
                row.reasoning_effort,
                focus_note.as_deref(),
                &mut cancel,
            )
            .await
        } else {
            None
        };
        let used_model_summary = model_summary.is_some();
        let final_summary = model_summary.unwrap_or(fallback_summary);

        let (notice_item, summary, mut snapshot, note_text) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("压缩期间对话已开始新轮次，已取消本次压缩以避免冲突".into());
            }
            let latest_row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| "压缩期间会话已被删除，已中止写入".to_string())?;
            if latest_row.compaction_cutoff_seq != row.compaction_cutoff_seq {
                return Err("压缩期间上下文状态已发生变化，已中止覆盖写入".into());
            }
            let now_ms = now_millis();
            let new_segment_id = self.next_id("seg");
            guard.store.update_thread_compaction(
                &input.thread_id,
                &final_summary,
                cutoff_seq,
                &new_segment_id,
                now_ms,
            )?;

            guard.memory.entry(input.thread_id.to_owned()).or_default().compacted_segment = Some(new_segment_id.clone());
            let mut preview_snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "压缩后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut preview_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            let new_pct = preview_snap
                .context_usage
                .as_ref()
                .map(|u| u.usage_percent)
                .unwrap_or(0);
            let note_text = if blocked_by_external_consent {
                format!(
                    "因会话包含本地模型历史且目标公网服务商尚未获外发授权，已仅在本地生成结构化摘要（已压缩此前 {compacted_count} 条消息，上下文占比降至 {new_pct}%）"
                )
            } else {
                let mode_label = if used_model_summary {
                    "模型摘要"
                } else {
                    "本地结构化摘要"
                };
                format!(
                    "已压缩此前 {compacted_count} 条消息（{mode_label}），上下文占比降至 {new_pct}%"
                )
            };

            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: note_text.clone(),
                created_at: now_ms + 1,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;

            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "压缩后读取会话摘要失败".to_string())?;
            let mut final_snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "压缩后读取最终会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut final_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, final_snap, note_text)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(CompactThreadResult {
            snapshot,
            compacted_count,
            used_model_summary,
            note: note_text,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn try_auto_compact_in_turn(
        &self,
        thread_id: &str,
        active_turn_id: &str,
        step_assistant_id: &str,
        provider: &ProviderProfile,
        sys_instructions: Option<&str>,
        tool_specs: &[ToolSpec],
        reasoning_effort: ReasoningEffort,
        trigger: AutoCompactTrigger,
        cancel_rx: &mut watch::Receiver<bool>,
    ) -> Option<String> {
        if *cancel_rx.borrow() {
            return None;
        }

        let (row, api_key, to_compact_items, cutoff_seq, compacted_count, turn_contexts) = {
            let guard = self.state.lock().ok()?;
            let row = guard.store.get_thread_row(thread_id).ok().flatten()?;
            let snap = guard
                .store
                .load_snapshot(thread_id, self.current_seq())
                .ok()
                .flatten()?;
            let items_with_seq = guard.store.list_items_with_seq(thread_id).ok()?;
            let turn_contexts = guard.store.list_turn_contexts(thread_id).ok()?;
            let api_key = self.secrets.get_api_key(&provider.id).ok().flatten();

            let prev_cutoff = row.compaction_cutoff_seq.unwrap_or(0);
            let active_seq_items: Vec<(i64, ConversationItem)> = items_with_seq
                .into_iter()
                .filter(|(seq, item)| {
                    *seq > prev_cutoff
                        && item.id() != step_assistant_id
                        && matches!(
                            item,
                            ConversationItem::UserMessage { .. }
                                | ConversationItem::AssistantMessage { .. }
                                | ConversationItem::Action { .. }
                        )
                })
                .collect();

            let filtered_ids: HashSet<String> = filter_pure_failed_turn_items(
                &active_seq_items
                    .iter()
                    .map(|(_, it)| it.clone())
                    .collect::<Vec<_>>(),
                &snap.turns,
            )
            .into_iter()
            .map(|it| it.id().to_string())
            .collect();

            let eligible: Vec<(i64, ConversationItem)> = active_seq_items
                .into_iter()
                .filter(|(_, it)| filtered_ids.contains(it.id()))
                .collect();

            let compact_slice = select_balanced_auto_compact_slice(
                &eligible,
                active_turn_id,
                trigger == AutoCompactTrigger::OverflowError,
            );
            if compact_slice.is_empty() {
                return None;
            }
            let cutoff_seq = compact_slice.last().map(|(seq, _)| *seq)?;
            if cutoff_seq <= prev_cutoff {
                return None;
            }
            let compacted_count = compact_slice.len() as u32;
            let to_compact_items: Vec<ConversationItem> =
                compact_slice.into_iter().map(|(_, it)| it).collect();
            (
                row,
                api_key,
                to_compact_items,
                cutoff_seq,
                compacted_count,
                turn_contexts,
            )
        };

        let fallback_summary = build_deterministic_compaction_summary(
            row.compaction_summary.as_deref(),
            &to_compact_items,
            None,
        );

        let model_summary = self
            .request_compaction_summary(
                &row,
                provider,
                api_key.as_deref().map(String::as_str),
                to_compact_items,
                &turn_contexts,
                sys_instructions,
                tool_specs,
                reasoning_effort,
                None,
                cancel_rx,
            )
            .await;
        let used_model_summary = model_summary.is_some();
        let final_summary = model_summary.unwrap_or(fallback_summary);

        if *cancel_rx.borrow() {
            return None;
        }

        let new_segment_id = self.next_id("seg");
        let (notice_item, summary_opt) = {
            let mut guard = self.state.lock().ok()?;
            let latest_row = guard.store.get_thread_row(thread_id).ok().flatten()?;
            if latest_row.compaction_cutoff_seq != row.compaction_cutoff_seq {
                return None;
            }
            let now_ms = now_millis();
            guard
                .store
                .update_thread_compaction(
                    thread_id,
                    &final_summary,
                    cutoff_seq,
                    &new_segment_id,
                    now_ms,
                )
                .ok()?;
            let _ = guard
                .store
                .update_turn_segment(active_turn_id, &new_segment_id);

            guard.memory.entry(thread_id.to_owned()).or_default().compacted_segment = Some(new_segment_id.clone());
            let mut preview_snap = guard
                .store
                .load_snapshot(thread_id, self.current_seq())
                .ok()
                .flatten()?;
            guard.populate_snapshot_metadata(
                &mut preview_snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions,
            );
            let new_pct = preview_snap
                .context_usage
                .as_ref()
                .map(|u| u.usage_percent)
                .unwrap_or(0);
            let mode_label = if used_model_summary {
                "模型摘要"
            } else {
                "本地结构化摘要"
            };
            let trigger_prefix = match trigger {
                AutoCompactTrigger::Pressure => "上下文接近窗口上限，已自动压缩",
                AutoCompactTrigger::OverflowError => "检测到上下文长度超限，已自动压缩",
            };
            let note_text = format!(
                "{trigger_prefix}此前 {compacted_count} 条消息（{mode_label}），占比降至 {new_pct}%，继续执行当前任务"
            );
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: Some(active_turn_id.to_string()),
                tone: NoticeTone::Info,
                text: note_text,
                created_at: now_ms + 1,
            };
            guard.store.upsert_item(thread_id, &notice_item).ok()?;
            let summary_opt = guard.store.get_thread_summary(thread_id, None).ok().flatten();
            (notice_item, summary_opt)
        };

        self.emit_event(
            thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        if let Some(summary) = summary_opt {
            self.emit_event(
                thread_id,
                RuntimeEventPayload::ThreadSummaryUpdated { summary },
            );
        }
        Some(new_segment_id)
    }
}

pub(crate) fn build_deterministic_compaction_summary(
    prev_summary: Option<&str>,
    items: &[ConversationItem],
    focus_note: Option<&str>,
) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(prev) = prev_summary.map(str::trim).filter(|s| !s.is_empty()) {
        let clipped: String = prev.chars().take(600).collect();
        lines.push(format!("### 历史摘要继承\n{clipped}"));
    }

    let mut goals: Vec<String> = Vec::new();
    let mut actions: Vec<String> = Vec::new();
    let mut conclusions: Vec<String> = Vec::new();
    let mut failures = Vec::new();

    for item in items {
        match item {
            ConversationItem::UserMessage {
                text,
                referenced_files,
                attachments,
                text_attachments,
                ..
            } => {
                let brief: String = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(140)
                    .collect();
                let mut entry = brief;
                if !referenced_files.is_empty() {
                    entry.push_str(&format!("（引用文件：{}）", referenced_files.join(", ")));
                }
                if !attachments.is_empty() {
                    entry.push_str(&format!("（附图片 {} 张）", attachments.len()));
                }
                if !text_attachments.is_empty() {
                    entry.push_str(&format!("（附文本 {} 份）", text_attachments.len()));
                }
                if !entry.trim().is_empty() && goals.len() < 6 {
                    goals.push(format!("- {entry}"));
                }
            }
            ConversationItem::Action {
                verb,
                target_label,
                state,
                detail,
                undone, id, tool_name, exit_code, output_text,
                ..
            } => {
                let output = output_text.as_deref().unwrap_or_default();
                let failed = *state == ActionState::Failed
                    || exit_code.is_some_and(|code| code != 0)
                    || (tool_name.as_deref() == Some("sukit_check")
                        && *state == ActionState::Succeeded
                        && (sukit_report_passed(output) == Some(false)
                            || detail
                                .as_deref()
                                .is_some_and(|d| d.starts_with("检出 ") || d.starts_with("依赖身份门禁失败"))));
                if failed {
                    let diagnostic = if tool_name.as_deref() == Some("sukit_check") {
                        detail.as_deref()
                    } else {
                        output
                            .lines()
                            .find(|line| line.to_ascii_lowercase().contains("error"))
                            .or_else(|| output.lines().rev().find(|line| !line.trim().is_empty()))
                    }
                    .or(detail.as_deref())
                    .unwrap_or_default();
                    let spill = output
                        .split_once("spill_id=`")
                        .and_then(|(_, s)| s.split_once('`'))
                        .map(|(id, _)| format!(" · Spill {id}"))
                        .unwrap_or_default();
                    let code = exit_code.map(|c| format!(" exit={c}")).unwrap_or_default();
                    failures.push(format!(
                        "- {verb} {target_label}（Action {id}{spill}{code}）：{}",
                        diagnostic.chars().take(140).collect::<String>()
                    ));
                }
                if actions.len() < 10 {
                    let state_str = if *undone {
                        "已撤销".to_string()
                    } else {
                        format!("{state:?}")
                    };
                    let extra = detail
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| format!("：{}", s.chars().take(80).collect::<String>()))
                        .unwrap_or_default();
                    actions.push(format!("- [{state_str}] {verb} `{target_label}`{extra}"));
                }
            }
            ConversationItem::AssistantMessage { text, .. } => {
                let cleaned: String = text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(180)
                    .collect();
                if !cleaned.is_empty() {
                    conclusions.push(format!("- {cleaned}"));
                }
            }
            _ => {}
        }
    }

    if !goals.is_empty() {
        lines.push(format!("### 目标与提问\n{}", goals.join("\n")));
    }
    if !actions.is_empty() {
        lines.push(format!("### 已执行操作与关键文件\n{}", actions.join("\n")));
    }
    if !conclusions.is_empty() {
        let tail_start = conclusions.len().saturating_sub(4);
        lines.push(format!(
            "### 关键结论\n{}",
            conclusions[tail_start..].join("\n")
        ));
    }
    if let Some(focus) = focus_note.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("### 后续关注重点\n- {focus}"));
    }

    let joined = lines.join("\n\n");
    if !failures.is_empty() {
        let tail = failures.len().saturating_sub(4);
        let section: String = failures[tail..].join("\n").chars().take(900).collect();
        let body: String = joined.chars().take(2380 - section.chars().count()).collect();
        return format!("{body}\n\n### 已排除方向与关键报错\n{section}");
    }
    if joined.trim().is_empty() {
        "此前已进行若干轮对话与排查。".to_string()
    } else {
        joined.chars().take(2400).collect()
    }
}
