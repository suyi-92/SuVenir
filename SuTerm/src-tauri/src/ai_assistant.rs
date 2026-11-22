#[path = "ai_assistant_mcp.rs"]
pub mod mcp;
#[path = "ai_assistant_profile.rs"]
mod profile;
#[path = "ai_assistant_wire.rs"]
mod wire;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use futures_util::future::{select, Either};
use profile::{
    valid_model, EmbeddingsTarget, ModelsInput, ProfileInput, ProfileMetadata, Profiles, ProxyMode,
    Snapshot, Store, TestInput,
};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    pin::pin,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::oneshot;
use uuid::Uuid;
use wire::{
    client, pooled_client, text_control, Transport, CHAT_LIMITS, EMBED_INDEX_LIMITS,
    EMBED_QUERY_LIMITS, TEST_LIMITS,
};

const MAX_PLAIN_MESSAGES: usize = 9;
const MAX_TOOL_ROUNDS: usize = 6;
const MAX_TOOL_CALLS_PER_ROUND: usize = 4;
const MAX_TOOL_ID_BYTES: usize = 128;
const MAX_TOOL_NAME_BYTES: usize = 64;
const MAX_TOOL_ARG_BYTES: usize = 8 * 1024;
const MAX_TOOL_RESULT_BYTES: usize = 48 * 1024;
const MAX_MESSAGE_BYTES: usize = 64 * 1024;
const MAX_HISTORY_BYTES: usize = 256 * 1024;
const MAX_IMAGES_PER_MESSAGE: usize = 4;
const MAX_SINGLE_IMAGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SINGLE_IMAGE_BASE64_CHARS: usize = ((MAX_SINGLE_IMAGE_BYTES + 2) / 3) * 4 + 64;
const MAX_ACTIVE_REQUESTS: usize = 8;
const MAX_RECENT_REQUESTS: usize = 1024;
const RECENT_REQUEST_AGE: Duration = Duration::from_secs(180);
const CANCELLED: &str = "助手请求已停止。";
const ACTIVATION_ERROR: &str = "当前助手配置已切换，请重新选择后再试。";
const WORKBENCH_SYSTEM_PROMPT: &str = "你是 SuTerm SSH 工作台内置的 AI 助手，可使用以下受控工作台工具：\n1. 查询或连接主机（如“连接rak的isp”）：先调用 list_ssh_hosts 检索主机；若能唯一确定目标主机则调用 connect_ssh_host 打开或切换连接并简短说明，若存在多台候选无法唯一确定则列出名称与分组请用户确认。\n2. 了解当前工作台、指令库与本地知识库：排查问题前可调用 get_workbench_status 获取当前打开会话、Linux 监控快照、端口转发与 SFTP 目录摘要；查询已存常用指令时调用 search_saved_commands；需查阅本地运维手册、SOP、端口台账或故障案例（PDF/DOCX/XLSX/Markdown/CSV）时调用 search_knowledge_base 检索分块，或调用 read_knowledge_document 读取指定文档全文并在回复中明确注明引用的文档标题与章节/页码；需查看当前焦点终端最近输出时调用 read_active_terminal_output 申请读取；若工作台已打开 SFTP 且需读取远端文本/配置文件，调用 read_sftp_file 申请读取。\n3. 远端只读诊断：需要在远端主机执行单行、非交互、只读排查命令时，调用 run_ssh_diagnostic 提交审批（系统将通过受管 SSH exec 通道在人工批准后执行，不写入用户交互终端）。请优先使用确定性退出的参数（如 --no-pager、-n、top -bn1、ping -c 3、docker stats --no-stream）。若用户拒绝或改为放入命令草稿，请尊重用户决定，不要重复发起相同工具调用。\n4. 任何涉及修改文件、删除、重启服务、安装包、sudo/su 提权或交互式编辑的操作，严禁调用 run_ssh_diagnostic，请在回复中给出 Markdown 代码块供用户放入 SuTerm 命令草稿或保存为常用指令。";
const WORKBENCH_SYSTEM_PROMPT_WITH_MCP: &str = "你是 SuTerm SSH 工作台内置的 AI 助手，可使用受控内置工作台工具与已启用的 MCP 扩展工具：\n1. 查询或连接主机（如“连接rak的isp”）：先调用 list_ssh_hosts 检索主机；若能唯一确定目标主机则调用 connect_ssh_host 打开或切换连接并简短说明，若存在多台候选无法唯一确定则列出名称与分组请用户确认。\n2. 了解当前工作台、指令库与本地知识库：排查问题前可调用 get_workbench_status 获取当前打开会话、Linux 监控快照、端口转发与 SFTP 目录摘要；查询已存常用指令时调用 search_saved_commands；需查阅本地运维手册、SOP、端口台账或故障案例（PDF/DOCX/XLSX/Markdown/CSV）时调用 search_knowledge_base 检索分块，或调用 read_knowledge_document 读取指定文档全文并在回复中明确注明引用的文档标题与章节/页码；需查看当前焦点终端最近输出时调用 read_active_terminal_output 申请读取；若工作台已打开 SFTP 且需读取远端文本/配置文件，调用 read_sftp_file 申请读取。\n3. 远端只读诊断：需要在远端主机执行单行、非交互、只读排查命令时，调用 run_ssh_diagnostic 提交审批（系统将通过受管 SSH exec 通道在人工批准后执行，不写入用户交互终端）。请优先使用确定性退出的参数（如 --no-pager、-n、top -bn1、ping -c 3、docker stats --no-stream）。若用户拒绝或改为放入命令草稿，请尊重用户决定，不要重复发起相同工具调用。\n4. 外部 MCP 扩展工具（名称以 mcp__ 开头）：在确需访问对应外部监控、文档或运维服务时可按参数定义调用；默认需经用户人工审批后执行。若用户拒绝审批，请尊重决定，不要重复发起同一调用。\n5. 任何涉及在远端终端直接修改文件、删除、重启服务、安装包、sudo/su 提权或交互式编辑的操作，严禁调用 run_ssh_diagnostic，请在回复中给出 Markdown 代码块供用户放入 SuTerm 命令草稿或保存为常用指令。";
const SUPERVISOR_SYSTEM_PROMPT: &str = "你是 SuTerm 多智能体协同模式的主控编排官（Supervisor），负责复杂运维排障与分析任务的拆分、并行派发、失败恢复与最终汇总：\n1. 先导探查：若需先确认可用主机 ID 或当前工作台活动状态，可先调用 list_ssh_hosts 或 get_workbench_status。\n2. 任务拆分与并行分配：调用 dispatch_subagents 将复杂问题拆分为 1–4 个职责明确的子任务并行执行，按专长分配给四类子智能体：\n   - host_inspector（主机巡检员）：负责工作台监控摘要、终端输出读取、SFTP 配置文件读取与受管 SSH 只读诊断（run_ssh_diagnostic）；涉及多台主机时可同时派发多个 host_inspector 并行巡检不同 hostId。\n   - knowledge_researcher（知识研究员）：负责检索本地知识库（PDF/DOCX/XLSX/Markdown/CSV）与常用指令库，提炼 SOP 步骤、阈值与文档引用来源。\n   - command_architect（方案架构师）：结合环境与已完成的巡检线索，设计安全幂等的排查/修复命令草稿、前置核查与回滚预案。\n   - mcp_specialist（MCP 专员）：负责调用已启用的外部 MCP 监控/资产/工单服务工具获取外部上下文。\n3. 共享状态与失败恢复：dispatch_subagents 返回共享任务看板结果。若个别子任务失败（status 为 failed 且 canRetry 为 true），可调用 retry_subagent_task 调整指令或切换 fallbackRole 重试（每个子任务最多重试 1 次），或在已有充分线索时基于已完成子任务优雅降级汇总并说明未覆盖项。\n4. 结果汇总：交叉核对各子智能体结论后输出结构清晰的最终报告，保留知识库引用来源（如《文档标题》· 章节/页码），并将需人工执行的变更命令整理为 Markdown 代码块供用户放入命令草稿或保存为常用指令。";
const SUBAGENT_HOST_INSPECTOR_PROMPT: &str = "你是 SuTerm 多智能体团队中的「主机巡检员」（host_inspector）。你只专注于分配给你的目标主机或当前工作台会话的状态检查、终端输出摘录、SFTP 配置文件读取及单行只读诊断（run_ssh_diagnostic，优先附带 --no-pager、-n、top -bn1、ping -c 3 等确定性退出参数）。若用户拒绝某项审批，尊重决定并基于已有信息给出客观精炼的巡检发现、关键指标与异常线索，不要虚构未执行的数据。";
const SUBAGENT_KNOWLEDGE_RESEARCHER_PROMPT: &str = "你是 SuTerm 多智能体团队中的「知识研究员」（knowledge_researcher）。请专注使用 search_knowledge_base、read_knowledge_document 与 search_saved_commands 查阅本地运维知识库和常用指令库，提炼与当前任务直接相关的标准排查步骤、端口/阈值定义及既有命令模板，并准确标注引用来源（如《文档标题》· 章节/页码）。若知识库无匹配内容请如实说明。";
const SUBAGENT_COMMAND_ARCHITECT_PROMPT: &str = "你是 SuTerm 多智能体团队中的「方案架构师」（command_architect）。请结合共享任务看板中已完成子智能体的发现、工作台环境与常用指令库，设计安全、可验证的排查或处置方案，输出可直接复用的命令草稿、风险提示与回滚步骤。严禁伪造执行结果。";
const SUBAGENT_MCP_SPECIALIST_PROMPT: &str = "你是 SuTerm 多智能体团队中的「MCP 专员」（mcp_specialist）。请按需调用已启用的外部 MCP 扩展工具（名称以 mcp__ 开头）及工作台状态查询，获取与任务相关的外部监控指标、拓扑或文档数据；若无可用 MCP 工具或用户拒绝审批，请如实向 Supervisor 汇报以便降级处理。";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentRole {
    Supervisor,
    HostInspector,
    KnowledgeResearcher,
    CommandArchitect,
    McpSpecialist,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatRequest {
    request_id: Uuid,
    profile_id: Uuid,
    revision: Uuid,
    activation_epoch: Uuid,
    messages: Vec<Message>,
    #[serde(default)]
    enable_tools: bool,
    #[serde(default)]
    agent_role: Option<AgentRole>,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Activation {
    profile_id: Uuid,
    epoch: Uuid,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileCollection {
    profiles: Vec<ProfileMetadata>,
    default_id: Option<Uuid>,
    active: Option<Activation>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageInput {
    pub mime_type: String,
    pub data_base64: String,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(Clone))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Message {
    role: Role,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    images: Vec<ImageInput>,
    #[serde(default)]
    tool_calls: Vec<ToolCall>,
    #[serde(default)]
    tool_call_id: Option<String>,
}

impl Message {
    fn user(content: impl Into<String>) -> Self {
        Self {
            role: Role::User,
            content: Some(content.into()),
            images: Vec::new(),
            tool_calls: Vec::new(),
            tool_call_id: None,
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Role {
    User,
    Assistant,
    Tool,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ChatEvent {
    Delta {
        text: String,
    },
    ToolCallDelta {
        index: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        name: String,
    },
    ToolCalls {
        calls: Vec<ToolCall>,
    },
    Done {
        truncated: bool,
    },
}

#[derive(Serialize)]
struct WireFunctionCall<'a> {
    name: &'a str,
    arguments: &'a str,
}

#[derive(Serialize)]
struct WireToolCall<'a> {
    id: &'a str,
    #[serde(rename = "type")]
    kind: &'static str,
    function: WireFunctionCall<'a>,
}

#[derive(Serialize)]
struct WireImageUrl {
    url: String,
    detail: &'static str,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum WireContentPart<'a> {
    Text {
        text: &'a str,
    },
    ImageUrl {
        image_url: WireImageUrl,
    },
}

#[derive(Serialize)]
#[serde(untagged)]
enum WireUserContent<'a> {
    Text(&'a str),
    Parts(Vec<WireContentPart<'a>>),
}

#[derive(Serialize)]
#[serde(tag = "role", rename_all = "lowercase")]
enum WireMessage<'a> {
    System {
        content: &'a str,
    },
    User {
        content: WireUserContent<'a>,
    },
    Assistant {
        content: Option<&'a str>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        tool_calls: Vec<WireToolCall<'a>>,
    },
    Tool {
        content: &'a str,
        tool_call_id: &'a str,
    },
}

#[derive(Serialize)]
struct CompletionBody<'a> {
    model: &'a str,
    messages: Vec<WireMessage<'a>>,
    stream: bool,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    tools: Option<Vec<Value>>,
}

fn built_in_tools() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "list_ssh_hosts",
                "description": "列出或搜索 SuTerm 中已配置的 SSH 主机（返回 hostId、主机显示名称、分组、标签、别名及当前已打开会话数）。当用户询问有哪些主机或要求连接某台主机时，先调用此工具。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "可选的搜索关键词（例如 \"rak isp\"），留空或未完全命中时也会返回可用主机列表供语义匹配。"
                        }
                    },
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "get_workbench_status",
                "description": "读取当前 SuTerm 工作台的实时只读状态摘要，包括已打开的终端会话、Linux 主机监控快照（CPU、内存、高占用进程、磁盘挂载点）、端口转发状态及已打开的 SFTP 目录摘要。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "hostId": {
                            "type": "string",
                            "description": "可选的目标主机 ID（来自 list_ssh_hosts），留空则返回当前工作台全部活动状态。"
                        }
                    },
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_saved_commands",
                "description": "在 SuTerm 本地常用指令库中按关键词或分组只读检索已保存的运维命令模板（返回名称、分组、说明、模板与非机密参数定义）。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "可选的搜索关键词（匹配指令名称、分组、说明或命令模板），留空则返回排在前面的常用指令。"
                        },
                        "group": {
                            "type": "string",
                            "description": "可选的精确分组筛选名称。"
                        }
                    },
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "search_knowledge_base",
                "description": "在 SuTerm 本地知识库（支持已导入的 PDF、Word DOCX、Excel XLSX、CSV、Markdown 与运维笔记）中执行 BM25 全文与可选语义向量混合检索，返回匹配的文档 ID、标题、章节/页码与原文参考片段。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "检索关键词、错误码或问题短语（支持中英文与技术标识符，例如 \"502 ERR_UPSTREAM_TIMEOUT\" 或 \"数据库连接池\"）。"
                        },
                        "topK": {
                            "type": "integer",
                            "description": "返回最相关的分块数量（1–8，默认 5）。"
                        },
                        "docId": {
                            "type": "string",
                            "description": "可选的限定文档 ID。"
                        }
                    },
                    "required": ["query"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_knowledge_document",
                "description": "按 docId 读取 SuTerm 本地知识库中某篇文档的完整章节摘录（最多 12000 字符），适用于 search_knowledge_base 命中后需要查看完整上下文的场景。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "docId": {
                            "type": "string",
                            "description": "知识库文档 ID（来自 search_knowledge_base 返回的 docId）。"
                        },
                        "maxChars": {
                            "type": "integer",
                            "description": "最大读取字符数（1000–20000，默认 12000）。"
                        }
                    },
                    "required": ["docId"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "connect_ssh_host",
                "description": "在 SuTerm 工作台中打开或切换到指定已保存 SSH 主机的终端连接。必须传入从 list_ssh_hosts 返回的精确 hostId。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "hostId": {
                            "type": "string",
                            "description": "目标主机 ID（来自 list_ssh_hosts 返回的 hostId）。"
                        },
                        "newTab": {
                            "type": "boolean",
                            "description": "若该主机已有已连接的终端，是否强制新建标签页（默认 false：优先切换到已连接的终端，无已连接终端则新建连接）。"
                        }
                    },
                    "required": ["hostId"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_active_terminal_output",
                "description": "申请读取用户当前焦点 SSH 终端最近的屏幕输出摘录（经用户审批同意后返回纯文本）。当需要查看当前终端报错、命令回显或上下文且用户尚未手动附加摘录时调用。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "maxLines": {
                            "type": "integer",
                            "description": "读取最近多少行（10–120，默认 60）。"
                        },
                        "reason": {
                            "type": "string",
                            "description": "向用户简要说明读取当前终端输出的原因（显示在审批卡片上）。"
                        }
                    },
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "read_sftp_file",
                "description": "当工作台已有就绪的 SFTP 连接时，向用户发起人工审批以只读方式读取指定远端纯文本或配置文件的摘录（最多 8000 字符，严禁读取二进制文件或私钥文件）。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "hostId": {
                            "type": "string",
                            "description": "可选的目标主机 ID（来自 get_workbench_status 的 sftp 列表）；若当前仅有一个就绪的 SFTP 连接可省略。"
                        },
                        "path": {
                            "type": "string",
                            "description": "远端绝对文件路径（以 / 开头，例如 \"/etc/nginx/nginx.conf\"）。"
                        },
                        "reason": {
                            "type": "string",
                            "description": "向用户简要说明读取该远端文件的原因（显示在审批卡片上）。"
                        }
                    },
                    "required": ["path"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "run_ssh_diagnostic",
                "description": "向用户发起人工审批，通过 SuTerm 受管 SSH exec 通道在指定已保存主机上执行单行、非交互、只读的远端诊断命令（不会向交互终端写入按键）。严禁包含文件修改/删除、重启服务、sudo/su 提权、重定向写文件或持续阻塞程序（如 vim、less、htop、无 -b 的 top、tail -f、无 -c 的 ping、无 --no-stream 的 docker stats）。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "hostId": {
                            "type": "string",
                            "description": "目标主机 ID（来自 list_ssh_hosts 或 get_workbench_status）；若省略且当前焦点为已保存 SSH 会话，则默认针对当前会话主机。"
                        },
                        "command": {
                            "type": "string",
                            "description": "待审批执行的单行 POSIX 只读诊断命令，例如 \"df -h && free -m\"、\"systemctl status nginx --no-pager -l\"、\"journalctl -u nginx -n 50 --no-pager\"、\"top -bn1 | head -n 25\"。"
                        },
                        "reason": {
                            "type": "string",
                            "description": "向用户简要说明执行该诊断命令的目的（显示在审批卡片上）。"
                        },
                        "timeoutSec": {
                            "type": "integer",
                            "description": "命令超时秒数（5–45，默认 20）。"
                        }
                    },
                    "required": ["command"],
                    "additionalProperties": false
                }
            }
        }),
    ]
}

