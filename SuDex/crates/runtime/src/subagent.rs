use crate::context::{
    compile_provider_request_full, compute_portable_history_hash, StoredContinuation,
    ADAPTER_VERSION,
};
use crate::mcp::{
    append_mcp_tool_specs, is_approval_free_readonly, search_mcp_tools, McpCatalog,
    MCP_DIRECT_TOOL_LIMIT,
};
use crate::providers::{stream_provider_response_with_reasoning_and_fallback, StreamTermination};
use crate::spill::{
    execute_builtin_tool_output_read, prepare_builtin_tool_output_read, tool_output_read_spec,
};
use crate::tools::{
    ExecutionPermit, OutputChunkSink, PreparedAction, ToolCallRequest, ToolExecutionOutput,
    ToolSpec,
};
use crate::{
    execute_builtin_skill_read, now_millis, truncate_tool_output_utf8, wait_turn_cancelled,
    SuDexRuntime, MAX_ACTION_OUTPUT_TEXT_BYTES, MAX_PARALLEL_READONLY_TOOLS,
};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Arc;
use sudex_protocol::{
    ActionState, AskUserOption, AskUserQuestion, ConversationItem, OperationState, ProviderProfile,
    ReasoningEffort, SkillEntry, UserQuestionAnswer,
};
use tokio::sync::watch;

pub const MAX_SUBAGENT_ROUNDS: usize = 6;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SubagentRole {
    Explore,
    Review,
}

impl SubagentRole {
    pub fn from_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "review" | "code_review" | "codereview" | "audit" | "reviewer" => Self::Review,
            _ => Self::Explore,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Explore => "explore",
            Self::Review => "review",
        }
    }

    pub fn label_zh(self) -> &'static str {
        match self {
            Self::Explore => "探索",
            Self::Review => "审查",
        }
    }
}

#[derive(Debug, Clone)]
pub struct SubagentTaskSpec {
    pub role: SubagentRole,
    pub title: String,
    pub prompt: String,
}

pub fn delegate_subagent_spec() -> ToolSpec {
    ToolSpec {
        name: "delegate_subagent".into(),
        description: "派生隔离上下文的进程内只读子智能体执行广度代码检索（explore）或独立代码审查（review）。子智能体在独立上下文中运行多步只读工具并仅向主会话返回高信噪比结论，避免中间搜索日志污染主窗口；支持在同一轮并行调用多个子智能体。".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "role": {
                    "type": "string",
                    "enum": ["explore", "review"],
                    "description": "子智能体角色：explore 用于快速检索目录、定位定义与梳理调用链；review 用于独立视角审查改动、边界条件与潜在缺陷。"
                },
                "title": {
                    "type": "string",
                    "description": "简短清晰的子任务标题（4～24 字），用于工作台右栏展示，例如「梳理权限门禁与存储层」。"
                },
                "prompt": {
                    "type": "string",
                    "description": "交给子智能体的具体调研问题、涉及模块线索与期望返回的结论要点。"
                }
            },
            "required": ["prompt"]
        }),
    }
}

pub fn parse_subagent_arguments(args: &Value) -> Result<SubagentTaskSpec, String> {
    let prompt = args
        .get("prompt")
        .or_else(|| args.get("task"))
        .or_else(|| args.get("query"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "delegate_subagent 缺少非空任务描述参数 prompt".to_string())?;

    let role = args
        .get("role")
        .and_then(Value::as_str)
        .map(SubagentRole::from_loose)
        .unwrap_or(SubagentRole::Explore);

    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(36).collect::<String>())
        .unwrap_or_else(|| {
            let first_line = prompt.lines().next().unwrap_or(prompt).trim();
            first_line.chars().take(24).collect()
        });

    Ok(SubagentTaskSpec {
        role,
        title,
        prompt: prompt.to_string(),
    })
}

pub fn prepare_builtin_subagent(call: &ToolCallRequest) -> Result<PreparedAction, String> {
    let spec = parse_subagent_arguments(&call.arguments)?;
    Ok(PreparedAction {
        verb: format!("子智能体 · {}", spec.role.label_zh()),
        target_label: spec.title,
        detail: Some(format!("独立只读{}子任务", spec.role.label_zh())),
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    })
}