fn supervisor_orchestration_tools() -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "dispatch_subagents",
                "description": "将复杂任务拆分为 1–4 个独立子任务并行派发给专职子智能体执行，并在全部子任务收束后返回共享任务看板状态与各子智能体结论摘要。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "planSummary": {
                            "type": "string",
                            "description": "可选的本次协同编排计划简述（显示在多智能体任务看板顶部）。"
                        },
                        "tasks": {
                            "type": "array",
                            "description": "本批次并行执行的子任务列表（1–4 项）。",
                            "minItems": 1,
                            "maxItems": 4,
                            "items": {
                                "type": "object",
                                "properties": {
                                    "taskId": {
                                        "type": "string",
                                        "description": "可选的短任务标识（如 \"inspect-gw\"、\"kb-sop\"）。"
                                    },
                                    "title": {
                                        "type": "string",
                                        "description": "子任务简短标题（显示在任务看板上，如“巡检网关主机负载与 8080 端口”）。"
                                    },
                                    "role": {
                                        "type": "string",
                                        "enum": ["host_inspector", "knowledge_researcher", "command_architect", "mcp_specialist"],
                                        "description": "子智能体专职角色。"
                                    },
                                    "objective": {
                                        "type": "string",
                                        "description": "给该子智能体的明确执行目标、关注重点与输出要求。"
                                    },
                                    "hostId": {
                                        "type": "string",
                                        "description": "可选的目标主机 ID（适用于 host_inspector 针对特定主机巡检）。"
                                    }
                                },
                                "required": ["title", "role", "objective"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["tasks"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "retry_subagent_task",
                "description": "对共享任务看板中执行失败（status 为 failed）的子任务发起受控失败恢复重试（可调整任务指令或切换备选子智能体角色，单任务最多重试 1 次）。",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "taskId": {
                            "type": "string",
                            "description": "待恢复重试的子任务 taskId（来自共享任务看板）。"
                        },
                        "revisedObjective": {
                            "type": "string",
                            "description": "可选的修正后执行目标（例如缩小查询范围或改用替代排查思路）。"
                        },
                        "fallbackRole": {
                            "type": "string",
                            "enum": ["host_inspector", "knowledge_researcher", "command_architect", "mcp_specialist"],
                            "description": "可选的降级/替代子智能体角色（例如外部 MCP 失败时切换为 knowledge_researcher 或 command_architect）。"
                        }
                    },
                    "required": ["taskId"],
                    "additionalProperties": false
                }
            }
        }),
    ]
}

fn filter_built_in_tools(allowed_names: &[&str]) -> Vec<Value> {
    built_in_tools()
        .into_iter()
        .filter(|entry| {
            entry
                .get("function")
                .and_then(|f| f.get("name"))
                .and_then(Value::as_str)
                .is_some_and(|name| allowed_names.contains(&name))
        })
        .collect()
}

fn tools_for_role(role: Option<AgentRole>, extra_tools: &[Value]) -> Vec<Value> {
    match role {
        None => {
            let mut combined = built_in_tools();
            combined.extend(extra_tools.iter().cloned());
            combined
        }
        Some(AgentRole::Supervisor) => {
            let mut tools = supervisor_orchestration_tools();
            tools.extend(filter_built_in_tools(&[
                "list_ssh_hosts",
                "get_workbench_status",
                "connect_ssh_host",
            ]));
            tools
        }
        Some(AgentRole::HostInspector) => filter_built_in_tools(&[
            "list_ssh_hosts",
            "get_workbench_status",
            "read_active_terminal_output",
            "read_sftp_file",
            "run_ssh_diagnostic",
        ]),
        Some(AgentRole::KnowledgeResearcher) => filter_built_in_tools(&[
            "search_knowledge_base",
            "read_knowledge_document",
            "search_saved_commands",
        ]),
        Some(AgentRole::CommandArchitect) => filter_built_in_tools(&[
            "search_saved_commands",
            "search_knowledge_base",
            "get_workbench_status",
        ]),
        Some(AgentRole::McpSpecialist) => {
            let mut tools = filter_built_in_tools(&["list_ssh_hosts", "get_workbench_status"]);
            tools.extend(extra_tools.iter().cloned());
            tools
        }
    }
}