pub fn ask_user_spec() -> ToolSpec {
    ToolSpec {
        name: "ask_user".into(),
        description: "当需求边界、技术路线或实现细节存在关键取舍时，向用户弹出结构化多选提问卡片（1～4 个问题，支持单选/多选预设选项与自由补充输入；在规划只读模式与常规模式下均可用）。".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "title": {
                    "type": "string",
                    "description": "提问卡片标题，例如「确认实施方案细节」"
                },
                "questions": {
                    "type": "array",
                    "description": "结构化问题列表（1～4 题）",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": { "type": "string", "description": "问题标识，如 q-1" },
                            "header": { "type": "string", "description": "简短分类标签（2～10 字），如「缓存策略」" },
                            "question": { "type": "string", "description": "具体问题内容" },
                            "multiSelect": { "type": "boolean", "description": "是否允许多选（默认 false 单选）" },
                            "options": {
                                "type": "array",
                                "description": "2～6 个候选项；建议将推荐项放在第一位并在 label 中注明「（推荐）」",
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "label": { "type": "string", "description": "选项名称" },
                                        "description": { "type": "string", "description": "选项简短说明（可选）" }
                                    },
                                    "required": ["label"]
                                }
                            }
                        },
                        "required": ["question", "options"]
                    }
                }
            },
            "required": ["questions"]
        }),
    }
}

pub fn parse_ask_user_arguments(args: &Value) -> Result<(String, Vec<AskUserQuestion>), String> {
    let raw_questions = args
        .get("questions")
        .and_then(Value::as_array)
        .ok_or_else(|| "ask_user 缺少必填数组参数 questions".to_string())?;
    if raw_questions.is_empty() {
        return Err("ask_user 的 questions 数组不能为空".into());
    }
    if raw_questions.len() > 4 {
        return Err("ask_user 单次最多支持 4 个问题".into());
    }

    let title = args
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(60).collect::<String>())
        .unwrap_or_else(|| "请确认以下关键选项".to_string());

    let mut questions = Vec::with_capacity(raw_questions.len());
    for (idx, q_val) in raw_questions.iter().enumerate() {
        let q_text = q_val
            .get("question")
            .or_else(|| q_val.get("prompt"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("第 {} 个问题缺少非空 question 字段", idx + 1))?;

        let id = q_val
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("q-{}", idx + 1));

        let header = q_val
            .get("header")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(16).collect::<String>());

        let multi_select = q_val
            .get("multiSelect")
            .or_else(|| q_val.get("multi_select"))
            .or_else(|| q_val.get("isMultiSelect"))
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let raw_opts = q_val
            .get("options")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("第 {} 个问题缺少 options 数组", idx + 1))?;
        if raw_opts.len() < 2 || raw_opts.len() > 6 {
            return Err(format!(
                "第 {} 个问题的 options 数量须在 2～6 项之间",
                idx + 1
            ));
        }

        let mut options = Vec::with_capacity(raw_opts.len());
        for (o_idx, o_val) in raw_opts.iter().enumerate() {
            if let Some(s) = o_val.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                options.push(AskUserOption {
                    label: s.chars().take(80).collect(),
                    description: None,
                });
            } else if let Some(obj) = o_val.as_object() {
                let label = obj
                    .get("label")
                    .or_else(|| obj.get("title"))
                    .or_else(|| obj.get("value"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        format!(
                            "第 {} 个问题的第 {} 个选项缺少非空 label",
                            idx + 1,
                            o_idx + 1
                        )
                    })?;
                let description = obj
                    .get("description")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(140).collect::<String>());
                options.push(AskUserOption {
                    label: label.chars().take(80).collect(),
                    description,
                });
            } else {
                return Err(format!(
                    "第 {} 个问题的第 {} 个选项格式无效",
                    idx + 1,
                    o_idx + 1
                ));
            }
        }

        questions.push(AskUserQuestion {
            id,
            header,
            question: q_text.chars().take(240).collect(),
            options,
            multi_select,
        });
    }

    Ok((title, questions))
}

pub fn prepare_builtin_ask_user(call: &ToolCallRequest) -> Result<PreparedAction, String> {
    let (title, questions) = parse_ask_user_arguments(&call.arguments)?;
    Ok(PreparedAction {
        verb: "提问确认".into(),
        target_label: title,
        detail: Some(format!("共 {} 项待确认问题", questions.len())),
        requires_approval: false,
        approval_category: None,
        approval_title: None,
        approval_steps: Vec::new(),
        plan_digest: None,
        diff_preview: None,
    })
}