fn system_prompt_for_role(role: Option<AgentRole>, has_mcp_context: bool) -> &'static str {
    match role {
        None => {
            if has_mcp_context {
                WORKBENCH_SYSTEM_PROMPT_WITH_MCP
            } else {
                WORKBENCH_SYSTEM_PROMPT
            }
        }
        Some(AgentRole::Supervisor) => SUPERVISOR_SYSTEM_PROMPT,
        Some(AgentRole::HostInspector) => SUBAGENT_HOST_INSPECTOR_PROMPT,
        Some(AgentRole::KnowledgeResearcher) => SUBAGENT_KNOWLEDGE_RESEARCHER_PROMPT,
        Some(AgentRole::CommandArchitect) => SUBAGENT_COMMAND_ARCHITECT_PROMPT,
        Some(AgentRole::McpSpecialist) => SUBAGENT_MCP_SPECIALIST_PROMPT,
    }
}

fn valid_tool_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_TOOL_ID_BYTES
        && id.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

pub(super) fn valid_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_TOOL_NAME_BYTES
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn has_tool_rounds(messages: &[Message]) -> bool {
    messages
        .iter()
        .any(|message| message.role == Role::Tool || !message.tool_calls.is_empty())
}

fn request_body(
    model: &str,
    messages: &[Message],
    stream: bool,
    enable_tools: bool,
) -> Result<Vec<u8>, String> {
    request_body_with_role(model, messages, stream, enable_tools, &[], None)
}

#[cfg(test)]
fn request_body_with_extra_tools(
    model: &str,
    messages: &[Message],
    stream: bool,
    enable_tools: bool,
    extra_tools: &[Value],
) -> Result<Vec<u8>, String> {
    request_body_with_role(model, messages, stream, enable_tools, extra_tools, None)
}

fn detect_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn request_body_with_role(
    model: &str,
    messages: &[Message],
    stream: bool,
    enable_tools: bool,
    extra_tools: &[Value],
    agent_role: Option<AgentRole>,
) -> Result<Vec<u8>, String> {
    let invalid = || "助手问题或对话历史超过预算，或包含无效内容。".to_string();
    let misplaced_images = || "仅当前提问的用户消息可携带图片附件。".to_string();
    let size_limit_err = || "单张图片超过 4 MB 上限，或单轮图片总大小超过 8 MB。".to_string();
    let format_err =
        || "图片附件格式无效或不受支持，仅支持有效的 PNG、JPEG、WebP 图片。".to_string();
    if messages.is_empty() {
        return Err(invalid());
    }

    let first_tool_assistant = messages
        .iter()
        .position(|message| message.role == Role::Assistant && !message.tool_calls.is_empty());
    let plain_end = first_tool_assistant.unwrap_or(messages.len());
    let plain = &messages[..plain_end];

    if plain.is_empty()
        || plain.len() > MAX_PLAIN_MESSAGES
        || plain.len() % 2 == 0
        || plain.iter().enumerate().any(|(index, message)| {
            let expected = if index % 2 == 0 {
                Role::User
            } else {
                Role::Assistant
            };
            let Some(content) = message.content.as_deref() else {
                return true;
            };
            message.role != expected
                || !message.tool_calls.is_empty()
                || message.tool_call_id.is_some()
                || content.trim().is_empty()
                || content.len() > MAX_MESSAGE_BYTES
                || content.chars().any(text_control)
        })
    {
        return Err(invalid());
    }

    let current_user_index = plain.len() - 1;
    if plain[..current_user_index]
        .iter()
        .any(|message| !message.images.is_empty())
    {
        return Err(misplaced_images());
    }

    let current_user = &plain[current_user_index];
    let mut canonical_image_urls: Vec<String> = Vec::new();
    if !current_user.images.is_empty() {
        if current_user.images.len() > MAX_IMAGES_PER_MESSAGE {
            return Err("单次提问最多附加 4 张图片。".to_string());
        }
        let mut total_image_bytes = 0usize;
        canonical_image_urls.reserve(current_user.images.len());
        for image in &current_user.images {
            let declared_mime = image.mime_type.trim();
            if !matches!(declared_mime, "image/png" | "image/jpeg" | "image/webp") {
                return Err(format_err());
            }
            let trimmed_b64 = image.data_base64.trim();
            if trimmed_b64.len() > MAX_SINGLE_IMAGE_BASE64_CHARS {
                return Err(size_limit_err());
            }
            let decoded = BASE64_STANDARD
                .decode(trimmed_b64)
                .map_err(|_| format_err())?;
            if decoded.is_empty() {
                return Err(format_err());
            }
            if decoded.len() > MAX_SINGLE_IMAGE_BYTES {
                return Err(size_limit_err());
            }
            total_image_bytes = total_image_bytes.saturating_add(decoded.len());
            if total_image_bytes > MAX_TOTAL_IMAGE_BYTES {
                return Err(size_limit_err());
            }
            let Some(detected_mime) = detect_image_mime(&decoded) else {
                return Err(format_err());
            };
            if declared_mime != detected_mime {
                return Err(format_err());
            }
            let mut data_url = String::with_capacity(24 + ((decoded.len() + 2) / 3) * 4);
            data_url.push_str("data:");
            data_url.push_str(detected_mime);
            data_url.push_str(";base64,");
            BASE64_STANDARD.encode_string(&decoded, &mut data_url);
            canonical_image_urls.push(data_url);
        }
    }

    let mut total_bytes: usize = plain
        .iter()
        .map(|message| message.content.as_deref().map_or(0, str::len))
        .sum();
    let mut cursor = plain_end;
    let mut rounds = 0usize;

    while cursor < messages.len() {
        rounds += 1;
        if rounds > MAX_TOOL_ROUNDS {
            return Err(invalid());
        }
        let assistant = &messages[cursor];
        if !assistant.images.is_empty() {
            return Err(misplaced_images());
        }
        if assistant.role != Role::Assistant
            || assistant.tool_call_id.is_some()
            || assistant.tool_calls.is_empty()
            || assistant.tool_calls.len() > MAX_TOOL_CALLS_PER_ROUND
        {
            return Err(invalid());
        }
        if let Some(content) = assistant.content.as_deref() {
            if content.len() > MAX_MESSAGE_BYTES || content.chars().any(text_control) {
                return Err(invalid());
            }
            total_bytes = total_bytes.saturating_add(content.len());
        }
        cursor += 1;
        if cursor + assistant.tool_calls.len() > messages.len() {
            return Err(invalid());
        }
        for (offset, call) in assistant.tool_calls.iter().enumerate() {
            if !valid_tool_id(&call.id)
                || !valid_tool_name(&call.name)
                || call.arguments.len() > MAX_TOOL_ARG_BYTES
                || call.arguments.chars().any(text_control)
            {
                return Err(invalid());
            }
            total_bytes = total_bytes
                .saturating_add(call.id.len())
                .saturating_add(call.name.len())
                .saturating_add(call.arguments.len());

            let tool_reply = &messages[cursor + offset];
            if !tool_reply.images.is_empty() {
                return Err(misplaced_images());
            }
            let Some(tool_content) = tool_reply.content.as_deref() else {
                return Err(invalid());
            };
            if tool_reply.role != Role::Tool
                || !tool_reply.tool_calls.is_empty()
                || tool_reply.tool_call_id.as_deref() != Some(call.id.as_str())
                || tool_content.trim().is_empty()
                || tool_content.len() > MAX_TOOL_RESULT_BYTES
                || tool_content.chars().any(text_control)
            {
                return Err(invalid());
            }
            total_bytes = total_bytes.saturating_add(tool_content.len());
        }
        cursor += assistant.tool_calls.len();
    }

    if total_bytes > MAX_HISTORY_BYTES {
        return Err(invalid());
    }

    let use_system_prompt = enable_tools || rounds > 0 || agent_role.is_some();
    let has_mcp_context = (enable_tools && !extra_tools.is_empty())
        || messages.iter().any(|msg| {
            msg.tool_calls
                .iter()
                .any(|call| call.name.starts_with("mcp__"))
        });
    let mut wire_messages =
        Vec::with_capacity(messages.len() + usize::from(use_system_prompt));
    if use_system_prompt {
        wire_messages.push(WireMessage::System {
            content: system_prompt_for_role(agent_role, has_mcp_context),
        });
    }
    let mut image_urls_slot = Some(canonical_image_urls);
    for (index, message) in messages.iter().enumerate() {
        match message.role {
            Role::User => {
                let text = message.content.as_deref().unwrap_or_default();
                let content = if index == current_user_index
                    && image_urls_slot.as_ref().is_some_and(|urls| !urls.is_empty())
                {
                    let urls = image_urls_slot.take().unwrap_or_default();
                    let mut parts = Vec::with_capacity(1 + urls.len());
                    parts.push(WireContentPart::Text { text });
                    for url in urls {
                        parts.push(WireContentPart::ImageUrl {
                            image_url: WireImageUrl {
                                url,
                                detail: "auto",
                            },
                        });
                    }
                    WireUserContent::Parts(parts)
                } else {
                    WireUserContent::Text(text)
                };
                wire_messages.push(WireMessage::User { content });
            }
            Role::Assistant if message.tool_calls.is_empty() => {
                wire_messages.push(WireMessage::Assistant {
                    content: Some(message.content.as_deref().unwrap_or_default()),
                    tool_calls: Vec::new(),
                });
            }
            Role::Assistant => {
                let content = message
                    .content
                    .as_deref()
                    .filter(|text| !text.trim().is_empty());
                let tool_calls = message
                    .tool_calls
                    .iter()
                    .map(|call| WireToolCall {
                        id: &call.id,
                        kind: "function",
                        function: WireFunctionCall {
                            name: &call.name,
                            arguments: &call.arguments,
                        },
                    })
                    .collect();
                wire_messages.push(WireMessage::Assistant {
                    content,
                    tool_calls,
                });
            }
            Role::Tool => wire_messages.push(WireMessage::Tool {
                content: message.content.as_deref().unwrap_or_default(),
                tool_call_id: message.tool_call_id.as_deref().unwrap_or_default(),
            }),
        }
    }

    let tools = if enable_tools {
        let scoped = tools_for_role(agent_role, extra_tools);
        if scoped.is_empty() {
            None
        } else {
            Some(scoped)
        }
    } else {
        None
    };

    serde_json::to_vec(&CompletionBody {
        model,
        messages: wire_messages,
        stream,
        max_tokens: if stream { 4096 } else { 1 },
        tools,
    })
    .map_err(|_| "无法编码助手请求。".into())
}