pub fn format_ask_user_tool_output(
    questions: &[AskUserQuestion],
    answers: &[UserQuestionAnswer],
    skipped: bool,
) -> (String, String) {
    if skipped {
        let payload = json!({
            "ok": true,
            "skipped": true,
            "note": "用户选择跳过结构化提问，请按推荐最佳实践自行决策并继续推进。",
            "answers": []
        });
        return (
            serde_json::to_string_pretty(&payload).unwrap_or_default(),
            "已跳过（交由 SuDex 按推荐方案推进）".into(),
        );
    }

    let mut structured = Vec::with_capacity(questions.len());
    let mut summary_parts = Vec::new();
    for q in questions {
        let matched = answers.iter().find(|a| a.question_id == q.id);
        let selected: Vec<String> = matched
            .map(|a| {
                a.selected_options
                    .iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let custom = matched
            .and_then(|a| a.custom_text.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut brief_pieces = selected.clone();
        if let Some(ref c) = custom {
            brief_pieces.push(format!("补充：{c}"));
        }
        if !brief_pieces.is_empty() && summary_parts.len() < 3 {
            summary_parts.push(brief_pieces.join(" / "));
        }

        structured.push(json!({
            "questionId": q.id,
            "question": q.question,
            "selectedOptions": selected,
            "customText": custom,
        }));
    }

    let detail = if summary_parts.is_empty() {
        format!("已提交 {} 项回答", questions.len())
    } else {
        format!("已确认：{}", summary_parts.join("；"))
    };
    let payload = json!({
        "ok": true,
        "skipped": false,
        "answers": structured,
    });
    (
        serde_json::to_string_pretty(&payload).unwrap_or_default(),
        detail.chars().take(120).collect(),
    )
}

fn select_subagent_effort(
    role: SubagentRole,
    parent_effort: ReasoningEffort,
    provider: &ProviderProfile,
    model_id: &str,
) -> ReasoningEffort {
    let caps = sudex_protocol::resolve_model_capabilities(
        provider.protocol,
        model_id,
        Some(&provider.capabilities),
    );
    if !caps.supports_reasoning || caps.reasoning_efforts.is_empty() {
        return ReasoningEffort::Auto;
    }
    match role {
        SubagentRole::Explore => {
            if matches!(parent_effort, ReasoningEffort::None | ReasoningEffort::Minimal | ReasoningEffort::Low)
                && caps.reasoning_efforts.contains(&parent_effort)
            {
                return parent_effort;
            }
            for candidate in [ReasoningEffort::Medium, ReasoningEffort::Low, ReasoningEffort::Auto] {
                if caps.reasoning_efforts.contains(&candidate) {
                    return candidate;
                }
            }
            ReasoningEffort::Auto
        }
        SubagentRole::Review => {
            let desired = match parent_effort {
                ReasoningEffort::Ultra | ReasoningEffort::Max => ReasoningEffort::High,
                ReasoningEffort::Auto => ReasoningEffort::High,
                other => other,
            };
            if caps.reasoning_efforts.contains(&desired) {
                return desired;
            }
            for candidate in [ReasoningEffort::High, ReasoningEffort::Medium, ReasoningEffort::Auto] {
                if caps.reasoning_efforts.contains(&candidate) {
                    return candidate;
                }
            }
            ReasoningEffort::Auto
        }
    }
}

fn build_subagent_system_instructions(
    role: SubagentRole,
    host_instructions: Option<&str>,
) -> String {
    let role_guide = match role {
        SubagentRole::Explore => {
            "[SuDex 进程内只读探索子智能体 (Explore Subagent)]\n\
             - 你运行在独立的临时上下文窗口中，负责为父智能体快速、精准地检索代码事实、定位符号定义与梳理模块调用链。\n\
             - 优先在同一轮并行批量调用 `workspace_search`、`workspace_list` 与 `file_read`，用最少步数收敛证据。\n\
             - 严禁猜测未读代码；输出最终报告时必须附上真实相对路径与行号（`path/to/file:line`），保持结构紧凑、高信噪比。"
        }
        SubagentRole::Review => {
            "[SuDex 进程内独立代码审查子智能体 (Review Subagent)]\n\
             - 你运行在独立的审查上下文窗口中，负责以挑剔、客观的工程视角审查目标代码或方案的正确性、并发/状态边界、安全隐患与回归风险。\n\
             - 请主动使用只读工具核对相关实现与调用方上下文，按严重度列出具体问题（附精确 `path/to/file:line` 与修复建议）；若无实质缺陷则明确说明已核验通过的范围。"
        }
    };
    match host_instructions.map(str::trim).filter(|s| !s.is_empty()) {
        Some(host) => format!("{role_guide}\n\n{host}"),
        None => role_guide.to_string(),
    }
}

impl SuDexRuntime {
    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn execute_builtin_subagent(
        self: &Arc<Self>,
        provider: &ProviderProfile,
        model_id: &str,
        parent_segment_id: &str,
        parent_effort: ReasoningEffort,
        turn_workspace_root: Option<&str>,
        round_skills: &[SkillEntry],
        catalog: &McpCatalog,
        call: &ToolCallRequest,
        cancel_rx: &mut watch::Receiver<bool>,
        chunk_sink: Option<OutputChunkSink>,
    ) -> Result<ToolExecutionOutput, String> {
        let spec = parse_subagent_arguments(&call.arguments)?;
        let emit_progress = |line: &str| {
            if let Some(ref sink) = chunk_sink {
                sink(line);
            }
        };

        emit_progress(&format!(
            "▸ 启动{}子智能体「{}」\n",
            spec.role.label_zh(),
            spec.title
        ));

        let api_key = self.secrets.get_api_key(&provider.id).ok().flatten();
        let thread_fast_mode = self
            .state
            .lock()
            .ok()
            .and_then(|g| g.store.get_thread_row(&call.thread_id).ok().flatten())
            .map(|r| r.fast_mode)
            .unwrap_or(false);

        // Strictly read-only tool specs (no file_edit, no command_run, no recursive subagent, no ask_user/todo_write)
        let mut sub_tools: Vec<ToolSpec> = self
            .tools
            .tools_for(turn_workspace_root)
            .into_iter()
            .filter(|t| self.tools.is_read_only_tool_name(&t.name))
            .collect();
        if !sub_tools.is_empty() && !sub_tools.iter().any(|t| t.name == "tool_output_read") {
            sub_tools.push(tool_output_read_spec());
        }
        let ro_catalog: Arc<McpCatalog> = Arc::new(
            catalog.iter()
                .filter(|(_, (server, tool))| is_approval_free_readonly(server, tool))
                .map(|(name, entry)| (name.clone(), entry.clone()))
                .collect(),
        );
        let use_mcp_router = ro_catalog.len() > MCP_DIRECT_TOOL_LIMIT;
        append_mcp_tool_specs(&mut sub_tools, &ro_catalog);
        let enabled_skills: Vec<SkillEntry> =
            round_skills.iter().filter(|s| s.enabled).cloned().collect();
        if !enabled_skills.is_empty() && !sub_tools.iter().any(|t| t.name == "skill_read") {
            sub_tools.push(ToolSpec {
                name: "skill_read".into(),
                description: "按需读取当前已启用 Skill 目录内的 SKILL.md 或参考文件。".into(),
                input_schema: json!({
                    "type": "object",
                    "properties": {
                        "skill_id": { "type": "string" },
                        "relative_path": { "type": "string" }
                    },
                    "required": ["skill_id"]
                }),
            });
        }

        let host_sys = self.tools.system_instructions_for(turn_workspace_root);
        let sub_sys = build_subagent_system_instructions(spec.role, host_sys.as_deref());
        let sub_effort = select_subagent_effort(spec.role, parent_effort, provider, model_id);
        let sub_turn_id = format!("{}:sub:{}", call.turn_id, call.tool_call_id);
        let sub_segment_id = format!("{parent_segment_id}:sub:{}", call.tool_call_id);
        let mut seg_turns = HashSet::new();
        seg_turns.insert(sub_turn_id.clone());

        let mut sub_items: Vec<ConversationItem> = vec![ConversationItem::UserMessage {
            id: format!("sub-user-{}", call.tool_call_id),
            turn_id: sub_turn_id.clone(),
            text: format!("【{}任务：{}】\n{}", spec.role.label_zh(), spec.title, spec.prompt),
            context_label: None,
            referenced_files: Vec::new(),
            attachments: Vec::new(),
            text_attachments: Vec::new(),
            created_at: now_millis(),
        }];
        let scoped_rules = crate::thread_memory::ScopedRules::new(turn_workspace_root.unwrap_or(""));
        let mut sub_continuations: Vec<StoredContinuation> = Vec::new();

        let mut retried_output_limit = false;
        let mut steps_used = 0usize;
        let mut tools_called = 0usize;
        let mut total_input_tokens = 0u64;
        let mut total_cache_tokens = 0u64;
        let mut total_output_tokens = 0u64;
        let mut final_report = String::new();

        for round in 0..=MAX_SUBAGENT_ROUNDS {
            if *cancel_rx.borrow() {
                return Err("用户已停止，子智能体已中断".into());
            }
            let is_final_synthesis_only = round == MAX_SUBAGENT_ROUNDS;
            if is_final_synthesis_only {
                sub_items.push(ConversationItem::UserMessage {
                    id: format!("sub-wrap-{}", call.tool_call_id),
                    turn_id: sub_turn_id.clone(),
                    text: "已达子智能体最大检索步数，请立即基于以上已获取的真实证据输出精炼完整的最终结论报告（不再调用工具）。".into(),
                    context_label: None,
                    referenced_files: Vec::new(),
                    attachments: Vec::new(),
                    text_attachments: Vec::new(),
                    created_at: now_millis(),
                });
            }

            let active_tools: &[ToolSpec] = if is_final_synthesis_only {
                &[]
            } else {
                &sub_tools
            };

            let mut compiled = compile_provider_request_full(
                provider,
                model_id,
                &sub_segment_id,
                &[],
                &sub_items,
                &sub_continuations,
                active_tools,
                Some(&seg_turns),
                Some(&sub_sys),
                None,
                sub_effort,
                None,
                None,
            );
            crate::context::apply_fast_mode_to_request(
                provider,
                model_id,
                &mut compiled.body,
                thread_fast_mode,
            );

            let stream_res = stream_provider_response_with_reasoning_and_fallback(
                self.http_for(provider),
                self.http_fallback_for(provider),
                provider,
                api_key.as_deref().map(String::as_str),
                &compiled.body,
                cancel_rx,
                |_| {},
                |_| {},
            )
            .await?;

            steps_used += 1;
            if let Some(ref u) = stream_res.usage {
                total_input_tokens += u64::from(u.stats.total_prompt_tokens());
                total_cache_tokens += u64::from(u.stats.cache_read_tokens);
                total_output_tokens += u64::from(u.stats.output_tokens);
            }

            match stream_res.termination {
                StreamTermination::Cancelled => {
                    return Err("用户已停止，子智能体已中断".into());
                }
                StreamTermination::OutputLimit if !retried_output_limit && !is_final_synthesis_only => {
                    retried_output_limit = true;
                    sub_items.push(ConversationItem::SystemNotice {
                        id: format!("sub-retry-{}", call.tool_call_id),
                        turn_id: Some(sub_turn_id.clone()),
                        tone: sudex_protocol::NoticeTone::Info,
                        text: format!("{}上一步达到输出长度上限，请精简输出后重试。", crate::context::LENGTH_REMINDER),
                        created_at: now_millis(),
                    });
                    continue;
                }
                StreamTermination::OutputLimit => return Err("子任务输出达到长度上限".into()),
                StreamTermination::Interrupted(reason) => {
                    return Err(format!("子智能体流式请求中断：{reason}"));
                }
                StreamTermination::Completed => {}
            }

            let step_asst_id = format!("sub-asst-{}-{round}", call.tool_call_id);
            sub_items.push(ConversationItem::AssistantMessage {
                id: step_asst_id.clone(),
                turn_id: sub_turn_id.clone(),
                text: stream_res.full_text.clone(),
                reasoning_text: (!stream_res.reasoning_text.is_empty())
                    .then_some(stream_res.reasoning_text),
                provider_id: provider.id.clone(),
                model_id: model_id.to_string(),
                streaming: false,
                interrupted: false,
                usage: stream_res.usage.map(|u| u.stats),
                created_at: now_millis(),
            });

            if !stream_res.continuation.is_empty() {
                sub_continuations.push(StoredContinuation {
                    id: format!("sub-cont-{}-{round}", call.tool_call_id),
                    thread_id: call.thread_id.clone(),
                    turn_id: sub_turn_id.clone(),
                    assistant_item_id: Some(step_asst_id.clone()),
                    segment_id: sub_segment_id.clone(),
                    provider_id: provider.id.clone(),
                    endpoint: provider.endpoint.clone(),
                    protocol: provider.protocol,
                    model_id: model_id.to_string(),
                    adapter_version: ADAPTER_VERSION.to_string(),
                    history_prefix_hash: compute_portable_history_hash(&[]),
                    data: stream_res.continuation,
                    created_at: now_millis(),
                });
            }

            if stream_res.tool_calls.is_empty() || is_final_synthesis_only {
                final_report = stream_res.full_text.trim().to_string();
                break;
            }

            // Execute read-only tool calls concurrently (bounded by MAX_PARALLEL_READONLY_TOOLS)
            let sem = Arc::new(tokio::sync::Semaphore::new(MAX_PARALLEL_READONLY_TOOLS));
            let skills_arc = Arc::new(enabled_skills.clone());
            let mut join_set = tokio::task::JoinSet::new();

            for (idx, tc) in stream_res.tool_calls.into_iter().enumerate() {
                tools_called += 1;
                let args_json = serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".into());
                let mut sub_req = ToolCallRequest {
                    thread_id: call.thread_id.clone(),
                    turn_id: sub_turn_id.clone(),
                    tool_call_id: tc.call_id.clone(),
                    name: tc.name.clone(),
                    arguments: tc.arguments.clone(),
                    workspace_root: turn_workspace_root.map(str::to_string),
                };

                emit_progress(&format!(
                    "▸ [第 {} 步] 调用 `{}` {}\n",
                    round + 1,
                    tc.name,
                    summarize_subagent_tool_arg(&tc.name, &tc.arguments)
                ));

                let rt_task = Arc::clone(self);
                let sem_task = Arc::clone(&sem);
                let skills_task = Arc::clone(&skills_arc);
                let catalog = Arc::clone(&ro_catalog);
                let mut task_cancel = cancel_rx.clone();

                join_set.spawn(async move {
                    let permit_guard = tokio::select! {
                        _ = wait_turn_cancelled(&mut task_cancel) => None,
                        p = sem_task.acquire_owned() => p.ok(),
                    };
                    if permit_guard.is_none() || *task_cancel.borrow() {
                        return (
                            idx,
                            tc,
                            args_json,
                            Err("用户已停止，子智能体工具已取消".to_string()),
                        );
                    }

                    let res = if use_mcp_router && sub_req.name == "mcp_tool_search" {
                        search_mcp_tools(&catalog, &sub_req.arguments)
                    } else if sub_req.name == "mcp_tool_call" || sub_req.name.starts_with("mcp__") {
                        let resolved = match (use_mcp_router, sub_req.name.as_str()) {
                            (true, "mcp_tool_call") => crate::resolve_wrapped_mcp(&catalog, &mut sub_req),
                            (false, name) if catalog.contains_key(name) => Ok(()),
                            _ => Err(format!("未启用的只读 MCP 工具：{}", sub_req.name)),
                        };
                        match resolved {
                            Ok(()) => {
                                let (server, tool) = &catalog[&sub_req.name];
                                rt_task.execute_external_mcp_call(server, tool, &sub_req.arguments, &mut task_cancel).await
                            }
                            Err(err) => Err(err),
                        }
                    } else if sub_req.name == "skill_read" {
                        execute_builtin_skill_read(&skills_task, &sub_req)
                    } else if sub_req.name == "tool_output_read" {
                        match prepare_builtin_tool_output_read(rt_task.spills.as_ref(), &sub_req) {
                            Ok(_) => execute_builtin_tool_output_read(rt_task.spills.as_ref(), &sub_req),
                            Err(e) => Err(e),
                        }
                    } else if !rt_task.tools.is_read_only_tool_name(&sub_req.name) {
                        Err(format!(
                            "安全拒绝：只读子智能体禁止调用非只读工具 `{}`",
                            sub_req.name
                        ))
                    } else {
                        match rt_task.tools.prepare(&sub_req).await {
                            Ok(prep) if !prep.requires_approval => {
                                let exec_permit =
                                    ExecutionPermit::mint(&sub_req.turn_id, &sub_req.tool_call_id);
                                rt_task
                                    .tools
                                    .execute_streaming(&sub_req, exec_permit, &mut task_cancel, None)
                                    .await
                            }
                            Ok(_) => Err(format!(
                                "安全拒绝：工具 `{}` 需要人工审批，子智能体仅允许免审批只读操作",
                                sub_req.name
                            )),
                            Err(e) => Err(e),
                        }
                    };
                    drop(permit_guard);
                    (idx, tc, args_json, res)
                });
            }

            let mut ordered_results = Vec::new();
            while let Some(joined) = join_set.join_next().await {
                if let Ok(tuple) = joined {
                    ordered_results.push(tuple);
                }
            }
            ordered_results.sort_by_key(|(idx, _, _, _)| *idx);

            for (idx, tc, args_json, res) in ordered_results {
                let (state, out_text, artifact_ref) = match res {
                    Ok(out) => {
                        let (spilled, spill_id) = self.spills.persist_if_oversized(
                            &sub_turn_id,
                            &tc.call_id,
                            &out.output_text,
                        );
                        let mut text = truncate_tool_output_utf8(&spilled, MAX_ACTION_OUTPUT_TEXT_BYTES);
                        if out.state == OperationState::Succeeded {
                            scoped_rules.append(&tc.name, &tc.arguments, &[], &mut text);
                        }
                        (
                            ActionState::Succeeded,
                            text,
                            out.artifact_ref.or(spill_id),
                        )
                    }
                    Err(err) => (
                        ActionState::Failed,
                        format!("工具执行失败：{err}"),
                        None,
                    ),
                };
                sub_items.push(ConversationItem::Action {
                    id: format!("sub-act-{}-{round}-{idx}", call.tool_call_id),
                    turn_id: sub_turn_id.clone(),
                    assistant_item_id: Some(step_asst_id.clone()),
                    tool_call_id: tc.call_id,
                    tool_name: Some(tc.name.clone()),
                    arguments_json: Some(args_json),
                    verb: "只读调用".into(),
                    target_label: tc.name,
                    detail: None,
                    output_text: Some(out_text),
                    diff_preview: None,
                    exit_code: Some(0),
                    state,
                    operation_id: None,
                    artifact_ref,
                    undo_token: None,
                    undone: false,
                    created_at: now_millis(),
                });
            }
            if round + 1 == MAX_SUBAGENT_ROUNDS {
                if let Some(ConversationItem::Action { output_text: Some(output), .. }) = sub_items.last_mut() {
                    // The tool-free synthesis request renders this result as a bounded text preview.
                    const HINT: &str = "\n[步数预算提示：检索步数已用尽，请基于已有证据给出最终结论。]";
                    let preview = crate::context::PORTABLE_ACTION_PREVIEW_CHARS - HINT.chars().count();
                    if let Some((end, _)) = output.char_indices().nth(preview) {
                        output.truncate(end);
                    }
                    output.push_str(HINT);
                }
            }
        }

        if final_report.is_empty() {
            final_report = "（子智能体未返回正文结论，请结合工具摘要进一步核查。）".into();
        }

        let cache_note = if total_cache_tokens > 0 {
            format!(" · 缓存命中 {total_cache_tokens} tok")
        } else {
            String::new()
        };
        let header = format!(
            "### 子智能体报告（{} · {}）\n> 独立上下文执行 {steps_used} 步 · {tools_called} 次只读调用 · 输入 {total_input_tokens} / 输出 {total_output_tokens} tok{cache_note}\n\n",
            spec.role.label_zh(),
            spec.title
        );
        let full_output = format!("{header}{final_report}");
        emit_progress(&format!(
            "✓ 子智能体完成（{steps_used} 步 / {tools_called} 次只读调用）\n\n{final_report}\n"
        ));

        Ok(ToolExecutionOutput {
            operation_id: None,
            state: OperationState::Succeeded,
            output_text: full_output,
            detail: Some(format!(
                "已完成 · {steps_used} 步 / {tools_called} 次只读调用"
            )),
            diff_preview: None,
            exit_code: Some(0),
            artifact_ref: Some(format!("subagent:{}", spec.role.as_str())),
        })
    }
}

fn summarize_subagent_tool_arg(tool_name: &str, args: &Value) -> String {
    match tool_name {
        "workspace_search" => args
            .get("query")
            .and_then(Value::as_str)
            .map(|q| format!("(`{}`)", q.chars().take(36).collect::<String>()))
            .unwrap_or_default(),
        "file_read" | "workspace_list" => args
            .get("path")
            .and_then(Value::as_str)
            .map(|p| format!("(`{}`)", p.chars().take(48).collect::<String>()))
            .unwrap_or_default(),
        _ => String::new(),
    }
}