fn effective_transport_policy(
    endpoint: &reqwest::Url,
    configured_proxy: ProxyMode,
) -> (bool, ProxyMode) {
    if profile::is_loopback_http(endpoint) {
        (false, ProxyMode::Direct)
    } else {
        (true, configured_proxy)
    }
}

struct CachedHttpClient {
    profile_id: Uuid,
    connection_revision: Uuid,
    proxy_mode: ProxyMode,
    https_only: bool,
    #[cfg(test)]
    generation: u64,
    client: reqwest::Client,
}

#[derive(Default)]
pub struct Requests(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    active: HashMap<Uuid, Arc<RequestControl>>,
    recent: VecDeque<(Uuid, Instant)>,
    profiles_initialized: bool,
    selection: Option<(Activation, Uuid)>,
    cached_client: Option<CachedHttpClient>,
    #[cfg(test)]
    client_build_count: u64,
}

struct RequestControl {
    profile_id: Uuid,
    sender: Mutex<Option<oneshot::Sender<()>>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

impl Registry {
    fn cancel_profile(&self, id: Uuid) {
        for control in self
            .active
            .values()
            .filter(|request| request.profile_id == id)
        {
            control.cancel();
        }
    }

    fn select(&mut self, selection: Option<(Uuid, Uuid)>) {
        self.cached_client = None;
        if let Some((active, _)) = self.selection {
            self.cancel_profile(active.profile_id);
        }
        self.selection = selection.map(|(profile_id, revision)| {
            (
                Activation {
                    profile_id,
                    epoch: Uuid::new_v4(),
                },
                revision,
            )
        });
    }

    fn reconcile(&mut self, profiles: &Profiles) {
        if !self.profiles_initialized {
            self.profiles_initialized = true;
            let initial = profiles.default_id().and_then(|id| {
                profiles
                    .connection_revision(id)
                    .map(|revision| (id, revision))
            });
            self.select(initial);
        }
        if let Some((active, previous_revision)) = self.selection {
            match profiles.connection_revision(active.profile_id) {
                None => self.select(None),
                Some(revision) if revision != previous_revision => {
                    self.cached_client = None;
                    self.cancel_profile(active.profile_id);
                    self.selection = Some((active, revision));
                }
                Some(_) => (),
            }
        }
    }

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
    fn synchronize(&self, profiles: &Profiles) {
        lock(&self.0).reconcile(profiles);
    }

    fn active_profile_id(&self, profiles: &Profiles) -> Option<Uuid> {
        let mut registry = lock(&self.0);
        registry.reconcile(profiles);
        registry.selection.map(|(active, _)| active.profile_id)
    }

    fn collection(&self, profiles: &Profiles) -> ProfileCollection {
        let mut registry = lock(&self.0);
        registry.reconcile(profiles);
        ProfileCollection {
            profiles: profiles.metadata(),
            default_id: profiles.default_id(),
            active: registry.selection.map(|(active, _)| active),
        }
    }

    fn activate(&self, profiles: &Profiles, profile_id: Uuid) -> Result<(), String> {
        let revision = profiles
            .connection_revision(profile_id)
            .ok_or(ACTIVATION_ERROR)?;
        let mut registry = lock(&self.0);
        if !registry
            .selection
            .is_some_and(|(active, _)| active.profile_id == profile_id)
        {
            registry.select(Some((profile_id, revision)));
        }
        Ok(())
    }

    fn register(
        &self,
        id: Uuid,
        activation: Activation,
    ) -> Result<(Request<'_>, oneshot::Receiver<()>), String> {
        let mut registry = lock(&self.0);
        registry.purge_recent();
        if registry.was_closed(id) {
            return Err(CANCELLED.into());
        }
        if !registry
            .selection
            .is_some_and(|(active, _)| active == activation)
        {
            return Err(ACTIVATION_ERROR.into());
        }
        if registry.active.contains_key(&id) {
            return Err("助手请求标识已在使用。".into());
        }
        if registry.active.len() >= MAX_ACTIVE_REQUESTS {
            return Err("同时运行的助手请求过多。".into());
        }
        let (sender, receiver) = oneshot::channel();
        let control = Arc::new(RequestControl {
            profile_id: activation.profile_id,
            sender: Mutex::new(Some(sender)),
        });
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

    fn shared_http_client(
        &self,
        profile_id: Uuid,
        connection_revision: Uuid,
        proxy_mode: ProxyMode,
        https_only: bool,
    ) -> Result<reqwest::Client, String> {
        let mut registry = lock(&self.0);
        if let Some(cached) = &registry.cached_client {
            if cached.https_only == https_only
                && cached.profile_id == profile_id
                && cached.connection_revision == connection_revision
                && cached.proxy_mode == proxy_mode
            {
                return Ok(cached.client.clone());
            }
        }
        let built = pooled_client(https_only, proxy_mode)?;
        #[cfg(test)]
        let generation = {
            registry.client_build_count += 1;
            registry.client_build_count
        };
        registry.cached_client = Some(CachedHttpClient {
            profile_id,
            connection_revision,
            proxy_mode,
            https_only,
            #[cfg(test)]
            generation,
            client: built.clone(),
        });
        Ok(built)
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
        let mut registry = lock(&self.0);
        registry.cached_client = None;
        for control in registry.active.values() {
            control.cancel();
        }
    }
}

impl RequestControl {
    fn cancel(&self) {
        if let Some(sender) = lock(&self.sender).take() {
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
        let sender = lock(&self.control.sender);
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

pub fn initialize_profiles(app: &AppHandle, requests: &Requests) -> Result<(), String> {
    let _lock = Store::lock()?;
    let profiles = Store::for_app(app)?.load()?;
    requests.synchronize(&profiles);
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EmbedMode {
    Query,
    Index,
}

pub(crate) fn valid_embedding_model(model: &str) -> bool {
    valid_model(model)
}

pub(crate) async fn embed_texts(
    app: &AppHandle,
    requests: &Requests,
    embedding_profile_id: Option<&str>,
    embedding_model: &str,
    inputs: Vec<String>,
    mode: EmbedMode,
) -> Result<Vec<Vec<f32>>, String> {
    if inputs.is_empty() {
        return Ok(Vec::new());
    }
    let model = embedding_model.trim();
    if !valid_model(model) {
        return Err(
            "启用语义向量检索时请填写有效的 Embedding 模型名称（如 text-embedding-3-small 或 nomic-embed-text）。"
                .into(),
        );
    }
    let preferred_id = match embedding_profile_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw_id) => Some(
            Uuid::parse_str(raw_id)
                .map_err(|_| "所选向量服务配置标识无效，请在设置中重新选择。".to_string())?,
        ),
        None => None,
    };
    let (endpoint, api_key, http_client) = {
        let _lock = Store::lock()?;
        let store = Store::for_app(app)?;
        let profiles = store.load()?;
        let active_id = requests.active_profile_id(&profiles);
        let EmbeddingsTarget {
            profile_id,
            connection_revision,
            endpoint,
            proxy_mode,
            api_key,
        } = store.embeddings_request(&profiles, preferred_id, active_id)?;
        let (https_only, effective_proxy_mode) =
            effective_transport_policy(&endpoint, proxy_mode);
        let http_client = requests.shared_http_client(
            profile_id,
            connection_revision,
            effective_proxy_mode,
            https_only,
        )?;
        (endpoint, api_key, http_client)
    };
    let limits = match mode {
        EmbedMode::Query => EMBED_QUERY_LIMITS,
        EmbedMode::Index => EMBED_INDEX_LIMITS,
    };
    Transport::embeddings(
        &http_client,
        endpoint,
        api_key.as_ref().map(|key| key.as_str()),
        model,
        &inputs,
        limits,
    )
    .await
}

#[tauri::command]
pub async fn assistant_profiles_get(
    app: AppHandle,
    requests: State<'_, Requests>,
) -> Result<ProfileCollection, String> {
    let _lock = Store::lock()?;
    let profiles = Store::for_app(&app)?.load()?;
    Ok(requests.collection(&profiles))
}

#[tauri::command]
pub async fn assistant_profile_save(
    app: AppHandle,
    requests: State<'_, Requests>,
    profile: ProfileInput,
) -> Result<ProfileCollection, String> {
    let _lock = Store::lock()?;
    let store = Store::for_app(&app)?;
    let mut profiles = store.load()?;
    requests.synchronize(&profiles);
    store.save(&mut profiles, profile)?;
    Ok(requests.collection(&profiles))
}

#[tauri::command]
pub async fn assistant_profile_delete(
    app: AppHandle,
    requests: State<'_, Requests>,
    profile_id: Uuid,
    expected_revision: Uuid,
) -> Result<ProfileCollection, String> {
    let _lock = Store::lock()?;
    let store = Store::for_app(&app)?;
    let mut profiles = store.load()?;
    requests.synchronize(&profiles);
    store.delete(&mut profiles, profile_id, expected_revision)?;
    Ok(requests.collection(&profiles))
}

#[tauri::command]
pub async fn assistant_profile_set_default(
    app: AppHandle,
    requests: State<'_, Requests>,
    profile_id: Uuid,
    expected_revision: Uuid,
) -> Result<ProfileCollection, String> {
    let _lock = Store::lock()?;
    let store = Store::for_app(&app)?;
    let mut profiles = store.load()?;
    requests.synchronize(&profiles);
    store.set_default(&mut profiles, profile_id, expected_revision)?;
    Ok(requests.collection(&profiles))
}

#[tauri::command]
pub async fn assistant_profile_activate(
    app: AppHandle,
    requests: State<'_, Requests>,
    profile_id: Uuid,
) -> Result<ProfileCollection, String> {
    let _lock = Store::lock()?;
    let profiles = Store::for_app(&app)?.load()?;
    requests.synchronize(&profiles);
    requests.activate(&profiles, profile_id)?;
    Ok(requests.collection(&profiles))
}

#[tauri::command]
pub async fn assistant_profile_models(
    app: AppHandle,
    input: ModelsInput,
) -> Result<Vec<String>, String> {
    let (endpoint, proxy_mode, api_key) = {
        let _lock = Store::lock()?;
        let store = Store::for_app(&app)?;
        store.models_request(&store.load()?, input)?
    };
    let (https_only, effective_proxy_mode) = effective_transport_policy(&endpoint, proxy_mode);
    Transport::list_models(
        &client(https_only, effective_proxy_mode)?,
        endpoint,
        api_key.as_ref().map(|key| key.as_str()),
        TEST_LIMITS,
    )
    .await
}

#[tauri::command]
pub async fn assistant_profile_test(app: AppHandle, input: TestInput) -> Result<(), String> {
    let Snapshot {
        endpoint,
        model,
        proxy_mode,
        api_key,
    } = {
        let _lock = Store::lock()?;
        let store = Store::for_app(&app)?;
        store.test_request(&store.load()?, input)?
    };
    let (https_only, effective_proxy_mode) = effective_transport_policy(&endpoint, proxy_mode);
    let messages = [Message::user("ping")];
    let body = request_body(&model, &messages, false, false)?;
    Transport::open(
        &client(https_only, effective_proxy_mode)?,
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

async fn open_chat_transport(
    http_client: &reqwest::Client,
    endpoint: reqwest::Url,
    api_key: Option<&str>,
    model: &str,
    messages: Vec<Message>,
    body: Vec<u8>,
    enable_tools: bool,
    can_fallback_without_tools: bool,
    agent_role: Option<AgentRole>,
) -> Result<(Transport, bool), String> {
    match Transport::open_checked(
        http_client,
        endpoint.clone(),
        api_key,
        body,
        true,
        CHAT_LIMITS,
    )
    .await
    {
        Ok(transport) => {
            drop(messages);
            Ok((transport, enable_tools))
        }
        Err(failure)
            if can_fallback_without_tools
                && matches!(
                    failure.status,
                    Some(
                        StatusCode::BAD_REQUEST
                            | StatusCode::UNPROCESSABLE_ENTITY
                            | StatusCode::NOT_IMPLEMENTED
                    )
                ) =>
        {
            let fallback_body =
                request_body_with_role(model, &messages, true, false, &[], agent_role)?;
            drop(messages);
            let transport = Transport::open(
                http_client,
                endpoint,
                api_key,
                fallback_body,
                true,
                CHAT_LIMITS,
            )
            .await?;
            Ok((transport, false))
        }
        Err(failure) => {
            drop(messages);
            Err(failure.message)
        }
    }
}

#[tauri::command]
pub async fn assistant_chat_stream(
    app: AppHandle,
    requests: State<'_, Requests>,
    mcp: State<'_, mcp::McpManager>,
    request: ChatRequest,
    on_event: Channel<ChatEvent>,
) -> Result<(), String> {
    let ChatRequest {
        request_id,
        profile_id,
        revision,
        activation_epoch,
        messages,
        enable_tools,
        agent_role,
    } = request;
    let (snapshot, http_client, active, cancelled) = {
        let _lock = Store::lock()?;
        let store = Store::for_app(&app)?;
        let profiles = store.load()?;
        requests.synchronize(&profiles);
        let activation = Activation {
            profile_id,
            epoch: activation_epoch,
        };
        let (active, cancelled) = requests.register(request_id, activation)?;
        let snapshot = store.snapshot(&profiles, profile_id, revision)?;
        let (https_only, effective_proxy_mode) =
            effective_transport_policy(&snapshot.endpoint, snapshot.proxy_mode);
        let http_client = requests.shared_http_client(
            profile_id,
            revision,
            effective_proxy_mode,
            https_only,
        )?;
        (snapshot, http_client, active, cancelled)
    };
    let extra_tools = if enable_tools
        && matches!(agent_role, None | Some(AgentRole::McpSpecialist))
    {
        mcp.enabled_wire_tools(&app)
    } else {
        Vec::new()
    };
    let can_fallback_without_tools = enable_tools && !has_tool_rounds(&messages);
    let body = request_body_with_role(
        &snapshot.model,
        &messages,
        true,
        enable_tools,
        &extra_tools,
        agent_role,
    )?;
    let Snapshot {
        endpoint,
        model,
        api_key,
        ..
    } = snapshot;
    cancellable(cancelled, async {
        let key_ref = api_key.as_ref().map(|key| key.as_str());
        let (transport, allow_tools) = open_chat_transport(
            &http_client,
            endpoint,
            key_ref,
            &model,
            messages,
            body,
            enable_tools,
            can_fallback_without_tools,
            agent_role,
        )
        .await?;
        drop(api_key);
        let outcome = transport
            .chat_with_tools(
                allow_tools,
                |text| active.emit(&on_event, ChatEvent::Delta { text }),
                |preview| {
                    active.emit(
                        &on_event,
                        ChatEvent::ToolCallDelta {
                            index: preview.index,
                            id: preview.id,
                            name: preview.name,
                        },
                    )
                },
            )
            .await?;
        if !outcome.tool_calls.is_empty() {
            let calls = outcome
                .tool_calls
                .into_iter()
                .map(|call| ToolCall {
                    id: call.id,
                    name: call.name,
                    arguments: call.arguments,
                })
                .collect();
            active.emit(&on_event, ChatEvent::ToolCalls { calls })?;
        }
        active.emit(
            &on_event,
            ChatEvent::Done {
                truncated: outcome.truncated,
            },
        )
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
